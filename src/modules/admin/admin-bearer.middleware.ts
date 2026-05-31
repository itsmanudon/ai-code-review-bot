import { timingSafeEqual } from 'crypto';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';

/**
 * Express middleware that gates a mounted router (e.g. the Bull Board UI) behind
 * the same bearer `ADMIN_TOKEN` used by the rest of /admin. Returns 503 when no
 * token is configured (surface disabled) and 401 on a missing/wrong token.
 *
 * Note: a browser can't easily attach an Authorization header, so the dashboard
 * is intended to be reached through an authenticating proxy or a tool that sets
 * the header (curl, a header-injecting extension).
 */
export function adminBearerMiddleware(config: ConfigService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const expected = config.get<string>('ADMIN_TOKEN');
    if (!expected) {
      res.status(503).json({ message: 'Admin API is disabled (ADMIN_TOKEN not configured).' });
      return;
    }
    const header = req.headers['authorization'];
    const provided =
      typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!provided || !constantTimeEquals(provided, expected)) {
      res.status(401).json({ message: 'Unauthorized' });
      return;
    }
    next();
  };
}

/** Length-safe, constant-time string comparison. */
function constantTimeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}
