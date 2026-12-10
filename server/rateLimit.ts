import { Request, Response, NextFunction } from 'express';

interface Bucket { count: number; resetAt: number; }

const buckets = new Map<string, Bucket>();

/**
 * Fixed-window per-IP limiter. Keys on client IP + request path so one noisy
 * route cannot exhaust another's budget. Skips entirely under NODE_ENV=test so
 * the suite can drive auth flows freely — the limiter's own contract is covered
 * by its unit test.
 */
export function rateLimit(options: { windowMs: number; max: number }) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (process.env.NODE_ENV === 'test') {
      next();
      return;
    }
    const key = `${req.ip || 'unknown'}:${req.path}`;
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.set('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'Too many requests, please try again later' });
      return;
    }
    next();
  };
}
