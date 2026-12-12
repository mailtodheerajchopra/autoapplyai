import { describe, it, expect } from 'vitest';
import {
  parseBoardTargets, resolveDiscoveryTargets, stripHtml, clampDescription, daysSince,
  normalizeGreenhouseRow, normalizeLeverRow, normalizeAshbyRow,
  normalizeSmartRecruitersRow, normalizeWorkableRow, normalizeRecruiteeRow,
  scanBoards, filterBoardJobsByKeywords, scoreBoardJob, selectBoardJobsForProfile, WELL_KNOWN_BOARDS,
} from '../server/boards.js';
import type { BoardTarget, RawBoardJob } from '../server/boards.js';

const NOW = Date.parse('2026-11-07T12:00:00Z');

describe('parseBoardTargets', () => {
  it('parses ats:slug prefixes', () => {
    const t = parseBoardTargets(['greenhouse:stripe', 'lever:palantir']);
    expect(t).toEqual([
      { ats: 'greenhouse', token: 'stripe', label: 'stripe (greenhouse)' },
      { ats: 'lever', token: 'palantir', label: 'palantir (lever)' },
    ]);
  });

  it('parses board URLs including the legacy greenhouse host', () => {
    const t = parseBoardTargets([
      'https://job-boards.greenhouse.io/anthropic/jobs/123',
      'https://jobs.lever.co/palantir',
      'https://jobs.ashbyhq.com/ramp',
      'https://jobs.smartrecruiters.com/BoschGroup/744000162003979',
      'https://apply.workable.com/usercentrics',
      'https://apply.workable.com/api/v1/widget/accounts/usercentrics?details=true',
      'https://bunq.recruitee.com/api/offers/',
    ]);
    expect(t.map((x) => `${x.ats}:${x.token}`)).toEqual([
      'greenhouse:anthropic', 'lever:palantir', 'ashby:ramp',
      'smartrecruiters:boschgroup', 'workable:usercentrics', 'recruitee:bunq',
    ]);
  });

  it('resolves known bare slugs and marks unknown ones for probing', () => {
    const t = parseBoardTargets(['stripe', 'acmecorp']);
    expect(t.find((x) => x.token === 'stripe')?.ats).toBe('greenhouse');
    expect(t.find((x) => x.token === 'acmecorp')?.ats).toBe('probe');
  });

  it('dedupes identical targets from mixed input', () => {
    const t = parseBoardTargets(['stripe', 'https://boards.greenhouse.io/stripe', 'greenhouse:stripe']);
    expect(t).toHaveLength(1);
  });

  it('discovery resolver never turns role keywords into probes', () => {
    const t = resolveDiscoveryTargets({ keywords: ['backend engineer', 'stripe'], companies: [] });
    expect(t).toEqual([{ ...WELL_KNOWN_BOARDS['stripe'] }]);
    const withCompanies = resolveDiscoveryTargets({ keywords: [], companies: ['acme'] });
    expect(withCompanies).toEqual([{ ats: 'probe', token: 'acme', label: 'acme (probe)' }]);
  });
});

describe('text helpers', () => {
  it('unescapes then strips ATS HTML-escaped descriptions', () => {
    expect(stripHtml('&lt;p&gt;Build &amp; ship&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Rust&lt;/li&gt;&lt;/ul&gt;'))
      .toBe('Build & ship\n• Rust');
  });

  it('clamps long descriptions on a word boundary', () => {
    const long = 'word '.repeat(500).trim();
    const clamped = clampDescription(long);
    expect(clamped.length).toBeLessThan(1510);
    expect(clamped.endsWith('…')).toBe(true);
  });

  it('maps ISO and epoch-ms dates to whole days', () => {
    expect(daysSince('2026-11-06T12:00:00Z', NOW)).toBe(1);
    expect(daysSince(NOW - 3 * 86_400_000 - 3_600_000, NOW)).toBe(3);
    expect(daysSince('garbage', NOW)).toBeNull();
    expect(daysSince(undefined, NOW)).toBeNull();
  });
});

describe('normalizeGreenhouseRow', () => {
  const row = {
    id: 5456619008,
    title: 'Software Engineer, Storage',
    absolute_url: 'https://job-boards.greenhouse.io/anthropic/jobs/5456619008',
    location: { name: 'San Francisco, CA | Seattle, WA' },
    company_name: 'Anthropic',
    first_published: '2026-10-28T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    content: '&lt;p&gt;You will architect distributed systems&lt;/p&gt;',
  };

  it('uses company_name, first_published age, and decoded content', () => {
    const j = normalizeGreenhouseRow(row, 'anthropic', NOW)!;
    expect(j.company).toBe('Anthropic');
    expect(j.title).toBe('Software Engineer, Storage');
    expect(j.postedDaysAgo).toBe(10); // 2026-10-28 → 2026-11-07
    expect(j.sourceUrl).toContain('/anthropic/jobs/5456619008');
    expect(j.description).toBe('You will architect distributed systems');
    expect(j.dedupeKey).toBe('greenhouse:anthropic:5456619008');
    expect(j.remoteType).toBe('On-site');
  });

  it('flags Remote from the location text and survives a missing date', () => {
    const j = normalizeGreenhouseRow({ ...row, location: { name: 'Remote, US' }, first_published: '', updated_at: '' }, 'anthropic', NOW)!;
    expect(j.remoteType).toBe('Remote');
    expect(j.postedDaysAgo).toBe(10); // unknown age follows the pool convention
  });

  it('returns null for blank rows', () => {
    expect(normalizeGreenhouseRow(null, 'x', NOW)).toBeNull();
    expect(normalizeGreenhouseRow({ id: 1 }, 'x', NOW)).toBeNull();
  });
});

describe('normalizeLeverRow', () => {
  const row = {
    id: 'abc-123',
    text: 'Senior Backend Engineer',
    createdAt: NOW - 5 * 86_400_000, // epoch MILLISECONDS
    categories: { location: 'London, UK', team: 'Payments', commitment: 'Full-time' },
    workplaceType: 'Remote',
    hostedUrl: 'https://jobs.lever.co/palantir/abc-123',
    descriptionPlain: 'Build things. 5+ years experience.',
  };

  it('maps epoch-ms createdAt, commitment and workplace type', () => {
    const j = normalizeLeverRow(row, 'palantir', NOW)!;
    expect(j.postedDaysAgo).toBe(5);
    expect(j.employmentType).toBe('Full-time');
    expect(j.location).toContain('London, UK');
    expect(j.remoteType).toBe('Remote');
    expect(j.dedupeKey).toBe('lever:palantir:abc-123');
  });

  it('reads contract commitments', () => {
    const j = normalizeLeverRow({ ...row, categories: { ...row.categories, commitment: 'Contractor' } }, 'palantir', NOW)!;
    expect(j.employmentType).toBe('Contract');
  });
});

describe('normalizeAshbyRow', () => {
  const row = {
    id: '34413f8d',
    title: 'Security Engineer, Cloud',
    location: 'New York, NY (HQ)',
    isRemote: true,
    publishedAt: '2026-11-01T17:12:35.753+00:00',
    jobUrl: 'https://jobs.ashbyhq.com/ramp/34413f8d',
    employmentType: 'FullTime',
    descriptionPlain: 'Secure the cloud.',
  };

  it('maps isRemote, publishedAt and FullTime', () => {
    const j = normalizeAshbyRow(row, 'ramp', NOW)!;
    expect(j.remoteType).toBe('Remote');
    expect(j.postedDaysAgo).toBe(5); // Nov 1 17:12Z → Nov 7 12:00Z = 5d 18h
    expect(j.employmentType).toBe('Full-time');
    expect(j.description).toBe('Secure the cloud.');
    expect(j.dedupeKey).toBe('ashby:ramp:34413f8d');
  });
});

describe('normalizeSmartRecruitersRow', () => {
  const row = {
    id: '744000162003979',
    name: 'Product Development Project Manager',
    company: { identifier: 'BoschGroup', name: 'Bosch Group' },
    releasedDate: '2026-11-02T06:57:41.369Z',
    location: { city: 'Hangzhou', region: 'Zhejiang', country: 'cn', remote: false, fullLocation: 'Hangzhou, Zhejiang, China' },
    typeOfEmployment: { id: 'permanent', label: 'Full-time' },
  };

  it('uses company.name, fullLocation, releasedDate and the public job page URL', () => {
    const j = normalizeSmartRecruitersRow(row, 'boschgroup', NOW)!;
    expect(j.company).toBe('Bosch Group');
    expect(j.location).toBe('Hangzhou, Zhejiang, China');
    expect(j.postedDaysAgo).toBe(5);
    expect(j.employmentType).toBe('Full-time');
    expect(j.sourceUrl).toBe('https://jobs.smartrecruiters.com/boschgroup/744000162003979');
    expect(j.dedupeKey).toBe('smartrecruiters:boschgroup:744000162003979');
    expect(j.remoteType).toBe('On-site');
  });

  it('flags remote postings and falls back to the token for company', () => {
    const j = normalizeSmartRecruitersRow({ ...row, company: undefined, location: { ...row.location, remote: true, fullLocation: undefined } }, 'boschgroup', NOW)!;
    expect(j.company).toBe('boschgroup');
    expect(j.location).toBe('Hangzhou'); // city fallback
    expect(j.remoteType).toBe('Remote');
  });

  it('returns null for blank rows', () => {
    expect(normalizeSmartRecruitersRow(null, 'x', NOW)).toBeNull();
    expect(normalizeSmartRecruitersRow({ id: 1 }, 'x', NOW)).toBeNull();
  });
});

describe('normalizeWorkableRow', () => {
  const row = {
    shortcode: '8B9973C80B',
    title: 'Account Executive (m/f/d)',
    employment_type: 'Full-time',
    telecommuting: false,
    url: 'https://apply.workable.com/j/8B9973C80B',
    published_on: '2026-11-02',
    locations: [{ country: 'Czechia', countryCode: 'CZ', city: 'Prague', region: 'Prague' }],
    description: '<p>Hybrid — 2-3 days in office. <strong>Privacy</strong> is the product.</p>',
  };

  it('joins locations, reads employment_type and the top-level account name', () => {
    const j = normalizeWorkableRow(row, 'usercentrics', NOW, 'Usercentrics')!;
    expect(j.company).toBe('Usercentrics');
    expect(j.location).toBe('Prague, Prague, Czechia');
    expect(j.remoteType).toBe('On-site');
    expect(j.employmentType).toBe('Full-time');
    expect(j.postedDaysAgo).toBe(5);
    expect(j.sourceUrl).toBe('https://apply.workable.com/j/8B9973C80B');
    expect(j.description).toContain('Privacy');
    expect(j.dedupeKey).toBe('workable:usercentrics:8B9973C80B');
  });

  it('maps telecommuting to Remote and survives missing account name', () => {
    const j = normalizeWorkableRow({ ...row, telecommuting: true, locations: [] }, 'someco', NOW)!;
    expect(j.company).toBe('someco');
    expect(j.remoteType).toBe('Remote');
  });

  it('returns null for blank rows', () => {
    expect(normalizeWorkableRow(null, 'x', NOW)).toBeNull();
    expect(normalizeWorkableRow({ title: 'x' }, 'x', NOW)).toBeNull(); // no shortcode
  });
});

describe('normalizeRecruiteeRow', () => {
  const row = {
    id: 123,
    title: 'Senior Compliance Officer',
    company_name: 'bunq',
    location: 'London, England, United Kingdom',
    published_at: '2026-11-02 16:33:49 UTC',
    careers_url: 'https://careers.bunq.com/o/senior-compliance-officer',
    description: '<p>Be the person who takes bunq to the UK.</p>',
    remote: false,
    hybrid: false,
    employment_type_code: 'permanent',
  };

  it('uses company_name, published_at (UTC suffix) and careers_url', () => {
    const j = normalizeRecruiteeRow(row, 'bunq', NOW)!;
    expect(j.company).toBe('bunq');
    expect(j.location).toBe('London, England, United Kingdom');
    expect(j.postedDaysAgo).toBe(4); // Nov 2 16:33Z → Nov 7 12:00Z
    expect(j.employmentType).toBe('Full-time'); // 'permanent' maps to Full-time
    expect(j.sourceUrl).toBe('https://careers.bunq.com/o/senior-compliance-officer');
    expect(j.description).toBe('Be the person who takes bunq to the UK.');
    expect(j.dedupeKey).toBe('recruitee:bunq:123');
  });

  it('maps the remote/hybrid flags', () => {
    expect(normalizeRecruiteeRow({ ...row, remote: true }, 'bunq', NOW)!.remoteType).toBe('Remote');
    expect(normalizeRecruiteeRow({ ...row, remote: false, hybrid: true }, 'bunq', NOW)!.remoteType).toBe('Hybrid');
  });

  it('returns null for blank rows', () => {
    expect(normalizeRecruiteeRow(null, 'x', NOW)).toBeNull();
    expect(normalizeRecruiteeRow({ id: 1 }, 'x', NOW)).toBeNull();
  });
});

// Minimal Response shim for the injected fetch — no network in tests.
const jsonResponse = (status: number, body: any) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const ghTarget = (token: string): BoardTarget => ({ ats: 'greenhouse', token, label: `${token} (greenhouse)` });
const probeTarget = (token: string): BoardTarget => ({ ats: 'probe', token, label: `${token} (probe)` });

describe('scanBoards', () => {
  const ghBody = { meta: { total: 2 }, jobs: [
    { id: 1, title: 'Backend Engineer', absolute_url: 'u1', location: { name: 'Dublin, Ireland' }, company_name: 'Stripe', first_published: '2026-11-05T00:00:00Z', content: 'Go' },
    { id: 2, title: 'Infra Engineer', absolute_url: 'u2', location: { name: 'Remote, US' }, company_name: 'Stripe', first_published: '2026-11-06T00:00:00Z', content: 'Terraform' },
  ]};
  const leverBody = [{ id: 'l1', text: 'Backend Engineer', createdAt: NOW - 86_400_000, categories: { location: 'Dublin, Ireland' }, hostedUrl: 'u3', descriptionPlain: 'Go' }];

  it('collects rows, dedupes identical company+title across boards', async () => {
    // "stripe" (greenhouse) and a probe "palantir" whose greenhouse 404s but lever hits
    const impl = async (url: string) => {
      if (url.includes('boards-api.greenhouse.io/v1/boards/stripe')) return jsonResponse(200, ghBody);
      if (url.includes('boards-api.greenhouse.io/v1/boards/palantir')) return jsonResponse(404, {});
      if (url.includes('api.lever.co/v0/postings/palantir')) return jsonResponse(200, leverBody);
      throw new Error('unexpected ' + url);
    };
    const scan = await scanBoards([ghTarget('stripe'), probeTarget('palantir')], { fetchImpl: impl, nowMs: NOW });

    expect(scan.reports).toEqual([
      { target: 'stripe (greenhouse)', ats: 'greenhouse', status: 'ok', count: 2 },
      { target: 'palantir (probe)', ats: 'lever', status: 'ok', count: 1 },
    ]);
    // "Backend Engineer @ Stripe" (greenhouse) vs "Backend Engineer @ palantir"
    // — different companies, both kept; lever row aged 1 day.
    expect(scan.jobs).toHaveLength(3);
    const leverJob = scan.jobs.find((j) => j.ats === 'lever')!;
    expect(leverJob.company).toBe('palantir'); // falls back to the token (lever omits company_name)
    expect(leverJob.postedDaysAgo).toBe(1);
  });

  it('treats 404 as not_found (skip) and 5xx/timeout as error (skip) — never throws', async () => {
    const impl = async (url: string) => {
      if (url.includes('greenhouse')) return jsonResponse(404, {});
      if (url.includes('lever')) return jsonResponse(503, {});
      throw new Error('the network is gone');
    };
    const scan = await scanBoards([ghTarget('ghost'), { ats: 'lever', token: 'down', label: 'down (lever)' }, probeTarget('void')], { fetchImpl: impl, nowMs: NOW });
    expect(scan.jobs).toHaveLength(0);
    expect(scan.reports.every((r) => r.status === 'not_found' || r.status === 'error')).toBe(true);
  });

  it('caps rows per company, newest first survives via input order cap', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: i, title: `Role ${i}`, absolute_url: `u${i}`, location: { name: 'Remote' },
      company_name: 'Stripe', first_published: new Date(NOW - i * 86_400_000).toISOString(), content: '',
    }));
    const impl = async () => jsonResponse(200, { meta: { total: 40 }, jobs: many });
    const scan = await scanBoards([ghTarget('stripe')], { fetchImpl: impl, nowMs: NOW, maxPerCompany: 25 });
    expect(scan.jobs).toHaveLength(25);
  });

  it('scans workable + smartrecruiters targets, enriching SR descriptions', async () => {
    const impl = async (url: string) => {
      if (url.includes('api/v1/widget/accounts/usercentrics')) return jsonResponse(200, { name: 'Usercentrics', jobs: [
        { shortcode: 'A1', title: 'Privacy Engineer', employment_type: 'Full-time', telecommuting: false,
          url: 'u1', published_on: '2026-11-05', locations: [{ city: 'Berlin', country: 'Germany' }], description: '<p>GDPR</p>' },
      ]});
      if (url.includes('/postings?limit=25')) return jsonResponse(200, { totalFound: 1, content: [
        { id: 'sr1', name: 'PM', company: { name: 'Bosch Group' }, releasedDate: '2026-11-05T00:00:00Z', location: { city: 'X' } },
      ]});
      if (url.includes('/postings/sr1')) return jsonResponse(200, { jobAd: { sections: { about: { title: 'About', text: '<p>Systems</p>' } } } });
      throw new Error('unexpected ' + url);
    };
    const scan = await scanBoards([
      { ats: 'workable', token: 'usercentrics', label: 'Usercentrics (workable)' },
      { ats: 'smartrecruiters', token: 'boschgroup', label: 'Bosch (smartrecruiters)' },
    ], { fetchImpl: impl, nowMs: NOW });
    expect(scan.reports).toEqual([
      { target: 'Usercentrics (workable)', ats: 'workable', status: 'ok', count: 1 },
      { target: 'Bosch (smartrecruiters)', ats: 'smartrecruiters', status: 'ok', count: 1 },
    ]);
    const wr = scan.jobs.find((j) => j.ats === 'workable')!;
    expect(wr.company).toBe('Usercentrics'); // top-level account name, not the token
    const sr = scan.jobs.find((j) => j.ats === 'smartrecruiters')!;
    expect(sr.description).toContain('Systems'); // came from the detail endpoint
    expect(sr.sourceUrl).toContain('jobs.smartrecruiters.com');
  });

  it('probe walks all six ATS (in order) before reporting no board', async () => {
    const urls: string[] = [];
    const impl = async (url: string) => { urls.push(url); return jsonResponse(404, {}); };
    const scan = await scanBoards([probeTarget('acme')], { fetchImpl: impl, nowMs: NOW });
    expect(scan.jobs).toHaveLength(0);
    expect(scan.reports).toEqual([
      { target: 'acme (probe)', ats: null, status: 'not_found', count: 0, note: 'no public board found' },
    ]);
    expect(urls).toEqual([
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
      'https://api.lever.co/v0/postings/acme?mode=json',
      'https://api.ashbyhq.com/posting-api/job-board/acme',
      'https://api.smartrecruiters.com/v1/companies/acme/postings?limit=25',
      'https://apply.workable.com/api/v1/widget/accounts/acme?details=true',
      'https://acme.recruitee.com/api/offers/',
    ]);
  });
});

describe('keyword filter + scoring', () => {
  const jobs = [
    { ...normalizeAshbyRow({ id: '1', title: 'Security Engineer', location: 'NYC', isRemote: true, publishedAt: '2026-11-01T00:00:00Z', jobUrl: 'u', employmentType: 'FullTime', descriptionPlain: 'k8s cloud' }, 'ramp', NOW)! },
    { ...normalizeGreenhouseRow({ id: 2, title: 'Store Operations', absolute_url: 'u2', location: { name: 'SF' }, company_name: 'Stripe', first_published: '2026-11-02T00:00:00Z' }, 'stripe', NOW)! },
  ];

  it('matches multi-word keywords loosely across title/company', () => {
    const kept = filterBoardJobsByKeywords(jobs, ['security engineer']);
    expect(kept).toHaveLength(1);
    expect(filterBoardJobsByKeywords(jobs, []).length).toBe(2);
  });

  it('scores by skill overlap with title+description, capped', () => {
    const s = scoreBoardJob(jobs[0], { primarySkills: ['K8S', 'Cloud', 'COBOL'], skills: [{ items: ['Go'] }] });
    expect(s.matchingSkills.map((x) => x.toLowerCase())).toEqual(['k8s', 'cloud']);
    expect(s.matchScore).toBe(57); // 35 + 2 skill hits × 11
    expect(s.fitRationale).toContain('ashby'); // jobs[0] came from the Ashby normalizer
  });
});

describe('selectBoardJobsForProfile — relevance gate', () => {
  const mk = (over: Partial<RawBoardJob> & { title: string }): RawBoardJob => ({
    company: 'Acme',
    location: 'Remote',
    remoteType: 'Remote',
    employmentType: 'Full-time',
    sourceUrl: 'https://example.com/job',
    description: '',
    postedDate: '2026-11-01T00:00:00Z',
    postedDaysAgo: 3,
    ats: 'greenhouse',
    dedupeKey: `greenhouse:acme:${over.title}`,
    ...over,
  });

  const profile = {
    primarySkills: ['React', 'TypeScript', 'Node.js'],
    skills: [{ items: ['PostgreSQL', 'AWS'] }],
    targetRoles: ['Frontend Engineer', 'Full Stack Engineer'],
  };

  it('keeps role-matched titles and drops unrelated board noise', () => {
    const rows = selectBoardJobsForProfile([
      mk({ title: 'Senior Frontend Engineer', description: 'react typescript' }),
      mk({ title: 'Account Executive (future opportunities)', description: 'sales quota' }),
      mk({ title: 'Senior Accountant', description: 'ledger reconciliation' }),
      mk({ title: 'Full Stack Engineer', description: 'node postgresql' }),
    ], profile);

    expect(rows.map((r) => r.job.title)).toEqual([
      'Senior Frontend Engineer',
      'Full Stack Engineer',
    ]);
  });

  it('keeps postings with no title hit when at least two candidate skills appear', () => {
    const rows = selectBoardJobsForProfile([
      mk({ title: 'Platform Developer', description: 'We use React and TypeScript daily.' }),
      mk({ title: 'Warehouse Associate', description: 'Forklift experience preferred.' }),
    ], profile);

    expect(rows.map((r) => r.job.title)).toEqual(['Platform Developer']);
  });

  it('ranks by fit and caps the batch', () => {
    const jobs = Array.from({ length: 8 }, (_, i) =>
      mk({ title: `Frontend Engineer ${i}`, description: i < 3 ? 'react typescript node' : 'react' }),
    );
    const rows = selectBoardJobsForProfile(jobs, profile, undefined, 5);

    expect(rows).toHaveLength(5);
    // Two skill hits in the first three should outrank single-hit rows.
    expect(rows[0].matchScore).toBeGreaterThanOrEqual(rows[rows.length - 1].matchScore);
  });

  it('honours explicit search keywords over profile roles', () => {
    const rows = selectBoardJobsForProfile([
      mk({ title: 'Data Engineer', description: 'spark' }),
      mk({ title: 'Frontend Engineer', description: 'react' }),
    ], profile, ['data engineer']);

    expect(rows.map((r) => r.job.title)).toEqual(['Data Engineer']);
  });

  it('falls back to the ranked full scan rather than an empty market', () => {
    const rows = selectBoardJobsForProfile([
      mk({ title: 'Account Executive', description: 'quota' }),
      mk({ title: 'Accountant', description: 'ledger' }),
    ], { primarySkills: [], skills: [], targetRoles: ['Quantum Chef'] });

    expect(rows).toHaveLength(2);
  });
});
