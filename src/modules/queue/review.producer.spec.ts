import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { PrReviewRequestedPayload } from '../../events/types';
import { REVIEW_JOB_NAME, REVIEW_QUEUE_NAME } from './queue.constants';
import { ReviewProducer, buildJobId } from './review.producer';

const payload: PrReviewRequestedPayload = {
  deliveryId: 'd-42',
  installationId: 1,
  owner: 'acme',
  repo: 'app',
  prNumber: 7,
  headSha: 'abcdef1234567890',
  baseSha: 'fedcba0987654321',
  action: 'opened',
  enqueuedAt: '2026-05-24T00:00:00.000Z',
};

describe('ReviewProducer', () => {
  let producer: ReviewProducer;
  let queue: { add: jest.Mock };

  beforeEach(async () => {
    queue = { add: jest.fn().mockResolvedValue(undefined) };
    const moduleRef = await Test.createTestingModule({
      providers: [ReviewProducer, { provide: getQueueToken(REVIEW_QUEUE_NAME), useValue: queue }],
    }).compile();
    producer = moduleRef.get(ReviewProducer);
  });

  it('enqueues a job with the expected id and retry options', async () => {
    await producer.onRequested(payload);

    expect(queue.add).toHaveBeenCalledTimes(1);
    const [name, data, opts] = queue.add.mock.calls[0];
    expect(name).toBe(REVIEW_JOB_NAME);
    expect(data).toEqual(payload);
    expect(opts).toMatchObject({
      jobId: 'acme/app:7:abcdef1234567890',
      attempts: 5,
      backoff: { type: 'exponential', delay: 5_000 },
    });
  });

  it('builds a deterministic job id from coordinates', () => {
    expect(buildJobId(payload)).toBe('acme/app:7:abcdef1234567890');
  });
});
