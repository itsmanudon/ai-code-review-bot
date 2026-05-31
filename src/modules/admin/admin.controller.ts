import { BadRequestException, Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ReviewRepository } from '../../persistence/review.repository';
import { GuardrailsService } from '../guardrails/guardrails.service';
import { AdminAuthGuard } from './admin-auth.guard';

interface SpendResponse {
  installationId: number;
  /** USD spent so far today (rolling 24h Redis counter used by the guardrails). */
  todayUsd: number;
  /** Per-day USD + review count for the trailing window (default 30 days). */
  daily: Array<{ day: string; totalUsd: number; reviewCount: number }>;
}

@Controller('admin')
@UseGuards(AdminAuthGuard)
export class AdminController {
  constructor(
    private readonly reviews: ReviewRepository,
    private readonly guardrails: GuardrailsService,
  ) {}

  /** Current + historical spend for one installation (#12 admin visibility). */
  @Get('spend/:installationId')
  async spend(@Param('installationId') installationId: string): Promise<SpendResponse> {
    const id = Number(installationId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new BadRequestException('installationId must be a positive integer');
    }

    const [todayUsd, daily] = await Promise.all([
      this.guardrails.getInstallationSpendToday(id),
      this.reviews.spendByDay(BigInt(id)),
    ]);

    return {
      installationId: id,
      todayUsd,
      daily: daily.map((d) => ({
        day: d.day.toISOString().slice(0, 10),
        totalUsd: d.totalUsd,
        reviewCount: d.reviewCount,
      })),
    };
  }
}
