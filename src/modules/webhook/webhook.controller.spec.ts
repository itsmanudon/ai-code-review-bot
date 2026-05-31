import * as crypto from 'crypto';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { EventBus } from '../../events/event-bus.service';
import { REVIEW_EVENTS } from '../../events/types';
import { FeedbackService } from '../feedback/feedback.service';
import { SlashCommandService } from './slash-command.service';
import { WebhookController } from './webhook.controller';
import { WebhookDedupeService } from './webhook-dedupe.service';

const SECRET = 'webhook-test-secret-16ch';

function sign(body: Buffer): string {
  return 'sha256=' + crypto.createHmac('sha256', SECRET).update(body).digest('hex');
}

function pullRequestPayload(overrides: Record<string, unknown> = {}) {
  return {
    action: 'opened',
    installation: { id: 99 },
    repository: { name: 'app', owner: { login: 'acme' } },
    pull_request: {
      number: 7,
      draft: false,
      head: { sha: 'h'.repeat(40) },
      base: { sha: 'b'.repeat(40) },
    },
    ...overrides,
  };
}

describe('WebhookController', () => {
  let controller: WebhookController;
  let bus: { emit: jest.Mock };
  let dedupe: { claim: jest.Mock };
  let feedback: { handleReply: jest.Mock; handleThreadResolved: jest.Mock };
  let slashCommands: { handle: jest.Mock };

  beforeEach(async () => {
    bus = { emit: jest.fn() };
    dedupe = { claim: jest.fn().mockResolvedValue(true) };
    feedback = {
      handleReply: jest.fn().mockResolvedValue(undefined),
      handleThreadResolved: jest.fn().mockResolvedValue(undefined),
    };
    slashCommands = { handle: jest.fn().mockResolvedValue(undefined) };

    const config = {
      getOrThrow: jest.fn().mockReturnValue(SECRET),
      get: jest.fn().mockReturnValue(60),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [WebhookController],
      providers: [
        { provide: ConfigService, useValue: config },
        { provide: WebhookDedupeService, useValue: dedupe },
        { provide: EventBus, useValue: bus },
        { provide: FeedbackService, useValue: feedback },
        { provide: SlashCommandService, useValue: slashCommands },
      ],
    }).compile();
    controller = moduleRef.get(WebhookController);
  });

  function call(opts: {
    body?: object;
    rawBodyOverride?: Buffer;
    signatureOverride?: string | undefined;
    event?: string;
    deliveryId?: string | undefined;
  }) {
    const body = opts.body ?? pullRequestPayload();
    const rawBody = opts.rawBodyOverride ?? Buffer.from(JSON.stringify(body));
    const signature = 'signatureOverride' in opts ? opts.signatureOverride : sign(rawBody);
    const deliveryId = 'deliveryId' in opts ? opts.deliveryId : 'd-1';
    const req = { rawBody } as never;
    return controller.handle(
      req,
      signature,
      opts.event ?? 'pull_request',
      deliveryId,
      body as never,
    );
  }

  it('emits pr.review.requested on a valid opened PR', async () => {
    await call({});
    expect(bus.emit).toHaveBeenCalledTimes(1);
    const [name, payload] = bus.emit.mock.calls[0];
    expect(name).toBe(REVIEW_EVENTS.Requested);
    expect(payload).toMatchObject({
      deliveryId: 'd-1',
      owner: 'acme',
      repo: 'app',
      prNumber: 7,
      action: 'opened',
    });
  });

  it('rejects an invalid signature', async () => {
    await expect(call({ signatureOverride: 'sha256=' + '0'.repeat(64) })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('rejects a missing signature', async () => {
    await expect(call({ signatureOverride: undefined as unknown as string })).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('throws BadRequest when X-GitHub-Delivery is missing', async () => {
    await expect(call({ deliveryId: undefined })).rejects.toThrow(BadRequestException);
  });

  it('ignores non-pull_request events', async () => {
    await call({ event: 'push' });
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('ignores irrelevant PR actions', async () => {
    await call({ body: pullRequestPayload({ action: 'labeled' }) });
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('ignores draft PRs on opened', async () => {
    await call({
      body: pullRequestPayload({
        pull_request: {
          number: 7,
          draft: true,
          head: { sha: 'a'.repeat(40) },
          base: { sha: 'b'.repeat(40) },
        },
      }),
    });
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('no-ops on replayed deliveries', async () => {
    dedupe.claim.mockResolvedValueOnce(false);
    await call({});
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('rejects malformed payloads with BadRequest', async () => {
    await expect(call({ body: pullRequestPayload({ pull_request: {} }) })).rejects.toThrow(
      BadRequestException,
    );
  });

  describe('pull_request_review_comment (feedback capture)', () => {
    const replyBody = (overrides: Record<string, unknown> = {}) => ({
      action: 'created',
      comment: { id: 200, in_reply_to_id: 555, body: 'fixed it' },
      sender: { login: 'alice', type: 'User' },
      ...overrides,
    });

    it('dispatches a reply to the feedback service', async () => {
      await call({ event: 'pull_request_review_comment', body: replyBody() });
      expect(feedback.handleReply).toHaveBeenCalledWith({
        parentCommentId: 555,
        replyingUser: 'alice',
        body: 'fixed it',
      });
    });

    it('ignores top-level review comments (no in_reply_to_id)', async () => {
      await call({
        event: 'pull_request_review_comment',
        body: replyBody({ comment: { id: 200, body: '...' } }),
      });
      expect(feedback.handleReply).not.toHaveBeenCalled();
    });

    it('ignores bot replies (avoid feedback loops on our own comments)', async () => {
      await call({
        event: 'pull_request_review_comment',
        body: replyBody({ sender: { login: 'ai-code-review-bot[bot]', type: 'Bot' } }),
      });
      expect(feedback.handleReply).not.toHaveBeenCalled();
    });

    it('ignores edited/deleted comment actions', async () => {
      await call({
        event: 'pull_request_review_comment',
        body: replyBody({ action: 'edited' }),
      });
      expect(feedback.handleReply).not.toHaveBeenCalled();
    });
  });

  describe('pull_request_review_thread (feedback capture)', () => {
    const threadBody = (overrides: Record<string, unknown> = {}) => ({
      action: 'resolved',
      thread: { comments: [{ id: 100 }, { id: 200 }, { id: 300 }] },
      sender: { login: 'bob', type: 'User' },
      ...overrides,
    });

    it('dispatches resolved threads to the feedback service', async () => {
      await call({ event: 'pull_request_review_thread', body: threadBody() });
      expect(feedback.handleThreadResolved).toHaveBeenCalledWith({
        commentIds: [100, 200, 300],
        resolvedBy: 'bob',
      });
    });

    it("ignores unresolve actions (we don't undo feedback)", async () => {
      await call({
        event: 'pull_request_review_thread',
        body: threadBody({ action: 'unresolved' }),
      });
      expect(feedback.handleThreadResolved).not.toHaveBeenCalled();
    });

    it('skips threads with no parseable comment ids', async () => {
      await call({
        event: 'pull_request_review_thread',
        body: threadBody({ thread: { comments: [] } }),
      });
      expect(feedback.handleThreadResolved).not.toHaveBeenCalled();
    });
  });

  describe('issue_comment dispatch', () => {
    const commentBody = (overrides: Record<string, unknown> = {}) => ({
      action: 'created',
      installation: { id: 99 },
      repository: { name: 'app', owner: { login: 'acme' } },
      issue: { number: 7, pull_request: { url: 'https://example.com' } },
      comment: { id: 555, body: '/review' },
      sender: { login: 'alice', type: 'User' },
      ...overrides,
    });

    it('dispatches a PR comment to the slash-command service', async () => {
      await call({ event: 'issue_comment', body: commentBody() });
      expect(slashCommands.handle).toHaveBeenCalledTimes(1);
      expect(slashCommands.handle).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: 'acme',
          repo: 'app',
          prNumber: 7,
          sender: 'alice',
          senderType: 'User',
          commentBody: '/review',
          commentId: 555,
        }),
      );
      expect(bus.emit).not.toHaveBeenCalled();
    });

    it('ignores issue comments on issues (not PRs)', async () => {
      await call({
        event: 'issue_comment',
        body: commentBody({ issue: { number: 7 } }), // no pull_request field
      });
      expect(slashCommands.handle).not.toHaveBeenCalled();
    });

    it('ignores edited/deleted comment actions', async () => {
      await call({ event: 'issue_comment', body: commentBody({ action: 'edited' }) });
      expect(slashCommands.handle).not.toHaveBeenCalled();
    });

    it('throws BadRequest on malformed issue_comment payload', async () => {
      await expect(
        call({ event: 'issue_comment', body: commentBody({ comment: {} }) }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
