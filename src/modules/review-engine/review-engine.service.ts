import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClaudeService } from '../claude/claude.service';
import { MODEL_PRICING, TokenUsage } from '../claude/pricing';
import { PullRequestContext } from '../github/types';
import { Chunk, ReviewChunker, estimateTokens } from './chunker';
import { ContextResolver, ContextFile } from './context-resolver';
import { PERSONAS, PersonaDef, choosePersonas } from './personas';
import { PROMPT_VERSION, REVIEW_OUTPUT_SCHEMA, SYSTEM_PROMPT, renderUserPrompt } from './prompt';
import { Finding, Recommendation, ReviewArtifact, reviewSchema } from './types';

const PER_CHUNK_TOKEN_BUDGET = 40_000;

const RECOMMENDATION_WEIGHT: Record<Recommendation, number> = {
  approve: 0,
  comment: 1,
  request_changes: 2,
};

interface PersonaChunkResult {
  persona: PersonaDef;
  chunkIndex: number;
  summary: string;
  findings: Finding[];
  recommendation: Recommendation;
  costUsd: number;
  usage: TokenUsage;
  model: string;
}

const ZERO_USAGE: TokenUsage = {
  inputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  outputTokens: 0,
};

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
}

export interface CostEstimate {
  chunks: number;
  skipped: string[];
  estimatedTokens: number;
  /** Lower bound — input tokens only, no output tokens or cache misses accounted for. */
  estimatedUsd: number;
}

@Injectable()
export class ReviewEngineService {
  private readonly logger = new Logger(ReviewEngineService.name);
  private readonly multiPersonaEnabled: boolean;

  constructor(
    private readonly claude: ClaudeService,
    private readonly chunker: ReviewChunker,
    private readonly contextResolver: ContextResolver,
    private readonly config: ConfigService,
  ) {
    this.multiPersonaEnabled =
      this.config.get<string>('MULTI_PERSONA_REVIEW_ENABLED', 'true') !== 'false';
  }

  /**
   * Pre-flight estimate used by the guardrails layer. Cheap — no network calls.
   * Returns a lower-bound USD cost based on the chunker's token estimate and
   * the default model's input price. Real cost can be higher (output tokens,
   * cache misses), but the estimate is good enough to gate runaway diffs.
   */
  estimateCost(ctx: PullRequestContext): CostEstimate {
    const { chunks, skipped } = this.chunker.chunk(ctx);
    const systemPromptTokens = estimateTokens(SYSTEM_PROMPT);
    const totalTokens = chunks.reduce((sum, c) => sum + c.estimatedTokens + systemPromptTokens, 0);
    const model = this.config.get<string>('ANTHROPIC_DEFAULT_MODEL', 'claude-sonnet-4-6');
    const pricing = MODEL_PRICING[model] ?? MODEL_PRICING['claude-sonnet-4-6'];
    const estimatedUsd = (totalTokens * pricing.inputPerMillion) / 1_000_000;
    return { chunks: chunks.length, skipped, estimatedTokens: totalTokens, estimatedUsd };
  }

  async review(ctx: PullRequestContext, installationId: number): Promise<ReviewArtifact> {
    const { chunks, skipped, oversized } = this.chunker.chunk(ctx);

    if (chunks.length === 0) {
      return this.emptyReview(skipped);
    }

    // Fetch related-file context once per review — it's the same input for
    // every chunk and every persona.
    const context = await this.contextResolver.resolve(ctx, installationId, PER_CHUNK_TOKEN_BUDGET);

    const personas = this.selectPersonas(ctx);
    this.logger.log(
      `${ctx.owner}/${ctx.repo}#${ctx.prNumber}: reviewing ${chunks.length} chunk(s) × ` +
        `${personas.length} persona(s) [${personas.map((p) => p.id).join(', ')}], ` +
        `${skipped.length} skipped, ${oversized.length} oversized, ` +
        `${context.files.length} context file(s)`,
    );

    // Fan out N personas × M chunks in parallel.
    const tasks: Array<Promise<PersonaChunkResult>> = [];
    for (const persona of personas) {
      for (let i = 0; i < chunks.length; i++) {
        tasks.push(
          this.reviewChunkAsPersona(
            ctx,
            chunks[i],
            i,
            chunks.length,
            skipped,
            persona,
            context.files,
          ),
        );
      }
    }
    const results = await Promise.all(tasks);

    return this.merge(results, chunks.length, skipped, personas);
  }

  private selectPersonas(ctx: PullRequestContext): PersonaDef[] {
    if (!this.multiPersonaEnabled) return [PERSONAS.generalist];
    const chosen = choosePersonas(ctx.files);
    // Fall back to the generalist if every file was filtered out by the heuristic
    // (shouldn't happen given the empty-review short-circuit above, but defensive).
    return chosen.length > 0 ? chosen : [PERSONAS.generalist];
  }

  private async reviewChunkAsPersona(
    ctx: PullRequestContext,
    chunk: Chunk,
    index: number,
    total: number,
    skippedFiles: string[],
    persona: PersonaDef,
    contextFiles: ContextFile[],
  ): Promise<PersonaChunkResult> {
    const userMessage = renderUserPrompt({
      metadata: ctx.metadata,
      files: chunk.files,
      chunkIndex: index,
      totalChunks: total,
      skippedFiles: index === 0 ? skippedFiles : undefined,
      // Context only attaches to the first chunk — repeating it in every chunk
      // burns tokens and the model already sees it once.
      contextFiles: index === 0 ? contextFiles : undefined,
    });

    const claudeResult = await this.claude.complete({
      systemPrompt: persona.systemPrompt,
      userMessage,
      outputSchema: REVIEW_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    });

    const validated = reviewSchema.safeParse(claudeResult.parsed);
    if (!validated.success) {
      const issues = validated.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      throw new Error(
        `Claude (${persona.id} persona) returned review output failing schema validation: ${issues}`,
      );
    }

    // Tag every finding with the producing persona — used by #21 for analysis.
    const findings: Finding[] = validated.data.findings.map((f) => ({ ...f, persona: persona.id }));

    return {
      persona,
      chunkIndex: index,
      summary: validated.data.summary,
      findings,
      recommendation: validated.data.overall_recommendation,
      costUsd: claudeResult.costUsd,
      usage: claudeResult.usage,
      model: claudeResult.model,
    };
  }

  private merge(
    results: PersonaChunkResult[],
    chunks: number,
    skippedFiles: string[],
    personas: PersonaDef[],
  ): ReviewArtifact {
    const findings = this.dedupeFindings(results.flatMap((r) => r.findings));
    const totalCost = results.reduce((sum, r) => sum + r.costUsd, 0);
    const totalUsage = results.reduce((sum, r) => addUsage(sum, r.usage), ZERO_USAGE);
    const overall = results
      .map((r) => r.recommendation)
      .reduce(
        (acc, r) => (RECOMMENDATION_WEIGHT[r] > RECOMMENDATION_WEIGHT[acc] ? r : acc),
        'approve' as Recommendation,
      );

    const summary = this.buildSummary(results, personas, chunks);
    const model = results[0]?.model ?? 'unknown';

    return {
      summary,
      findings,
      overall_recommendation: overall,
      model,
      promptVersion: PROMPT_VERSION,
      costUsd: totalCost,
      usage: totalUsage,
      chunks,
      skippedFiles,
      personas: personas.map((p) => p.id),
    };
  }

  /**
   * Build a human-readable summary that preserves each persona's perspective.
   * Single-persona case is unchanged; multi-persona case groups by persona,
   * then by chunk if there were multiple chunks.
   */
  private buildSummary(
    results: PersonaChunkResult[],
    personas: PersonaDef[],
    chunks: number,
  ): string {
    if (personas.length === 1 && chunks === 1) {
      return results[0]?.summary ?? '';
    }

    const lines: string[] = [];
    for (const persona of personas) {
      const rows = results.filter((r) => r.persona.id === persona.id);
      if (rows.length === 0) continue;
      const text =
        chunks > 1
          ? rows.map((r) => `Chunk ${r.chunkIndex + 1}: ${r.summary}`).join(' ')
          : rows[0].summary;
      lines.push(`**${persona.displayName}:** ${text}`);
    }
    return lines.join('\n\n');
  }

  /**
   * Drop near-duplicates that the parallel personas surface for the same line.
   * Key on (file, line, normalized message) — if two personas land identical
   * findings, prefer the most-severe one; ties go to the first persona seen.
   */
  private dedupeFindings(findings: Finding[]): Finding[] {
    const SEVERITY_RANK: Record<string, number> = { nit: 0, concern: 1, blocker: 2 };
    const byKey = new Map<string, Finding>();
    for (const f of findings) {
      const key = `${f.file}:${f.line}:${normalizeMessage(f.message)}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, f);
        continue;
      }
      if (SEVERITY_RANK[f.severity] > SEVERITY_RANK[existing.severity]) {
        byKey.set(key, f);
      }
    }
    return [...byKey.values()];
  }

  private emptyReview(skipped: string[]): ReviewArtifact {
    return {
      summary:
        skipped.length > 0
          ? `Nothing to review — all ${skipped.length} changed file(s) were skipped (generated, binary, or filtered).`
          : 'Nothing to review — no changed files.',
      findings: [],
      overall_recommendation: 'approve',
      model: 'none',
      promptVersion: PROMPT_VERSION,
      costUsd: 0,
      usage: ZERO_USAGE,
      chunks: 0,
      skippedFiles: skipped,
      personas: [],
    };
  }
}

function normalizeMessage(message: string): string {
  return message.trim().toLowerCase().replace(/\s+/g, ' ');
}
