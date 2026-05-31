import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import type { Request } from 'express';

/**
 * Gates every /admin/* route behind a bearer token (`ADMIN_TOKEN`). The token
 * is compared in constant time. If no token is configured the admin surface is
 * treated as disabled (503) rather than open — there is no unauthenticated path.
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.get<string>('ADMIN_TOKEN');
    if (!expected) {
      throw new ServiceUnavailableException('Admin API is disabled (ADMIN_TOKEN not configured).');
    }

    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers['authorization'];
    const provided =
      typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';

    if (!provided || !constantTimeEquals(provided, expected)) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

/** Length-safe, constant-time string comparison (avoids early-exit timing leaks). */
function constantTimeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}
