import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { GithubModule } from '../github/github.module';
import { ReviewChunker } from './chunker';
import { ContextResolver } from './context-resolver';
import { ReviewEngineService } from './review-engine.service';

@Module({
  imports: [ClaudeModule, GithubModule],
  providers: [ReviewEngineService, ReviewChunker, ContextResolver],
  exports: [ReviewEngineService],
})
export class ReviewEngineModule {}
