import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RawBodyRequest } from '@nestjs/common';
import { Request } from 'express';
import { EventBus } from '../../events/event-bus.service';
import { PrAction, REVIEW_EVENTS } from '../../events/types';
import { verifyGithubSignature } from './github-signature';
import { SlashCommandService } from './slash-command.service';
import { WebhookDedupeService } from './webhook-dedupe.service';

const RELEVANT_ACTIONS = new Set<PrAction>([
  'opened',
  'synchronize',
  'reopened',
  'ready_for_review',
]);

interface PullRequestEventBody {
  action?: string;
  installation?: { id?: number };
  repository?: { name?: string; owner?: { login?: string } };
  pull_request?: {
    number?: number;
    draft?: boolean;
    head?: { sha?: string };
    base?: { sha?: string };
  };
}

interface IssueCommentEventBody {
  action?: string;
  installation?: { id?: number };
  repository?: { name?: string; owner?: { login?: string } };
  // For PR comments, `issue.pull_request` is present (just a {url} stub).
  issue?: { number?: number; pull_request?: object };
  comment?: { id?: number; body?: string };
  sender?: { login?: string; type?: string };
}

@Controller('webhooks')
export class WebhookController {
  private readonly logger = new Logger(WebhookController.name);

  constructor(
    private readonly config: ConfigService,
    private readonly dedupe: WebhookDedupeService,
    private readonly bus: EventBus,
    private readonly slashCommands: SlashCommandService,
  ) {}

  @Post('github')
  @HttpCode(HttpStatus.NO_CONTENT)
  async handle(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Headers('x-github-event') event: string | undefined,
    @Headers('x-github-delivery') deliveryId: string | undefined,
    @Body() body: PullRequestEventBody & IssueCommentEventBody,
  ): Promise<void> {
    const secret = this.config.getOrThrow<string>('GITHUB_WEBHOOK_SECRET');

    if (!req.rawBody || !verifyGithubSignature(req.rawBody, signature, secret)) {
      this.logger.warn({ deliveryId, event }, 'rejected webhook: bad signature');
      throw new UnauthorizedException();
    }

    if (!deliveryId) {
      throw new BadRequestException('missing X-GitHub-Delivery');
    }

    // Dedupe applies to every supported event type — protects against GitHub retries.
    const ttl = this.config.get<number>('WEBHOOK_DEDUPE_TTL_SECONDS', 86_400);
    const fresh = await this.dedupe.claim(deliveryId, ttl);
    if (!fresh) {
      this.logger.debug({ deliveryId }, 'replayed delivery — ignoring');
      return;
    }

    if (event === 'pull_request') {
      return this.handlePullRequest(body, deliveryId);
    }
    if (event === 'issue_comment') {
      return this.handleIssueComment(body, deliveryId);
    }
    // Other events are silently dropped; we still consumed the delivery id
    // to prevent retries from re-entering the pipeline.
  }

  private handlePullRequest(body: PullRequestEventBody, deliveryId: string): void {
    const action = body.action;
    if (!action || !RELEVANT_ACTIONS.has(action as PrAction)) return;

    if (body.pull_request?.draft) {
      // Ignore drafts; reviews kick in when ready_for_review fires.
      return;
    }

    const repository = body.repository;
    const pr = body.pull_request;
    const installationId = body.installation?.id;
    if (
      !repository?.owner?.login ||
      !repository.name ||
      !pr?.number ||
      !pr.head?.sha ||
      !pr.base?.sha ||
      installationId === undefined
    ) {
      throw new BadRequestException('malformed pull_request payload');
    }

    this.bus.emit(REVIEW_EVENTS.Requested, {
      deliveryId,
      installationId,
      owner: repository.owner.login,
      repo: repository.name,
      prNumber: pr.number,
      headSha: pr.head.sha,
      baseSha: pr.base.sha,
      action: action as PrAction,
      enqueuedAt: new Date().toISOString(),
    });
  }

  private async handleIssueComment(body: IssueCommentEventBody, deliveryId: string): Promise<void> {
    // Only act on newly created comments.
    if (body.action !== 'created') return;
    // GitHub fires `issue_comment` for both issues and PR comments. The
    // `issue.pull_request` field is the discriminator.
    if (!body.issue?.pull_request) return;

    const installationId = body.installation?.id;
    const owner = body.repository?.owner?.login;
    const repo = body.repository?.name;
    const prNumber = body.issue?.number;
    const commentId = body.comment?.id;
    const commentBody = body.comment?.body;
    const sender = body.sender?.login;
    const senderType = body.sender?.type ?? 'User';

    if (
      installationId === undefined ||
      !owner ||
      !repo ||
      !prNumber ||
      commentId === undefined ||
      !sender ||
      typeof commentBody !== 'string'
    ) {
      throw new BadRequestException('malformed issue_comment payload');
    }

    await this.slashCommands.handle({
      installationId,
      owner,
      repo,
      prNumber,
      sender,
      senderType,
      commentBody,
      commentId,
      deliveryId,
    });
  }
}
