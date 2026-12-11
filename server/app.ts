import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { apiRouter } from './routes.js';
import { dbReady } from './db.js';
import { rateLimit } from './rateLimit.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Builds the full Express application (API + static serving) shared by:
 *  - server.ts      → local development (Vite middleware + app.listen)
 *  - api/index.ts   → Vercel serverless entry (handler without app.listen)
 */
export function createApp(options?: { spaFallback?: boolean }): express.Express {
  const app = express();

  // Behind Vercel/any reverse proxy, trust the first hop so req.ip is the real
  // client address (rate limiting depends on it). `1`, not `true`, so a client
  // cannot spoof X-Forwarded-For chains.
  app.set('trust proxy', 1);

  // Block all request handling until the database snapshot is hydrated —
  // a cold-started serverless instance must not serve stale seed data.
  app.use((_req, _res, next) => {
    dbReady.then(
      () => next(),
      (err) => next(err)
    );
  });

  // Body parsers with generous limits for resume uploads
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  // The browser extension calls this API from a chrome-extension:// origin.
  // Auth is a Bearer token (never cookies), so reflecting the extension origin
  // is safe and leaves the web app's same-origin posture untouched. Preflight
  // is answered only for extension origins.
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // Basic rate limiting for API routes (production hardening)
  app.use('/api', rateLimit({ windowMs: 60 * 1000, max: 300 }));
  // API router
  app.use('/api', apiRouter);

  // Health check endpoint
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Production static assets (dev mode mounts Vite middlewares on top instead)
  const distPath = path.resolve(__dirname, '..', 'dist');
  app.use(express.static(distPath));

  // Explicit 404s for missing /api/* and missing asset files — a JSON/asset
  // miss must never be answered with index.html (that masked broken assets).
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      next();
      return;
    }
    const wantsHtml = req.path === '/' || (!req.path.includes('.') && req.method === 'GET' && !req.path.startsWith('/api'));
    if (!wantsHtml) {
      res.status(404).json({ error: 'Not found', path: req.path });
      return;
    }
    next();
  });

  // SPA fallback for client-side routes (production only; dev uses Vite middleware)
  if (options?.spaFallback !== false) {
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  return app;
}
