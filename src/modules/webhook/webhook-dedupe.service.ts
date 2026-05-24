import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

@Injectable()
export class WebhookDedupeService {
  constructor(private readonly redis: RedisService) {}

  /**
   * Claims a delivery id. Returns true if this is the first time we've seen it
   * within the TTL window, false if it's a replay we should ignore.
   */
  async claim(deliveryId: string, ttlSeconds: number): Promise<boolean> {
    const key = `webhook:dedupe:${deliveryId}`;
    const res = await this.redis.client.set(key, '1', 'EX', ttlSeconds, 'NX');
    return res === 'OK';
  }
}
