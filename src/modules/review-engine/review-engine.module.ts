import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { GithubModule } from '../github/github.module';
import { ReviewChunker } from './chunker';
import { IncrementalReviewService } from './incremental.service';
import { ReviewEngineService } from './review-engine.service';

@Module({
  imports: [ClaudeModule, GithubModule],
  providers: [ReviewEngineService, ReviewChunker, IncrementalReviewService],
  exports: [ReviewEngineService, IncrementalReviewService],
})
export class ReviewEngineModule {}
