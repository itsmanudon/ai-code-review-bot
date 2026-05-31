import { Module } from '@nestjs/common';
import { GuardrailsModule } from '../guardrails/guardrails.module';
import { AdminAuthGuard } from './admin-auth.guard';
import { AdminController } from './admin.controller';

// ReviewRepository comes from the @Global PersistenceModule; GuardrailsService
// is module-scoped so it's imported explicitly.
@Module({
  imports: [GuardrailsModule],
  controllers: [AdminController],
  providers: [AdminAuthGuard],
})
export class AdminModule {}
