import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { adminBearerMiddleware } from './admin-bearer.middleware';

const TOKEN = 'super-secret-admin-token';

function res() {
  const r: Partial<Response> & { statusCode?: number; payload?: unknown } = {};
  r.status = jest.fn((code: number) => {
    r.statusCode = code;
    return r as Response;
  }) as unknown as Response['status'];
  r.json = jest.fn((body: unknown) => {
    r.payload = body;
    return r as Response;
  }) as unknown as Response['json'];
  return r as Response & { statusCode?: number };
}

function mw(token?: string) {
  const config = { get: jest.fn().mockReturnValue(token) } as unknown as ConfigService;
  return adminBearerMiddleware(config);
}

describe('adminBearerMiddleware', () => {
  it('calls next() with a correct bearer token', () => {
    const next = jest.fn();
    mw(TOKEN)({ headers: { authorization: `Bearer ${TOKEN}` } } as Request, res(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('401s a wrong token', () => {
    const next = jest.fn();
    const r = res();
    mw(TOKEN)({ headers: { authorization: 'Bearer nope' } } as Request, r, next);
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
  });

  it('401s a missing header', () => {
    const next = jest.fn();
    const r = res();
    mw(TOKEN)({ headers: {} } as Request, r, next);
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(401);
  });

  it('503s when no ADMIN_TOKEN is configured', () => {
    const next = jest.fn();
    const r = res();
    mw(undefined)({ headers: { authorization: `Bearer ${TOKEN}` } } as Request, r, next);
    expect(next).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(503);
  });
});
