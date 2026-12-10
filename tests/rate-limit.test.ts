import { describe, it, expect, afterEach } from 'vitest';
import type { Request, Response } from 'express';
import { rateLimit } from '../server/rateLimit.js';

function fakeRes() {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    set(key: string, value: string) { this.headers[key] = value; return this; },
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  return res;
}

const originalEnv = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = originalEnv;
});

describe('rateLimit', () => {
  it('allows up to the max within the window, then returns 429 with Retry-After', () => {
    process.env.NODE_ENV = 'production';
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    const req = { ip: '203.0.113.9', path: `/rl-${Date.now()}` } as unknown as Request;

    let nextCalls = 0;
    const next = () => { nextCalls += 1; };

    const r1 = fakeRes();
    limiter(req, r1 as unknown as Response, next);
    const r2 = fakeRes();
    limiter(req, r2 as unknown as Response, next);
    expect(nextCalls).toBe(2);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);

    const r3 = fakeRes();
    limiter(req, r3 as unknown as Response, next);
    expect(nextCalls).toBe(2); // blocked, next not called
    expect(r3.statusCode).toBe(429);
    expect(r3.headers['Retry-After']).toMatch(/^\d+$/);
    expect((r3.body as { error: string }).error).toMatch(/too many/i);
  });

  it('keys buckets per path so one route does not consume another', () => {
    process.env.NODE_ENV = 'production';
    const limiter = rateLimit({ windowMs: 60_000, max: 1 });
    const base = Date.now();
    const reqA = { ip: '203.0.113.10', path: `/a-${base}` } as unknown as Request;
    const reqB = { ip: '203.0.113.10', path: `/b-${base}` } as unknown as Request;
    let nextCalls = 0;
    const next = () => { nextCalls += 1; };

    limiter(reqA, fakeRes() as unknown as Response, next);
    limiter(reqA, fakeRes() as unknown as Response, next); // blocked
    limiter(reqB, fakeRes() as unknown as Response, next); // different path, allowed
    expect(nextCalls).toBe(2);
  });
});
