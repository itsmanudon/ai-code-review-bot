import { z } from 'zod';
import { TokenUsage } from '../claude/pricing';

export const SEVERITY = ['blocker', 'concern', 'nit'] as const;
export type Severity = (typeof SEVERITY)[number];

export const FINDING_CATEGORY = [
  'bug',
  'security',
  'perf',
  'maintainability',
  'tests',
  'docs',
] as const;
export type FindingCategory = (typeof FINDING_CATEGORY)[number];

export const RECOMMENDATION = ['approve', 'comment', 'request_changes'] as const;
export type Recommendation = (typeof RECOMMENDATION)[number];

export const findingSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(SEVERITY),
  category: z.enum(FINDING_CATEGORY),
  message: z.string().min(1),
  suggestion: z.string().optional(),
});

export const reviewSchema = z.object({
  summary: z.string(),
  findings: z.array(findingSchema),
  overall_recommendation: z.enum(RECOMMENDATION),
});

export type Finding = z.infer<typeof findingSchema> & {
  /** Which persona surfaced this finding. Engine-assigned; not in the Claude output schema. */
  persona?: 'generalist' | 'security' | 'performance' | 'maintainability';
};
export type ReviewResult = z.infer<typeof reviewSchema>;

export interface ReviewArtifact extends Omit<ReviewResult, 'findings'> {
  findings: Finding[];
  /** Model used, e.g. "claude-sonnet-4-6". */
  model: string;
  /** Prompt+schema version. */
  promptVersion: string;
  /** Total USD cost across all underlying Claude calls. */
  costUsd: number;
  /** Token totals summed across every persona × chunk Claude call. */
  usage: TokenUsage;
  /** Number of chunks the diff was split into. */
  chunks: number;
  /** Paths filtered out before chunking (generated, binary, etc.). */
  skippedFiles: string[];
  /** Personas invoked, in order. Single-element when multi-persona is disabled. */
  personas: string[];
}
