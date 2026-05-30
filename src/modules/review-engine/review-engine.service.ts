import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClaudeService } from '../claude/claude.service';
import { PullRequestContext } from '../github/types';
import { Chunk, ReviewChunker } from './chunker';
import { PERSONAS, PersonaDef, choosePersonas } from './personas';
import { PROMPT_VERSION, REVIEW_OUTPUT_SCHEMA, renderUserPrompt } from './prompt';
import { Finding, Recommendation, ReviewArtifact, reviewSchema } from './types';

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
  model: string;
}

@Injectable()
export class ReviewEngineService {
  private readonly logger = new Logger(ReviewEngineService.name);
  private readonly multiPersonaEnabled: boolean;

  constructor(
    private readonly claude: ClaudeService,
    private readonly chunker: ReviewChunker,
    config: ConfigService,
  ) {
    this.multiPersonaEnabled =
      config.get<string>('MULTI_PERSONA_REVIEW_ENABLED', 'true') !== 'false';
  }

  async review(ctx: PullRequestContext): Promise<ReviewArtifact> {
    const { chunks, skipped, oversized } = this.chunker.chunk(ctx);

    if (chunks.length === 0) {
      return this.emptyReview(skipped);
    }

    const personas = this.selectPersonas(ctx);
    this.logger.log(
      `${ctx.owner}/${ctx.repo}#${ctx.prNumber}: reviewing ${chunks.length} chunk(s) × ` +
        `${personas.length} persona(s) [${personas.map((p) => p.id).join(', ')}], ` +
        `${skipped.length} skipped, ${oversized.length} oversized`,
    );

    // Fan out N personas × M chunks in parallel.
    const tasks: Array<Promise<PersonaChunkResult>> = [];
    for (const persona of personas) {
      for (let i = 0; i < chunks.length; i++) {
        tasks.push(this.reviewChunkAsPersona(ctx, chunks[i], i, chunks.length, skipped, persona));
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
  ): Promise<PersonaChunkResult> {
    const userMessage = renderUserPrompt({
      metadata: ctx.metadata,
      files: chunk.files,
      chunkIndex: index,
      totalChunks: total,
      skippedFiles: index === 0 ? skippedFiles : undefined,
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
      chunks: 0,
      skippedFiles: skipped,
      personas: [],
    };
  }
}

function normalizeMessage(message: string): string {
  return message.trim().toLowerCase().replace(/\s+/g, ' ');
}
