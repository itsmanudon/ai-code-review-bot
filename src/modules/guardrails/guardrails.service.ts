import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../redis/redis.service';

export type GuardrailDecision = { ok: true } | { ok: false; reason: string };

const REVIEW_KEY_TTL_SECONDS = 48 * 60 * 60; // 48h — covers daily window with slack across timezones
const HOURLY_KEY_TTL_SECONDS = 2 * 60 * 60;

/**
 * Guardrails for the review pipeline. Three layers:
 *
 * 1. Per-installation daily caps (review count + USD spend).
 * 2. Per-review max cost ceiling — a single PR can't burn the daily budget alone.
 * 3. Global hourly USD cap — circuit breaker across all installations.
 *
 * Counters live in Redis with daily/hourly bucket keys. Cost is stored as
 * micro-USD (integer) to avoid floating-point accumulation.
 */
@Injectable()
export class GuardrailsService {
  private readonly maxReviewsPerDay: number;
  private readonly maxUsdPerDay: number;
  private readonly maxUsdPerReview: number;
  private readonly globalHourlyUsdCap: number;

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
  ) {
    this.maxReviewsPerDay = config.get<number>('MAX_REVIEWS_PER_INSTALLATION_PER_DAY', 200);
    this.maxUsdPerDay = config.get<number>('MAX_USD_PER_INSTALLATION_PER_DAY', 20);
    this.maxUsdPerReview = config.get<number>('MAX_USD_PER_REVIEW', 0.5);
    this.globalHourlyUsdCap = config.get<number>('GLOBAL_HOURLY_USD_CAP', 100);
  }

  /** Cheap pre-check: budget the installation has *before* we even fetch the PR. */
  async checkInstallation(installationId: number): Promise<GuardrailDecision> {
    const { reviewKey, usdKey } = this.dailyKeys(installationId);
    const [reviewsStr, microUsdStr] = await this.redis.client.mget(reviewKey, usdKey);
    const reviews = reviewsStr ? Number(reviewsStr) : 0;
    const usd = microUsdStr ? Number(microUsdStr) / 1_000_000 : 0;

    if (reviews >= this.maxReviewsPerDay) {
      return {
        ok: false,
        reason: `Daily review cap reached for installation ${installationId} (${reviews}/${this.maxReviewsPerDay}). Resets at UTC midnight.`,
      };
    }
    if (usd >= this.maxUsdPerDay) {
      return {
        ok: false,
        reason: `Daily spend cap reached for installation ${installationId} ($${usd.toFixed(2)}/$${this.maxUsdPerDay.toFixed(2)}). Resets at UTC midnight.`,
      };
    }

    const globalUsd = await this.globalHourlySpend();
    if (globalUsd >= this.globalHourlyUsdCap) {
      return {
        ok: false,
        reason: `Global hourly spend cap reached ($${globalUsd.toFixed(2)}/$${this.globalHourlyUsdCap.toFixed(2)}). Try again next hour.`,
      };
    }

    return { ok: true };
  }

  /** After fetching the PR, before calling Claude: would this single review exceed the per-review ceiling? */
  checkPreflight(estimatedCostUsd: number): GuardrailDecision {
    if (estimatedCostUsd > this.maxUsdPerReview) {
      return {
        ok: false,
        reason: `Estimated cost $${estimatedCostUsd.toFixed(4)} exceeds the per-review ceiling of $${this.maxUsdPerReview.toFixed(2)}. The PR may be too large to review economically.`,
      };
    }
    return { ok: true };
  }

  /** After a successful review: increment counters atomically. */
  async record(installationId: number, costUsd: number): Promise<void> {
    const microUsd = Math.round(costUsd * 1_000_000);
    const { reviewKey, usdKey } = this.dailyKeys(installationId);
    const hourlyKey = this.hourlyKey();

    // Three separate atomic increments. Don't bother with a Lua script — these can be
    // independent without correctness issues; we accept brief inconsistency if one fails.
    await Promise.all([
      this.bumpCounter(reviewKey, 1, REVIEW_KEY_TTL_SECONDS),
      this.bumpCounter(usdKey, microUsd, REVIEW_KEY_TTL_SECONDS),
      this.bumpCounter(hourlyKey, microUsd, HOURLY_KEY_TTL_SECONDS),
    ]);
  }

  async getInstallationSpendToday(installationId: number): Promise<number> {
    const usdStr = await this.redis.client.get(this.dailyKeys(installationId).usdKey);
    return usdStr ? Number(usdStr) / 1_000_000 : 0;
  }

  private async globalHourlySpend(): Promise<number> {
    const microUsdStr = await this.redis.client.get(this.hourlyKey());
    return microUsdStr ? Number(microUsdStr) / 1_000_000 : 0;
  }

  private async bumpCounter(key: string, by: number, ttlSeconds: number): Promise<void> {
    const pipeline = this.redis.client.pipeline();
    pipeline.incrby(key, by);
    pipeline.expire(key, ttlSeconds, 'NX'); // only set TTL if missing — preserves the original bucket's expiry
    await pipeline.exec();
  }

  private dailyKeys(installationId: number): { reviewKey: string; usdKey: string } {
    const day = new Date().toISOString().slice(0, 10); // YYYY-MM-DD (UTC)
    return {
      reviewKey: `guard:inst:${installationId}:reviews:${day}`,
      usdKey: `guard:inst:${installationId}:micro_usd:${day}`,
    };
  }

  private hourlyKey(): string {
    const now = new Date();
    const stamp = now.toISOString().slice(0, 13).replace('T', '-'); // YYYY-MM-DD-HH
    return `guard:global:micro_usd:${stamp}`;
  }
}
