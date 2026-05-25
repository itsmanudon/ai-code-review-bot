import { Module } from '@nestjs/common';
import { GithubAuthService } from './github-auth.service';
import { GithubPrService } from './github-pr.service';
import { GithubReviewService } from './github-review.service';

@Module({
  providers: [GithubAuthService, GithubPrService, GithubReviewService],
  exports: [GithubAuthService, GithubPrService, GithubReviewService],
})
export class GithubModule {}
