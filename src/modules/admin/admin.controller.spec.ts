import { BadRequestException } from '@nestjs/common';
import { ReviewRepository } from '../../persistence/review.repository';
import { GuardrailsService } from '../guardrails/guardrails.service';
import { AdminController } from './admin.controller';

describe('AdminController', () => {
  let reviews: { spendByDay: jest.Mock };
  let guardrails: { getInstallationSpendToday: jest.Mock };
  let controller: AdminController;

  beforeEach(() => {
    reviews = {
      spendByDay: jest
        .fn()
        .mockResolvedValue([
          { day: new Date('2026-05-30T00:00:00Z'), totalUsd: 0.175, reviewCount: 3 },
        ]),
    };
    guardrails = { getInstallationSpendToday: jest.fn().mockResolvedValue(0.42) };
    controller = new AdminController(
      reviews as unknown as ReviewRepository,
      guardrails as unknown as GuardrailsService,
    );
  });

  it('returns today + daily spend for a valid installation id', async () => {
    const res = await controller.spend('99');

    expect(guardrails.getInstallationSpendToday).toHaveBeenCalledWith(99);
    expect(reviews.spendByDay).toHaveBeenCalledWith(BigInt(99));
    expect(res).toEqual({
      installationId: 99,
      todayUsd: 0.42,
      daily: [{ day: '2026-05-30', totalUsd: 0.175, reviewCount: 3 }],
    });
  });

  it('rejects a non-numeric installation id', async () => {
    await expect(controller.spend('abc')).rejects.toThrow(BadRequestException);
  });

  it('rejects a non-positive installation id', async () => {
    await expect(controller.spend('0')).rejects.toThrow(BadRequestException);
  });
});
