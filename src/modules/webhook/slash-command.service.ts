import { Injectable, Logger } from '@nestjs/common';
import { EventBus } from '../../events/event-bus.service';
import { PrAction, REVIEW_EVENTS } from '../../events/types';
import { GithubAuthService } from '../github/github-auth.service';
import { HELP_MESSAGE, parseSlashCommand, SlashCommandName } from './command-parser';

/** GitHub permission levels that grant the right to trigger bot commands. */
const ALLOWED_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

export interface SlashCommandContext {
  installationId: number;
  owner: string;
  repo: string;
  prNumber: number;
  sender: string;
  /** GitHub user type — `'Bot'` indicates an installation, including ourselves. */
  senderType: string;
  commentBody: string;
  commentId: number;
  deliveryId: string;
}

@Injectable()
export class SlashCommandService {
  private readonly logger = new Logger(SlashCommandService.name);

  constructor(
    private readonly auth: GithubAuthService,
    private readonly bus: EventBus,
  ) {}

  /**
   * Entry point invoked by the webhook controller for `issue_comment` events
   * that target a PR. Returns silently for non-commands or unauthorized users
   * (per issue spec: don't reply "you can't do that" — too noisy).
   */
  async handle(ctx: SlashCommandContext): Promise<void> {
    // Skip our own comments and other apps' (avoid command loops).
    if (ctx.senderType === 'Bot') return;

    const command = parseSlashCommand(ctx.commentBody);
    if (!command) return;

    const octokit = this.auth.forInstallation(ctx.installationId);

    const hasPermission = await this.hasWritePermission(octokit, ctx.owner, ctx.repo, ctx.sender);
    if (!hasPermission) {
      this.logger.warn(
        `${ctx.sender} attempted /${command.name} on ${ctx.owner}/${ctx.repo}#${ctx.prNumber} without write access`,
      );
      return;
    }

    // Acknowledge quickly so the user sees the bot heard them.
    await this.react(octokit, ctx, 'eyes');

    if (command.name === 'help') {
      await this.postHelp(octokit, ctx);
      return;
    }

    if (command.name === 'review') {
      await this.triggerReview(octokit, ctx);
      return;
    }
  }

  private async hasWritePermission(
    octokit: ReturnType<GithubAuthService['forInstallation']>,
    owner: string,
    repo: string,
    username: string,
  ): Promise<boolean> {
    try {
      const { data } = await octokit.repos.getCollaboratorPermissionLevel({
        owner,
        repo,
        username,
      });
      return ALLOWED_PERMISSIONS.has(data.permission);
    } catch (err) {
      // 403/404 from this endpoint means the user is not a collaborator at the
      // level we can see — treat as no permission, not as an outage.
      this.logger.debug(
        `permission lookup failed for ${username} on ${owner}/${repo}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private async react(
    octokit: ReturnType<GithubAuthService['forInstallation']>,
    ctx: SlashCommandContext,
    content: 'eyes' | '+1' | '-1',
  ): Promise<void> {
    try {
      await octokit.reactions.createForIssueComment({
        owner: ctx.owner,
        repo: ctx.repo,
        comment_id: ctx.commentId,
        content,
      });
    } catch (err) {
      // Reactions are nice-to-have; if the install lacks the right scope
      // we still want the rest of the command to run.
      this.logger.warn(
        `reaction "${content}" failed on ${ctx.owner}/${ctx.repo} comment ${ctx.commentId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async postHelp(
    octokit: ReturnType<GithubAuthService['forInstallation']>,
    ctx: SlashCommandContext,
  ): Promise<void> {
    await octokit.issues.createComment({
      owner: ctx.owner,
      repo: ctx.repo,
      issue_number: ctx.prNumber,
      body: HELP_MESSAGE,
    });
  }

  private async triggerReview(
    octokit: ReturnType<GithubAuthService['forInstallation']>,
    ctx: SlashCommandContext,
  ): Promise<void> {
    // The comment payload doesn't include the PR's head/base SHAs — fetch them.
    const { data: pr } = await octokit.pulls.get({
      owner: ctx.owner,
      repo: ctx.repo,
      pull_number: ctx.prNumber,
    });

    this.logger.log(
      `${ctx.sender} triggered /review on ${ctx.owner}/${ctx.repo}#${ctx.prNumber}@${pr.head.sha.slice(0, 7)}`,
    );

    this.bus.emit(REVIEW_EVENTS.Requested, {
      deliveryId: ctx.deliveryId,
      installationId: ctx.installationId,
      owner: ctx.owner,
      repo: ctx.repo,
      prNumber: ctx.prNumber,
      headSha: pr.head.sha,
      baseSha: pr.base.sha,
      // Synchronize is the closest fit for "the head exists, just re-review it".
      action: 'synchronize' as PrAction,
      enqueuedAt: new Date().toISOString(),
      // Suffix bypasses BullMQ's same-SHA dedupe — explicit user intent.
      jobIdSuffix: `cmd-${ctx.commentId}`,
    });
  }

  /** Exposed for the command name list; mirrors the public command set. */
  publicCommands(): SlashCommandName[] {
    return ['review', 'help'];
  }
}
