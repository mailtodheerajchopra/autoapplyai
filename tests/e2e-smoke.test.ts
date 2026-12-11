/**
 * End-to-end smoke test through the real HTTP surface — the "does a brand-new
 * user actually get value?" path, independent of any demo persona:
 *
 *   register → upload CV → run discovery (202 + poll) → jobs land →
 *   save a search → request reset code → reset password → re-login
 *
 * Uses the deterministic Greenhouse/Stripe fixture injected in tests/setup.ts,
 * so the discovery tier needs no AI key and no live network.
 */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';

const app = createApp();

const CV_TEXT =
  'Jordan Rivera — Full Stack Developer with 6 years experience. ' +
  'Current employer: Northwind Labs. Skills: React, Node.js, TypeScript, REST APIs.';

describe('E2E smoke: new user journey', () => {
  it('registers, uploads a CV, discovers jobs, saves a search, and resets the password', async () => {
    const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.dev`;
    const oldPassword = 'e2e-old-secret';
    const newPassword = 'e2e-new-secret';

    // 1) Register — self-service signup lands as a candidate with a durable token.
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Jordan Rivera', email, password: oldPassword });
    expect(reg.status).toBe(201);
    expect(reg.body.persisted).toBe(true);
    const token = reg.body.token as string;
    const auth = { Authorization: `Bearer ${token}` };

    // 2) Upload + parse a CV (txt path → local parser when no AI key).
    const upload = await request(app)
      .post('/api/resumes/upload')
      .set(auth)
      .send({ fileName: 'jordan-cv.txt', fileType: 'txt', rawText: CV_TEXT });
    expect(upload.status).toBe(201);
    expect((await request(app).get('/api/resumes').set(auth)).body.length).toBe(1);

    // 3) Run discovery. The default board tier resolves to the Stripe fixture.
    const kick = await request(app)
      .post('/api/agent/discover')
      .set(auth)
      .send({ keywords: ['Full Stack Developer'], sources: ['Greenhouse'], minMatchScore: 0 });
    expect(kick.status).toBe(202);
    expect(kick.body.jobId).toMatch(/^disc_/);

    let final: any = null;
    for (let i = 0; i < 120; i++) {
      const poll = await request(app).get(`/api/agent/discover/${kick.body.jobId}`).set(auth);
      if (poll.status === 200 && ['completed', 'failed'].includes(poll.body.status)) {
        final = poll.body;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(final).not.toBeNull();
    expect(final.status).toBe('completed');
    expect(final.result.jobsFound).toBeGreaterThan(0);

    // 4) Postings actually landed in the user's feed.
    const jobs = (await request(app).get('/api/jobs').set(auth)).body;
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.some((j: { company?: string }) => /stripe/i.test(j.company || ''))).toBe(true);

    // 5) Save the search for daily alerts.
    const saved = await request(app)
      .post('/api/saved-searches')
      .set(auth)
      .send({
        name: 'Full Stack Developer',
        keywords: ['Full Stack Developer'],
        sources: ['Greenhouse'],
        remoteOnly: false,
        minMatchScore: 0,
      });
    expect(saved.status).toBe(201);
    expect((await request(app).get('/api/saved-searches').set(auth)).body).toHaveLength(1);

    // 6) Password reset by email code.
    const forgot = await request(app).post('/api/auth/forgot-password').send({ email });
    expect(forgot.status).toBe(200);
    expect(forgot.body.resetCode).toMatch(/^\d{6}$/);

    const reset = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code: forgot.body.resetCode, newPassword });
    expect(reset.status).toBe(200);
    expect(reset.body.persisted).toBe(true);

    // 7) Old password is dead; new password logs in and the session is the same user.
    expect((await request(app).post('/api/auth/login').send({ email, password: oldPassword })).status).toBe(401);
    const relogin = await request(app).post('/api/auth/login').send({ email, password: newPassword });
    expect(relogin.status).toBe(200);
    const me = await request(app)
      .get('/api/auth/me')
      .set({ Authorization: `Bearer ${relogin.body.token}` });
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
  });

  it('blocks discovery before a CV is uploaded (CV gate)', async () => {
    const email = `e2e-nocv-${Date.now()}@test.dev`;
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'No CV', email, password: 'secret-1' });
    const res = await request(app)
      .post('/api/agent/discover')
      .set({ Authorization: `Bearer ${reg.body.token}` })
      .send({ keywords: ['Anything'] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/CV/i);
  });
});
