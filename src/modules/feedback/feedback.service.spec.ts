import { Test } from '@nestjs/testing';
import { FeedbackReaction } from '@prisma/client';
import { ReviewRepository } from '../../persistence/review.repository';
import { FeedbackService } from './feedback.service';

describe('FeedbackService', () => {
  let service: FeedbackService;
  let repo: { recordFeedbackByCommentId: jest.Mock };

  beforeEach(async () => {
    repo = { recordFeedbackByCommentId: jest.fn().mockResolvedValue({ findingId: 'f1' }) };
    const moduleRef = await Test.createTestingModule({
      providers: [FeedbackService, { provide: ReviewRepository, useValue: repo }],
    }).compile();
    service = moduleRef.get(FeedbackService);
  });

  it('records acknowledged feedback for a reply to a bot comment', async () => {
    await service.handleReply({ parentCommentId: 555, replyingUser: 'alice' });
    expect(repo.recordFeedbackByCommentId).toHaveBeenCalledWith(
      BigInt(555),
      FeedbackReaction.acknowledged,
      'alice',
    );
  });

  it('drops replies silently when the parent is not a bot comment (no finding)', async () => {
    repo.recordFeedbackByCommentId.mockResolvedValueOnce(null);
    await expect(
      service.handleReply({ parentCommentId: 999, replyingUser: 'alice' }),
    ).resolves.toBeUndefined();
  });

  it('records each comment on a resolved thread as acknowledged', async () => {
    await service.handleThreadResolved({
      commentIds: [100, 200, 300],
      resolvedBy: 'bob',
    });
    expect(repo.recordFeedbackByCommentId).toHaveBeenCalledTimes(3);
    for (const id of [100, 200, 300]) {
      expect(repo.recordFeedbackByCommentId).toHaveBeenCalledWith(
        BigInt(id),
        FeedbackReaction.acknowledged,
        'bob',
      );
    }
  });

  it('reports only the comments that mapped to findings on a mixed thread', async () => {
    repo.recordFeedbackByCommentId
      .mockResolvedValueOnce(null) // 100 isn't ours
      .mockResolvedValueOnce({ findingId: 'f2' }) // 200 is ours
      .mockResolvedValueOnce(null); // 300 isn't ours
    await service.handleThreadResolved({ commentIds: [100, 200, 300], resolvedBy: 'bob' });
    expect(repo.recordFeedbackByCommentId).toHaveBeenCalledTimes(3);
  });
});
