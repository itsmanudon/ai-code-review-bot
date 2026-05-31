import { Module } from '@nestjs/common';
import { GithubAuthService } from './github-auth.service';
import { GithubContentService } from './github-content.service';
import { GithubPrService } from './github-pr.service';
import { GithubReviewService } from './github-review.service';
import { RateLimitTracker } from './rate-limit.tracker';

@Module({
  providers: [
    GithubAuthService,
    GithubPrService,
    GithubReviewService,
    GithubContentService,
    RateLimitTracker,
  ],
  exports: [
    GithubAuthService,
    GithubPrService,
    GithubReviewService,
    GithubContentService,
    RateLimitTracker,
  ],
})
export class GithubModule {}
