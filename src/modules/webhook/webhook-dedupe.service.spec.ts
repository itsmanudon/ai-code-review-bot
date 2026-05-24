import { Test } from '@nestjs/testing';
import { RedisService } from '../../redis/redis.service';
import { WebhookDedupeService } from './webhook-dedupe.service';

class InMemoryRedis {
  private store = new Map<string, { value: string; expiresAt: number }>();

  async set(
    key: string,
    value: string,
    _ex: 'EX',
    ttlSeconds: number,
    _nx: 'NX',
  ): Promise<'OK' | null> {
    const now = Date.now();
    const existing = this.store.get(key);
    if (existing && existing.expiresAt > now) return null;
    this.store.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
    return 'OK';
  }
}

describe('WebhookDedupeService', () => {
  let service: WebhookDedupeService;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        WebhookDedupeService,
        { provide: RedisService, useValue: { client: new InMemoryRedis() } },
      ],
    }).compile();
    service = moduleRef.get(WebhookDedupeService);
  });

  it('claims a fresh delivery', async () => {
    expect(await service.claim('delivery-1', 60)).toBe(true);
  });

  it('rejects a replayed delivery within the TTL', async () => {
    await service.claim('delivery-2', 60);
    expect(await service.claim('delivery-2', 60)).toBe(false);
  });

  it('treats different delivery ids independently', async () => {
    await service.claim('delivery-a', 60);
    expect(await service.claim('delivery-b', 60)).toBe(true);
  });
});
