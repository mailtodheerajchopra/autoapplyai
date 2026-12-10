import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { db } from '../server/db.js';
import { notifySavedSearchAlerts } from '../server/discovery.js';

const app = createApp();

async function registerUser(prefix: string): Promise<{ token: string; userId: string }> {
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.dev`;
  const reg = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Saved Searcher', email, password: 'secret-1' });
  expect(reg.status).toBe(201);
  return { token: reg.body.token, userId: reg.body.user.id };
}

describe('saved searches CRUD', () => {
  it('creates, lists and deletes a saved search (bound to a pool fingerprint)', async () => {
    const { token } = await registerUser('ss');
    const auth = { Authorization: `Bearer ${token}` };

    const create = await request(app)
      .post('/api/saved-searches')
      .set(auth)
      .send({
        name: 'React remote',
        keywords: ['React'],
        sources: ['Greenhouse'],
        location: 'Remote',
        remoteOnly: true,
        minMatchScore: 55,
      });
    expect(create.status).toBe(201);
    expect(create.body.id).toMatch(/^ss_/);
    expect(create.body.poolKey).toMatch(/^[a-f0-9]{24}$/);

    const list = await request(app).get('/api/saved-searches').set(auth);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].name).toBe('React remote');

    const del = await request(app).delete(`/api/saved-searches/${create.body.id}`).set(auth);
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);

    const after = await request(app).get('/api/saved-searches').set(auth);
    expect(after.body).toHaveLength(0);
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/api/saved-searches')).status).toBe(401);
  });

  it('cannot delete another user\'s saved search', async () => {
    const a = await registerUser('ss-owner');
    const b = await registerUser('ss-other');
    const create = await request(app)
      .post('/api/saved-searches')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ keywords: ['Go'], sources: [], remoteOnly: false, minMatchScore: 0 });
    const del = await request(app)
      .delete(`/api/saved-searches/${create.body.id}`)
      .set('Authorization', `Bearer ${b.token}`);
    expect(del.status).toBe(404);
  });
});

describe('saved-search alert dedupe', () => {
  it('notifies only for genuinely new postings and never repeats one', async () => {
    const { userId } = await registerUser('ss-alert');
    const poolKey = `pool_${Date.now()}`;
    db.createSavedSearch(userId, {
      name: 'Alert test',
      keywords: [],
      sources: [],
      remoteOnly: false,
      minMatchScore: 0,
      poolKey,
    });

    const fresh = [
      { company: 'Acme', title: 'Engineer' },
      { company: 'Beta', title: 'Developer' },
    ];

    const alertsOf = () => db.getNotifications(userId).filter((n) => n.type === 'saved_search_alert');

    expect(notifySavedSearchAlerts(poolKey, fresh)).toBe(1);
    expect(alertsOf()).toHaveLength(1);
    expect(alertsOf()[0].title).toMatch(/2 new jobs/i);

    // Same postings again → nothing new.
    expect(notifySavedSearchAlerts(poolKey, fresh)).toBe(0);
    expect(alertsOf()).toHaveLength(1);

    // One genuinely new posting alongside an already-seen one → one more alert.
    expect(notifySavedSearchAlerts(poolKey, [
      { company: 'ACME ', title: 'engineer' }, // normalises to the same identity
      { company: 'Gamma', title: 'SRE' },
    ])).toBe(1);
    expect(alertsOf()).toHaveLength(2);
    expect(alertsOf()[0].title).toMatch(/1 new job/i);
  });

  it('does nothing when no saved search watches the pool', () => {
    expect(notifySavedSearchAlerts(`unwatched_${Date.now()}`, [{ company: 'X', title: 'Y' }])).toBe(0);
  });
});
