import { Module } from '@nestjs/common';
import { ClaudeModule } from '../claude/claude.module';
import { ReviewChunker } from './chunker';
import { ReviewEngineService } from './review-engine.service';

@Module({
  imports: [ClaudeModule],
  providers: [ReviewEngineService, ReviewChunker],
  exports: [ReviewEngineService],
})
export class ReviewEngineModule {}
