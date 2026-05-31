import { Injectable } from '@nestjs/common';
import { Installation } from '@prisma/client';
import { PrismaService } from './prisma.service';

@Injectable()
export class InstallationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Upserts an installation row. Called on the first review for an installation
   * so per-installation cap overrides can land here without env changes.
   */
  async ensure(id: bigint, account: string): Promise<Installation> {
    return this.prisma.installation.upsert({
      where: { id },
      create: { id, account },
      update: { account },
    });
  }

  async findById(id: bigint): Promise<Installation | null> {
    return this.prisma.installation.findUnique({ where: { id } });
  }
}
