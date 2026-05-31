import { ConfigService } from '@nestjs/config';
import {
  ExecutionContext,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AdminAuthGuard } from './admin-auth.guard';

const TOKEN = 'super-secret-admin-token';

function context(authHeader?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers: authHeader ? { authorization: authHeader } : {} }),
    }),
  } as unknown as ExecutionContext;
}

function guardWith(token?: string): AdminAuthGuard {
  const config = { get: jest.fn().mockReturnValue(token) } as unknown as ConfigService;
  return new AdminAuthGuard(config);
}

describe('AdminAuthGuard', () => {
  it('allows a request with the correct bearer token', () => {
    expect(guardWith(TOKEN).canActivate(context(`Bearer ${TOKEN}`))).toBe(true);
  });

  it('rejects a wrong token', () => {
    expect(() => guardWith(TOKEN).canActivate(context('Bearer nope'))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a missing Authorization header', () => {
    expect(() => guardWith(TOKEN).canActivate(context())).toThrow(UnauthorizedException);
  });

  it('rejects a non-bearer scheme', () => {
    expect(() => guardWith(TOKEN).canActivate(context(`Basic ${TOKEN}`))).toThrow(
      UnauthorizedException,
    );
  });

  it('is disabled (503) when no ADMIN_TOKEN is configured', () => {
    expect(() => guardWith(undefined).canActivate(context(`Bearer ${TOKEN}`))).toThrow(
      ServiceUnavailableException,
    );
  });
});
