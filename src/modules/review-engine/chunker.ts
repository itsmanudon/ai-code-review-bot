import { Injectable, Logger } from '@nestjs/common';
import { ChangedFile, PullRequestContext } from '../github/types';

/** Per-chunk input-token budget. 40k leaves headroom for system prompt + response in a 200K window. */
const CHUNK_TOKEN_BUDGET = 40_000;
const CHARS_PER_TOKEN = 4;

const SKIP_PATTERNS = [
  /(^|\/)package-lock\.json$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)Gemfile\.lock$/,
  /(^|\/)poetry\.lock$/,
  /(^|\/)Pipfile\.lock$/,
  /(^|\/)Cargo\.lock$/,
  /(^|\/)composer\.lock$/,
  /(^|\/)go\.sum$/,
  /\.min\.(js|css)$/,
  /\.snap$/,
  /(^|\/)dist\//,
  /(^|\/)build\//,
  /(^|\/)vendor\//,
  /(^|\/)node_modules\//,
];

export interface Chunk {
  files: ChangedFile[];
  estimatedTokens: number;
}

export interface ChunkingResult {
  chunks: Chunk[];
  skipped: string[];
  /** Files that exceed the budget alone — included in their own chunk with a warning. */
  oversized: string[];
}

export function estimateTokens(text: string | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

@Injectable()
export class ReviewChunker {
  private readonly logger = new Logger(ReviewChunker.name);

  chunk(ctx: PullRequestContext): ChunkingResult {
    const skipped: string[] = [];
    const reviewable: ChangedFile[] = [];

    for (const f of ctx.files) {
      if (this.shouldSkip(f)) {
        skipped.push(f.path);
        continue;
      }
      reviewable.push(f);
    }

    if (reviewable.length === 0) {
      return { chunks: [], skipped, oversized: [] };
    }

    // Annotate each file with its token estimate; sort desc (fit-decreasing bin packing).
    const sized = reviewable
      .map((f) => ({ file: f, tokens: estimateTokens(f.patch) + estimateTokens(f.path) + 32 }))
      .sort((a, b) => b.tokens - a.tokens);

    const chunks: Chunk[] = [];
    const oversized: string[] = [];

    for (const { file, tokens } of sized) {
      if (tokens > CHUNK_TOKEN_BUDGET) {
        // File alone exceeds budget — give it its own chunk anyway so the model can try.
        oversized.push(file.path);
        chunks.push({ files: [file], estimatedTokens: tokens });
        continue;
      }
      const bin = chunks.find(
        (c) => c.estimatedTokens + tokens <= CHUNK_TOKEN_BUDGET && !this.isOversizedChunk(c),
      );
      if (bin) {
        bin.files.push(file);
        bin.estimatedTokens += tokens;
      } else {
        chunks.push({ files: [file], estimatedTokens: tokens });
      }
    }

    if (oversized.length > 0) {
      this.logger.warn(
        `PR ${ctx.owner}/${ctx.repo}#${ctx.prNumber}: ${oversized.length} oversized file(s) — review quality may degrade`,
      );
    }

    return { chunks, skipped, oversized };
  }

  private shouldSkip(f: ChangedFile): boolean {
    if (!f.patch) return true; // binary or unavailable
    if (f.additions === 0 && f.deletions === 0) return true; // pure rename
    return SKIP_PATTERNS.some((re) => re.test(f.path));
  }

  /** A chunk whose single file is already oversized shouldn't be packed with more files. */
  private isOversizedChunk(c: Chunk): boolean {
    return c.estimatedTokens > CHUNK_TOKEN_BUDGET && c.files.length === 1;
  }
}
