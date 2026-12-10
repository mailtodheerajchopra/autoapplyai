import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';

describe('password reset via email code', () => {
  const app = createApp();

  it('issues a code, resets the password, and invalidates the old one', async () => {
    const email = `pw-reset-${Date.now()}@test.dev`;
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Reset Me', email, password: 'old-secret-1' });
    expect(reg.status).toBe(201);

    const forgot = await request(app).post('/api/auth/forgot-password').send({ email });
    expect(forgot.status).toBe(200);
    expect(forgot.body.sent).toBe(true);
    // Non-production exposes the code so local flows are testable.
    expect(forgot.body.resetCode).toMatch(/^\d{6}$/);

    const code = forgot.body.resetCode as string;

    // Wrong code is rejected and does not change the password.
    const wrong = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code: '000000', newPassword: 'new-secret-1' });
    expect(wrong.status).toBe(400);

    // Correct code updates the password and is durable before responding.
    const ok = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code, newPassword: 'new-secret-1' });
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
    expect(ok.body.persisted).toBe(true);

    // Old password no longer authenticates; the new one does.
    expect((await request(app).post('/api/auth/login').send({ email, password: 'old-secret-1' })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email, password: 'new-secret-1' })).status).toBe(200);

    // The code is single-use.
    const reuse = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code, newPassword: 'third-secret-1' });
    expect(reuse.status).toBe(400);
  });

  it('answers generically for unknown emails (no account enumeration, no code)', async () => {
    const res = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: `nobody-${Date.now()}@test.dev` });
    expect(res.status).toBe(200);
    expect(res.body.sent).toBe(true);
    expect(res.body.resetCode).toBeUndefined();
  });

  it('rejects a reset without the required fields', async () => {
    const res = await request(app).post('/api/auth/reset-password').send({ email: 'x@test.dev' });
    expect(res.status).toBe(400);
  });

  it('rejects a new password shorter than 6 characters', async () => {
    const email = `pw-short-${Date.now()}@test.dev`;
    await request(app).post('/api/auth/register').send({ name: 'Short', email, password: 'old-secret-1' });
    const forgot = await request(app).post('/api/auth/forgot-password').send({ email });
    const res = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code: forgot.body.resetCode, newPassword: 'abc' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least 6/i);
  });
});
