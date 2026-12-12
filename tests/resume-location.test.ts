import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';

async function register(app: any, email: string) {
  const res = await request(app).post('/api/auth/register').send({ name: 'User', email, password: 'secret-1' });
  expect(res.status).toBe(201);
  return res.body as { token: string; user: { id: string } };
}

describe('resume upload → profile location sync', () => {
  const app = createApp();

  it('adopts the location stated on the CV when the profile has none', async () => {
    const u = await register(app, `loc-cv-${Date.now()}@test.dev`);

    const upload = await request(app)
      .post('/api/resumes/upload')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        fileName: 'cv.txt',
        fileType: 'txt',
        rawText: 'Alex Chen\nLocation: Bengaluru, India\nFull Stack Engineer\nSkills: React, TypeScript',
      });
    expect(upload.status).toBe(201);

    const profile = await request(app).get('/api/profile').set('Authorization', `Bearer ${u.token}`);
    expect(profile.body.location).toBe('Bengaluru, India');
  });

  it('never overwrites a location the candidate already set', async () => {
    const u = await register(app, `loc-explicit-${Date.now()}@test.dev`);

    await request(app)
      .put('/api/profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ location: 'Pune, India' });

    await request(app)
      .post('/api/resumes/upload')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        fileName: 'cv.txt',
        fileType: 'txt',
        rawText: 'Alex Chen\nLocation: Berlin, Germany\nSkills: Go, Kubernetes',
      });

    const profile = await request(app).get('/api/profile').set('Authorization', `Bearer ${u.token}`);
    expect(profile.body.location).toBe('Pune, India');
  });
});
