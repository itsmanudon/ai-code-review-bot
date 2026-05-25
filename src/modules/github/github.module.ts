import { Module } from '@nestjs/common';
import { GithubAuthService } from './github-auth.service';
import { GithubPrService } from './github-pr.service';

@Module({
  providers: [GithubAuthService, GithubPrService],
  exports: [GithubAuthService, GithubPrService],
})
export class GithubModule {}
