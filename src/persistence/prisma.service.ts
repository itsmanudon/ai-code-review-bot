import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Thin Nest-lifecycle wrapper around PrismaClient. Single shared connection
 * pool across the process; injectable via Nest DI so service code can hold
 * a typed reference instead of importing the global client.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Postgres connection pool ready');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
