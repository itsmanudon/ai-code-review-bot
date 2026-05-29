import { Injectable, Logger } from '@nestjs/common';
import { ClaudeService } from '../claude/claude.service';
import { MODEL_PRICING } from '../claude/pricing';
import { ConfigService } from '@nestjs/config';
import { PullRequestContext } from '../github/types';
import { Chunk, ReviewChunker, estimateTokens } from './chunker';
import { ContextResolver, ContextFile } from './context-resolver';
import { PROMPT_VERSION, REVIEW_OUTPUT_SCHEMA, SYSTEM_PROMPT, renderUserPrompt } from './prompt';
import { Finding, Recommendation, ReviewArtifact, reviewSchema } from './types';

const PER_CHUNK_TOKEN_BUDGET = 40_000;

const RECOMMENDATION_WEIGHT: Record<Recommendation, number> = {
  approve: 0,
  comment: 1,
  request_changes: 2,
};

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

  constructor(
    private readonly claude: ClaudeService,
    private readonly chunker: ReviewChunker,
    private readonly contextResolver: ContextResolver,
    private readonly config: ConfigService,
  ) {}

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
      return this.emptyReview(ctx, skipped);
    }

    // Fetch related-file context once per review (it's the same input for every chunk).
    const context = await this.contextResolver.resolve(ctx, installationId, PER_CHUNK_TOKEN_BUDGET);

    this.logger.log(
      `${ctx.owner}/${ctx.repo}#${ctx.prNumber}: reviewing ${chunks.length} chunk(s), ` +
        `${skipped.length} skipped, ${oversized.length} oversized, ` +
        `${context.files.length} context file(s)`,
    );

    const perChunk = await Promise.all(
      chunks.map((chunk, i) =>
        this.reviewChunk(ctx, chunk, i, chunks.length, skipped, context.files),
      ),
    );

    return this.merge(perChunk, chunks.length, skipped);
  }

  private async reviewChunk(
    ctx: PullRequestContext,
    chunk: Chunk,
    index: number,
    total: number,
    skippedFiles: string[],
    contextFiles: ContextFile[],
  ) {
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
      systemPrompt: SYSTEM_PROMPT,
      userMessage,
      outputSchema: REVIEW_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    });

    const validated = reviewSchema.safeParse(claudeResult.parsed);
    if (!validated.success) {
      const issues = validated.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      throw new Error(`Claude returned review output failing schema validation: ${issues}`);
    }

    return { review: validated.data, costUsd: claudeResult.costUsd, model: claudeResult.model };
  }

  private merge(
    parts: Array<{
      review: { summary: string; findings: Finding[]; overall_recommendation: Recommendation };
      costUsd: number;
      model: string;
    }>,
    chunks: number,
    skippedFiles: string[],
  ): ReviewArtifact {
    const findings = this.dedupeFindings(parts.flatMap((p) => p.review.findings));
    const totalCost = parts.reduce((sum, p) => sum + p.costUsd, 0);
    const overall = parts
      .map((p) => p.review.overall_recommendation)
      .reduce(
        (acc, r) => (RECOMMENDATION_WEIGHT[r] > RECOMMENDATION_WEIGHT[acc] ? r : acc),
        'approve' as Recommendation,
      );

    const summary =
      parts.length === 1
        ? parts[0].review.summary
        : parts.map((p, i) => `**Chunk ${i + 1}:** ${p.review.summary}`).join('\n\n');

    // All chunks use the same model from ClaudeService default; pick the first.
    const model = parts[0]?.model ?? 'unknown';

    return {
      summary,
      findings,
      overall_recommendation: overall,
      model,
      promptVersion: PROMPT_VERSION,
      costUsd: totalCost,
      chunks,
      skippedFiles,
    };
  }

  /** Drop exact duplicate findings (same file + line + message) that can appear when chunks overlap context. */
  private dedupeFindings(findings: Finding[]): Finding[] {
    const seen = new Set<string>();
    const out: Finding[] = [];
    for (const f of findings) {
      const key = `${f.file}:${f.line}:${f.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
    return out;
  }

  private emptyReview(_ctx: PullRequestContext, skipped: string[]): ReviewArtifact {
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
    };
  }
}
