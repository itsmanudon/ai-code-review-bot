import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GithubContentService } from '../github/github-content.service';
import { PullRequestContext } from '../github/types';
import { estimateTokens } from './chunker';
import { extractRelativeImports, resolveImportCandidates } from './import-parser';

/**
 * Strips unified-diff markers so the import parser sees plain source:
 * drops hunk headers (`@@ ... @@`) and removed lines (`-`), and trims the
 * single-char prefix from kept lines (`+` or ` `).
 */
function diffToSource(patch: string): string {
  const out: string[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) continue;
    if (line.startsWith('-')) continue;
    out.push(line.startsWith('+') || line.startsWith(' ') ? line.slice(1) : line);
  }
  return out.join('\n');
}

export interface ContextFile {
  path: string;
  content: string;
}

export interface ResolvedContext {
  files: ContextFile[];
  /** Import targets that couldn't be resolved (404 at every candidate, binary, etc.). */
  unresolved: string[];
}

interface ImportTarget {
  /** The original `./foo` string from the source. */
  raw: string;
  /** Candidate absolute paths to try in order (`foo.ts`, `foo.tsx`, `foo/index.ts`, …). */
  candidates: string[];
}

const PARSABLE_EXTENSIONS = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

@Injectable()
export class ContextResolver {
  private readonly logger = new Logger(ContextResolver.name);
  private readonly enabled: boolean;
  private readonly maxFiles: number;
  /** Total context tokens cap, expressed as a fraction of the per-chunk token budget. */
  private readonly tokenFraction = 0.3;

  constructor(
    private readonly content: GithubContentService,
    config: ConfigService,
  ) {
    this.enabled = config.get<string>('CONTEXT_AWARE_REVIEW_ENABLED', 'true') !== 'false';
    this.maxFiles = config.get<number>('CONTEXT_FILES_MAX', 5);
  }

  async resolve(
    ctx: PullRequestContext,
    installationId: number,
    chunkBudgetTokens: number,
  ): Promise<ResolvedContext> {
    if (!this.enabled || this.maxFiles === 0) return { files: [], unresolved: [] };

    const targets = this.collectImportTargets(ctx);
    if (targets.length === 0) return { files: [], unresolved: [] };

    const files: ContextFile[] = [];
    const unresolved: string[] = [];
    const tokenBudget = Math.floor(chunkBudgetTokens * this.tokenFraction);
    let usedTokens = 0;
    const seen = new Set<string>();

    for (const target of targets) {
      if (files.length >= this.maxFiles) break;
      // Try candidate extensions/index files in order, stop at first hit.
      const fetched = await this.fetchFirstExisting(target.candidates, ctx, installationId);
      if (!fetched) {
        unresolved.push(target.raw);
        continue;
      }
      if (seen.has(fetched.path)) continue;
      seen.add(fetched.path);

      const fileTokens = estimateTokens(fetched.content);
      if (usedTokens + fileTokens > tokenBudget) {
        // Skip oversized files; keep scanning for smaller candidates.
        unresolved.push(fetched.path);
        continue;
      }

      files.push(fetched);
      usedTokens += fileTokens;
    }

    if (files.length > 0) {
      this.logger.log(
        `${ctx.owner}/${ctx.repo}#${ctx.prNumber}: resolved ${files.length} context file(s), ~${usedTokens} tokens`,
      );
    }
    return { files, unresolved };
  }

  /**
   * For each modified parsable file, extract its imports and produce a list of
   * (raw, candidates) pairs — deduped at the raw-target level. Drops import
   * targets that resolve to a file already in the PR.
   */
  private collectImportTargets(ctx: PullRequestContext): ImportTarget[] {
    const modifiedPaths = new Set(ctx.files.map((f) => f.path));
    const targets: ImportTarget[] = [];
    const seenRaw = new Set<string>();

    for (const file of ctx.files) {
      if (!PARSABLE_EXTENSIONS.test(file.path) || !file.patch) continue;
      const source = diffToSource(file.patch);
      for (const importTarget of extractRelativeImports(source)) {
        const candidates = resolveImportCandidates(file.path, importTarget);
        // If ANY candidate is already in the PR, the import points at modified
        // code we'd be double-feeding to the model — skip the whole target.
        if (candidates.some((c) => modifiedPaths.has(c))) continue;
        const dedupeKey = `${file.path}::${importTarget}`;
        if (seenRaw.has(dedupeKey)) continue;
        seenRaw.add(dedupeKey);
        targets.push({ raw: importTarget, candidates });
      }
    }
    return targets;
  }

  private async fetchFirstExisting(
    candidates: string[],
    ctx: PullRequestContext,
    installationId: number,
  ): Promise<ContextFile | null> {
    for (const path of candidates) {
      const content = await this.content
        .getFileContent({
          installationId,
          owner: ctx.owner,
          repo: ctx.repo,
          path,
          ref: ctx.metadata.headSha,
        })
        .catch((err) => {
          this.logger.warn(
            `context fetch failed for ${path}: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        });
      if (content !== null) return { path, content };
    }
    return null;
  }
}
