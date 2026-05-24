import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrReviewRequestedPayload } from '../../events/types';
import { GithubPrService } from '../github/github-pr.service';
import { REVIEW_QUEUE_NAME } from './queue.constants';

const concurrency = Math.max(1, Number(process.env.BULL_CONCURRENCY ?? 5));

@Processor(REVIEW_QUEUE_NAME, { concurrency })
export class ReviewWorker extends WorkerHost {
  private readonly logger = new Logger(ReviewWorker.name);

  constructor(private readonly prService: GithubPrService) {
    super();
  }

  async process(job: Job<PrReviewRequestedPayload>): Promise<void> {
    const p = job.data;
    const tag = `${p.owner}/${p.repo}#${p.prNumber}@${p.headSha.slice(0, 7)}`;

    const ctx = await this.prService.fetchPr({
      installationId: p.installationId,
      owner: p.owner,
      repo: p.repo,
      prNumber: p.prNumber,
    });

    const adds = ctx.files.reduce((n, f) => n + f.additions, 0);
    const dels = ctx.files.reduce((n, f) => n + f.deletions, 0);
    this.logger.log(
      `${tag} "${ctx.metadata.title}" by ${ctx.metadata.author} — ` +
        `${ctx.files.length}/${ctx.totalFiles} files, +${adds}/-${dels}` +
        (ctx.truncated ? ' [TRUNCATED]' : '') +
        ' — claude call pending #7 (prompt design)',
    );
  }
}
