import { Global, Module } from '@nestjs/common';
import { InstallationRepository } from './installation.repository';
import { PrismaService } from './prisma.service';
import { ReviewRepository } from './review.repository';

@Global()
@Module({
  providers: [PrismaService, ReviewRepository, InstallationRepository],
  exports: [PrismaService, ReviewRepository, InstallationRepository],
})
export class PersistenceModule {}
