import { Injectable, Logger } from '@nestjs/common';

/** Below this fraction of remaining quota we consider an installation "low". */
const LOW_WATER_RATIO = 0.1;

interface RateLimitSnapshot {
  remaining: number;
  limit: number;
  at: number;
}

/**
 * Tracks the most recent GitHub `x-ratelimit-remaining` / `-limit` per
 * installation, observed from Octokit responses (#12 rate-limit awareness).
 * Logs a warning when an installation drops below the low-water mark and
 * exposes `isLow()` so callers can defer non-essential GitHub work.
 */
@Injectable()
export class RateLimitTracker {
  private readonly logger = new Logger(RateLimitTracker.name);
  private readonly latest = new Map<number, RateLimitSnapshot>();

  record(installationId: number, remaining: number, limit: number): void {
    if (!Number.isFinite(remaining) || !Number.isFinite(limit) || limit <= 0) return;
    this.latest.set(installationId, { remaining, limit, at: Date.now() });
    if (remaining / limit < LOW_WATER_RATIO) {
      this.logger.warn(
        `installation ${installationId} is low on GitHub rate limit: ${remaining}/${limit} remaining`,
      );
    }
  }

  /** Last observed remaining/limit ratio, or null if we've seen no response yet. */
  remainingRatio(installationId: number): number | null {
    const snap = this.latest.get(installationId);
    return snap ? snap.remaining / snap.limit : null;
  }

  /** True when the last-seen quota is below the low-water mark — defer non-essential calls. */
  isLow(installationId: number): boolean {
    const ratio = this.remainingRatio(installationId);
    return ratio !== null && ratio < LOW_WATER_RATIO;
  }
}
