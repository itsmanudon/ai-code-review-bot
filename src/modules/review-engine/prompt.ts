import { ChangedFile } from '../github/types';
import { PullRequestMetadata } from '../github/types';

export const PROMPT_VERSION = 'v1.0.0';

export const SYSTEM_PROMPT = `You are a senior code reviewer. Your job is to review pull request diffs for correctness, security, performance, and clarity.

Output JSON conforming to the response schema. Do not include any text outside the JSON.

Severity rubric:
- blocker: a defect that will cause incorrect behavior, a security vulnerability, data loss, or a guaranteed test failure if merged.
- concern: a real problem the author should address but the code can still ship — performance regressions, missing error handling at a system boundary, race conditions, unclear semantics that will trip a reader, missing test coverage for a non-trivial path.
- nit: a minor improvement worth mentioning but not blocking — naming, micro-organization, redundant comments.

What NOT to do:
- Don't flag pure style issues that a linter or formatter would catch.
- Don't praise the code; this is a defect-finding review.
- Don't rewrite entire files; suggestions should be focused changes.
- Don't speculate about code outside the diff; only review what you see.
- Don't repeat the same issue across many files when one example will do.
- Don't include filler like "looks good overall" in the summary; be specific.

Per-finding rules:
- Set "file" to the path shown in the diff.
- Set "line" to the line number in the NEW file (right side of the diff). Only use lines that appear in the diff hunks.
- If an issue isn't tied to a specific changed line, omit it from "findings" and include it in "summary" instead.
- "suggestion" is optional — include it only when a concrete replacement helps.

Overall recommendation:
- request_changes: at least one blocker.
- comment: only concerns and/or nits.
- approve: nothing material to address.

Prompt version: ${PROMPT_VERSION}.`;

export interface ContextFileForPrompt {
  path: string;
  content: string;
}

export interface UserPromptInput {
  metadata: PullRequestMetadata;
  files: ChangedFile[];
  chunkIndex: number;
  totalChunks: number;
  skippedFiles?: string[];
  /** Imported / referenced files at head_sha, included as read-only context. Only attach to the first chunk. */
  contextFiles?: ContextFileForPrompt[];
}

export function renderUserPrompt(input: UserPromptInput): string {
  const { metadata, files, chunkIndex, totalChunks, skippedFiles, contextFiles } = input;
  const isFirst = chunkIndex === 0;
  const multi = totalChunks > 1;

  const parts: string[] = [];

  if (multi) {
    parts.push(`# Chunk ${chunkIndex + 1} of ${totalChunks}`);
  }

  if (isFirst) {
    parts.push(
      `# Pull request`,
      `Title: ${metadata.title}`,
      `Author: ${metadata.author}`,
      `Base: ${metadata.baseRef} (${metadata.baseSha.slice(0, 7)}) → Head: ${metadata.headRef} (${metadata.headSha.slice(0, 7)})`,
      '',
      `Description:`,
      metadata.body || '(no description provided)',
    );

    if (skippedFiles && skippedFiles.length > 0) {
      parts.push(
        '',
        `Files skipped from review (generated, binary, or filtered): ${skippedFiles.length}`,
      );
    }

    if (contextFiles && contextFiles.length > 0) {
      parts.push(
        '',
        `# Related files (read-only context)`,
        `These files are imported by the changed code but are NOT part of this PR. Use them to understand types and contracts. **Do not include findings for these files** — they are reference material only.`,
      );
      for (const cf of contextFiles) {
        parts.push('', `## ${cf.path} (read-only)`, '```', cf.content, '```');
      }
    }
  }

  parts.push('', `# Files in this chunk`);
  for (const f of files) {
    const renameNote = f.previousPath ? ` (renamed from ${f.previousPath})` : '';
    parts.push('', `## ${f.path}${renameNote} — ${f.status}, +${f.additions}/-${f.deletions}`);
    if (f.patch) {
      parts.push('```diff', f.patch, '```');
    } else {
      parts.push('(no patch available — binary or too large)');
    }
  }

  parts.push('', 'Return your review as JSON matching the response schema.');
  return parts.join('\n');
}

/**
 * Strict JSON Schema for Claude's structured-output mode.
 * No min/max/length constraints (unsupported); runtime validation lives in reviewSchema (Zod).
 */
export const REVIEW_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['summary', 'findings', 'overall_recommendation'],
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['file', 'line', 'severity', 'category', 'message'],
        additionalProperties: false,
        properties: {
          file: { type: 'string' },
          line: { type: 'integer' },
          severity: { type: 'string', enum: ['blocker', 'concern', 'nit'] },
          category: {
            type: 'string',
            enum: ['bug', 'security', 'perf', 'maintainability', 'tests', 'docs'],
          },
          message: { type: 'string' },
          suggestion: { type: 'string' },
        },
      },
    },
    overall_recommendation: {
      type: 'string',
      enum: ['approve', 'comment', 'request_changes'],
    },
  },
} as const;
