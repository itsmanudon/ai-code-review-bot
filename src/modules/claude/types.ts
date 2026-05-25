import type Anthropic from '@anthropic-ai/sdk';
import { TokenUsage } from './pricing';

export interface CompleteOptions {
  /** Stable, cacheable system prompt. cache_control: ephemeral is applied automatically. */
  systemPrompt: string;
  /** User turn(s) — typically the diff + framing. Volatile content goes here. */
  userMessage: string;
  /** Optional model override; defaults to ANTHROPIC_DEFAULT_MODEL. */
  model?: string;
  /** Defaults to 16000 (under SDK HTTP timeout; raise + stream for larger). */
  maxTokens?: number;
  /** Optional JSON schema for structured output via output_config.format. */
  outputSchema?: Record<string, unknown>;
}

export interface CompleteResult {
  model: string;
  /** Concatenated text blocks from the response. */
  text: string;
  /** Parsed structured output if `outputSchema` was provided; null otherwise. */
  parsed: unknown;
  usage: TokenUsage;
  costUsd: number;
  stopReason: Anthropic.Message['stop_reason'];
}
