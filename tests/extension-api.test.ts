import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { db } from '../server/db.js';
import { WorkdayApplication } from '../server/types.js';

const app = createApp();

async function registerUser(prefix: string): Promise<{ token: string; userId: string; email: string }> {
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.dev`;
  const res = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Extension Tester', email, password: 'secret-1' });
  expect(res.status).toBe(201);
  return { token: res.body.token, userId: res.body.user.id, email };
}

function makeApplication(userId: string, overrides: Partial<WorkdayApplication> = {}): WorkdayApplication {
  const now = new Date().toISOString();
  return {
    id: 'app_ext_' + Math.random().toString(36).slice(2, 8),
    userId,
    jobId: 'job_ext_1',
    jobTitle: 'Senior Full Stack Engineer',
    company: 'Acme',
    workdayPortalUrl: 'https://acme.wd1.myworkdayjobs.com/en-US/job/123',
    generatedAccount: {
      username: 'candidate@test.dev',
      generatedEmail: 'candidate@test.dev',
      // Must never appear in the extension payload.
      temporaryPasswordMasked: 'WkDay$SECRET',
      accountCreatedAt: now,
    },
    contactInformation: {
      legalFirstName: 'Jordan',
      legalLastName: 'Rivera',
      email: 'candidate@test.dev',
      phone: '+1 (555) 010-2030',
      addressLine1: '1 Main Street',
      city: 'Austin',
      state: 'TX',
      postalCode: '78701',
      country: 'United States',
    },
    workExperience: [
      {
        company: 'Northwind Labs',
        title: 'Full Stack Engineer',
        location: 'Remote',
        startDate: '2022-01',
        endDate: 'Present',
        isCurrent: true,
        bulletPoints: ['Built things.'],
      },
    ],
    education: [
      {
        institution: 'State University',
        degree: 'B.S.',
        fieldOfStudy: 'Computer Science',
        graduationYear: '2020',
      },
    ],
    questionAnswers: [
      {
        id: 'q1',
        question: 'Are you legally authorized to work in the United States?',
        category: 'legal',
        answer: 'Yes',
        reasoning: 'Profile says authorized.',
        confidence: 95,
        isUserReviewed: false,
      },
    ],
    tailoredCoverLetter: 'Dear Acme team, …',
    status: 'pending_review',
    submissionAudit: { auditLog: [] },
    emailVerification: {
      required: true,
      sentTo: 'candidate@test.dev',
      // Must never appear in the extension payload.
      verificationCode: '123456',
      isVerified: false,
      sentAt: now,
      expiresAt: now,
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('browser-extension API', () => {
  it('requires authentication', async () => {
    expect((await request(app).get('/api/workday/applications')).status).toBe(401);
    expect((await request(app).get('/api/workday/extension/payload/app_x')).status).toBe(401);
  });

  it('lists only the caller’s staged applications and filters by status', async () => {
    const owner = await registerUser('ext-owner');
    const other = await registerUser('ext-other');
    const pending = makeApplication(owner.userId, { status: 'pending_review' });
    const submitted = makeApplication(owner.userId, { status: 'submitted', id: 'app_sub_1' });
    const theirs = makeApplication(other.userId);
    db.saveApplication(pending);
    db.saveApplication(submitted);
    db.saveApplication(theirs);

    const auth = { Authorization: `Bearer ${owner.token}` };
    const all = await request(app).get('/api/workday/applications').set(auth);
    expect(all.status).toBe(200);
    expect(all.body.map((a: { id: string }) => a.id).sort()).toEqual([pending.id, submitted.id].sort());
    expect(all.body[0]).toHaveProperty('portalUrl');

    const onlyPending = await request(app)
      .get('/api/workday/applications?status=pending_review,autofilled')
      .set(auth);
    expect(onlyPending.body.map((a: { id: string }) => a.id)).toEqual([pending.id]);
  });

  it('serves a fill payload with contact data and answers, without secrets', async () => {
    const { token, userId } = await registerUser('ext-payload');
    const application = makeApplication(userId);
    db.saveApplication(application);

    const res = await request(app)
      .get(`/api/workday/extension/payload/${application.id}`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.applicationId).toBe(application.id);
    expect(res.body.contact).toMatchObject({
      firstName: 'Jordan',
      lastName: 'Rivera',
      email: 'candidate@test.dev',
    });
    expect(res.body.answers[0].question).toMatch(/authorized/i);
    expect(res.body.neverSubmits).toBe(true);

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('WkDay$SECRET');
    expect(serialized).not.toContain('123456');
  });

  it('does not expose another user’s application', async () => {
    const owner = await registerUser('ext-owner2');
    const other = await registerUser('ext-other2');
    const application = makeApplication(owner.userId);
    db.saveApplication(application);

    const res = await request(app)
      .get(`/api/workday/extension/payload/${application.id}`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(res.status).toBe(404);
  });

  it('records a fill report in the audit log without changing status', async () => {
    const { token, userId } = await registerUser('ext-report');
    const application = makeApplication(userId);
    db.saveApplication(application);

    const res = await request(app)
      .post('/api/workday/extension/report')
      .set('Authorization', `Bearer ${token}`)
      .send({
        applicationId: application.id,
        filled: 12,
        skipped: 2,
        url: 'https://acme.wd1.myworkdayjobs.com/en-US/job/123?utm=secret',
      });

    expect(res.status).toBe(200);
    expect(res.body.recorded).toBe(12);
    expect(db.getApplicationById(userId, application.id)?.status).toBe('pending_review');
  });

  it('answers CORS preflight for chrome-extension origins only', async () => {
    const preflight = await request(app)
      .options('/api/saved-searches')
      .set('Origin', 'chrome-extension://abcdefghijklmnop')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type');

    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('chrome-extension://abcdefghijklmnop');
    expect(preflight.headers['access-control-allow-headers']).toMatch(/Authorization/i);

    const web = await request(app)
      .options('/api/saved-searches')
      .set('Origin', 'https://evil.example');
    expect(web.headers['access-control-allow-origin']).toBeUndefined();
  });
});
