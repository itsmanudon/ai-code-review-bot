import { Module } from '@nestjs/common';
import { GithubAuthService } from './github-auth.service';
import { GithubContentService } from './github-content.service';
import { GithubPrService } from './github-pr.service';
import { GithubReviewService } from './github-review.service';

@Module({
  providers: [GithubAuthService, GithubPrService, GithubReviewService, GithubContentService],
  exports: [GithubAuthService, GithubPrService, GithubReviewService, GithubContentService],
})
export class GithubModule {}
