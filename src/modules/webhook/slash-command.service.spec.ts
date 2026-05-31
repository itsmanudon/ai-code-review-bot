import { Test } from '@nestjs/testing';
import { EventBus } from '../../events/event-bus.service';
import { REVIEW_EVENTS } from '../../events/types';
import { GithubAuthService } from '../github/github-auth.service';
import { SlashCommandService, SlashCommandContext } from './slash-command.service';

function makeOctokit(perm: 'admin' | 'maintain' | 'write' | 'read' | 'none' | 'error') {
  const createForIssueComment = jest.fn().mockResolvedValue({ data: {} });
  const createComment = jest.fn().mockResolvedValue({ data: { id: 100 } });
  const get = jest.fn().mockResolvedValue({
    data: {
      head: { sha: 'h'.repeat(40) },
      base: { sha: 'b'.repeat(40) },
    },
  });

  const getCollaboratorPermissionLevel = jest.fn().mockImplementation(async () => {
    if (perm === 'error') throw Object.assign(new Error('forbidden'), { status: 403 });
    return { data: { permission: perm } };
  });

  return {
    repos: { getCollaboratorPermissionLevel },
    reactions: { createForIssueComment },
    issues: { createComment },
    pulls: { get },
    _spies: { createForIssueComment, createComment, get, getCollaboratorPermissionLevel },
  };
}

async function build(perm: Parameters<typeof makeOctokit>[0]) {
  const octokit = makeOctokit(perm);
  const bus = { emit: jest.fn() } as unknown as EventBus & { emit: jest.Mock };
  const moduleRef = await Test.createTestingModule({
    providers: [
      SlashCommandService,
      {
        provide: GithubAuthService,
        useValue: { forInstallation: jest.fn().mockReturnValue(octokit) },
      },
      { provide: EventBus, useValue: bus },
    ],
  }).compile();
  return { svc: moduleRef.get(SlashCommandService), octokit, bus };
}

function ctx(overrides: Partial<SlashCommandContext> = {}): SlashCommandContext {
  return {
    installationId: 99,
    owner: 'acme',
    repo: 'app',
    prNumber: 7,
    sender: 'alice',
    senderType: 'User',
    commentBody: '/review',
    commentId: 555,
    deliveryId: 'd-1',
    ...overrides,
  };
}

describe('SlashCommandService', () => {
  it('skips comments from Bot accounts (avoid loops)', async () => {
    const { svc, octokit, bus } = await build('admin');
    await svc.handle(ctx({ senderType: 'Bot', sender: 'ai-code-review-bot[bot]' }));
    expect(octokit._spies.getCollaboratorPermissionLevel).not.toHaveBeenCalled();
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('silently ignores non-commands (no permission lookup, no reaction)', async () => {
    const { svc, octokit, bus } = await build('admin');
    await svc.handle(ctx({ commentBody: 'LGTM' }));
    expect(octokit._spies.getCollaboratorPermissionLevel).not.toHaveBeenCalled();
    expect(octokit._spies.createForIssueComment).not.toHaveBeenCalled();
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('silently ignores commands from users without write access', async () => {
    const { svc, octokit, bus } = await build('read');
    await svc.handle(ctx({ commentBody: '/review' }));
    expect(octokit._spies.createForIssueComment).not.toHaveBeenCalled();
    expect(octokit._spies.createComment).not.toHaveBeenCalled();
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('treats permission-lookup errors as "no permission"', async () => {
    const { svc, bus } = await build('error');
    await svc.handle(ctx({ commentBody: '/review' }));
    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('/help posts the help message to the PR', async () => {
    const { svc, octokit } = await build('write');
    await svc.handle(ctx({ commentBody: '/help' }));
    expect(octokit._spies.createForIssueComment).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'eyes', comment_id: 555 }),
    );
    expect(octokit._spies.createComment).toHaveBeenCalledTimes(1);
    expect(octokit._spies.createComment.mock.calls[0][0].body).toContain('/review');
  });

  it('/review emits pr.review.requested with the head/base SHAs and a job-id suffix', async () => {
    const { svc, octokit, bus } = await build('maintain');
    await svc.handle(ctx({ commentBody: '/review' }));

    expect(octokit._spies.get).toHaveBeenCalledTimes(1);
    expect(bus.emit).toHaveBeenCalledTimes(1);
    const [name, payload] = bus.emit.mock.calls[0];
    expect(name).toBe(REVIEW_EVENTS.Requested);
    expect(payload).toMatchObject({
      owner: 'acme',
      repo: 'app',
      prNumber: 7,
      headSha: 'h'.repeat(40),
      baseSha: 'b'.repeat(40),
      action: 'synchronize',
      jobIdSuffix: 'cmd-555',
      installationId: 99,
    });
  });

  it('still triggers the review when the reaction call fails', async () => {
    const { svc, octokit, bus } = await build('admin');
    octokit._spies.createForIssueComment.mockRejectedValueOnce(new Error('no scope'));
    await svc.handle(ctx({ commentBody: '/review' }));
    expect(bus.emit).toHaveBeenCalledTimes(1);
  });
});
