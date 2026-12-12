/**
 * Asynchronous discovery agent engine.
 *
 * Production goal ("agents fast enough"):
 *   POST /agent/discover returns 202 + jobId in <300ms. The Gemini reasoning
 *   call — the slow part — runs in the background; the client polls
 *   GET /agent/discover/:jobId for progress until a terminal status.
 *
 * Serverless reality this engine is built for:
 *   - Background work is attached to the invocation with `waitUntil`
 *     (@vercel/functions). If the instance dies before the job finishes
 *     (cold start eviction), a stale-queued job is detected and resumed
 *     inline by the next status poll — idempotent via the job record.
 *   - Free-tier Gemini quota is shielded three ways: per-user cooldown,
 *     a short-lived result cache (repeat clicks cost nothing), and the
 *     boards-first pipeline (real ATS scans cost zero quota).
 */
import { waitUntil } from '@vercel/functions';
import crypto from 'crypto';
import { db } from './db.js';
import { discoverJobsWithAgent } from './gemini.js';
import { DEFAULT_BOARD_TARGETS, parseBoardTargets, resolveDiscoveryTargets, scanBoards, selectBoardJobsForProfile } from './boards.js';
import { CandidateProfile, DiscoveryJob, DiscoveryJobResult, DiscoveryOptions, JobPosting } from './types.js';

// ─── Tunables (free-tier aware) ──────────────────────────────────────────────
const USER_COOLDOWN_MS = 45_000; // minimum spacing between agent runs per user
const RESULT_TTL_MS = 10 * 60_000; // identical-scan cache duration
/**
 * Bump when the discovery pipeline changes what it produces (e.g. boards-first
 * instead of AI-first). Baked into cacheKey + poolKeyOf fingerprints so every
 * cached/pooled scan from the previous pipeline generation is instantly stale.
 */
const DISCOVERY_REV = 2;
const STALE_JOB_MS = 45_000; // queued/running job untouched for this long = resume candidate

// ─── Instance-local coordination ────────────────────────────────────────────
const inflight = new Map<string, Promise<void>>(); // jobId → running promise

interface CachedResult {
  result: DiscoveryJobResult;
  jobIds: string[];
  expiresAt: number;
}
const resultCache = new Map<string, CachedResult>();

/**
 * Attempts to keep background work alive past the HTTP response on serverless.
 * Locally (long-lived process) this resolves to a fire-and-forget call.
 */
function scheduleRun(run: () => Promise<void>): void {
  try {
    waitUntil(run());
  } catch {
    void run();
  }
}

export const STALE_CUTOFF_DAYS = 45;

/**
 * Enforce 1 — STRICT 45-DAY FRESHNESS RULE: no tracked posting older than
 * 45 days. Missing/unknown age defaults to 10 (be generous to fresh data).
 */
export function filterStaleJobs<T extends { postedDaysAgo?: number }>(jobs: T[]): T[] {
  return jobs.filter((j) => {
    const days = typeof j.postedDaysAgo === 'number' ? j.postedDaysAgo : 10;
    return days <= STALE_CUTOFF_DAYS;
  });
}

/** Employers excluded by policy: current employer plus user config, deduped. */
export function excludedEmployers(profile: { currentEmployer?: string | undefined; excludedEmployers?: string[] }): string[] {
  return Array.from(new Set([profile.currentEmployer, ...(profile.excludedEmployers || [])].filter(Boolean) as string[]));
}

/**
 * Enforce 2 — STRICT CURRENT/LAST EMPLOYER EXCLUSION RULE: never surface a
 * posting from the candidate's current/last employer or explicit exclusions.
 * Company match is case-insensitive substring (catches "… Cloud Tech Ltd").
 */
export function filterConflictJobs<T extends { company: string }>(jobs: T[], excludedEmployerNames: string[]): T[] {
  return jobs.filter((j) => {
    const isConflict = excludedEmployerNames.some((ex) => ex && j.company.toLowerCase().includes(ex.toLowerCase()));
    return !isConflict;
  });
}

/**
 * Enforce 3 — STRICT PREFERRED-LOCATION RULE: a posting is only visible if it
 * is in the candidate's own country, matched a configured target location, or
 * is explicitly marked Remote ("person in India may not apply for a US job
 * unless it is mentioned as remote").
 * Country detection: explicit country words, plus "City, ST" US state suffixes.
 */
const COUNTRY_HINTS: Array<[RegExp, string]> = [
  [/india/i, 'IN'],
  [/\b(?:usa|u\.s\.a|united states of america|united states|u\.s\b)/i, 'US'],
  [/(?:united kingdom|\bengland\b|\bscotland\b)/i, 'GB'],
  [/\bcanada\b/i, 'CA'],
  [/\bgermany\b/i, 'DE'], [/\bfrance\b/i, 'FR'], [/\bnetherlands\b/i, 'NL'],
  [/\bireland\b/i, 'IE'], [/\bsingapore\b/i, 'SG'], [/\baustralia\b/i, 'AU'],
  [/\bjapan\b/i, 'JP'], [/\bchina\b/i, 'CN'], [/\bbrazil\b/i, 'BR'],
  [/\bmexico\b/i, 'MX'], [/\bpoland\b/i, 'PL'], [/\bswitzerland\b/i, 'CH'],
  [/\bphilippines\b/i, 'PH'], [/\bvietnam\b/i, 'VN'], [/\bnigeria\b/i, 'NG'],
  // Gulf / Middle East (Dubai & the UAE corridor are top candidate markets —
  // a "Dubai, UAE" posting must resolve to a country for the location guard).
  [/(?:\bu\.a\.e\b|\buae\b|united arab emirates|\bdubai\b|\babu dhabi\b|\bsharjah\b)/i, 'AE'],
  [/(?:\bsaudi arabia\b|\bksa\b|\briyadh\b|\bjeddah\b)/i, 'SA'],
  [/(?:\bqatar\b|\bdoha\b)/i, 'QA'], [/\bkuwait\b/i, 'KW'],
  [/(?:\bbahrain\b|\bmanama\b)/i, 'BH'], [/(?:\boman\b|\bmuscat\b)/i, 'OM'],
  [/(?:\bisrael\b|\btel aviv\b)/i, 'IL'], [/(?:\bturkey\b|\bistanbul\b)/i, 'TR'],
  [/(?:\begypt\b|\bcairo\b)/i, 'EG'], [/(?:\bpakistan\b|\bkarachi\b|\blahore\b)/i, 'PK'],
  [/(?:\bindonesia\b|\bjakarta\b)/i, 'ID'], [/(?:\bmalaysia\b|\bkuala lumpur\b)/i, 'MY'],
  [/(?:\bthailand\b|\bbangkok\b)/i, 'TH'], [/(?:\bnew zealand\b|\bauckland\b)/i, 'NZ'],
  [/(?:\bspain\b|\bmadrid\b|\bbarcelona\b)/i, 'ES'], [/(?:\bitaly\b|\bmilan\b|\brome\b)/i, 'IT'],
  [/(?:\bportugal\b|\blisbon\b)/i, 'PT'], [/(?:\bsweden\b|\bstockholm\b)/i, 'SE'],
  [/(?:\bnorway\b|\boslo\b)/i, 'NO'], [/(?:\bdenmark\b|\bcopenhagen\b)/i, 'DK'],
];

export function countryOf(location: string): string | null {
  if (!location) return null;
  for (const [re, code] of COUNTRY_HINTS) if (re.test(location)) return code;
  // "San Francisco, CA", "New York, NY" — US state suffix pattern → US
  if (/(?:,|\s|\()\s*[A-Z]{2}(?:$|,|\s|\)|\/)/.test(location)) return 'US';
  return null;
}

export function filterLocationJobs<T extends { location?: string; remoteType?: string }>(
  jobs: T[],
  profileLocation: string,
  targetLocations: string[] = [],
): { kept: T[]; dropped: number } {
  const profileCountry = countryOf(profileLocation);
  const targets = targetLocations.filter(Boolean).map((t) => t.toLowerCase());
  // Work-type tokens ("remote", "hybrid", …) are not places — matching them
  // against location strings corrupts both branches: "San Francisco, CA /
  // Remote" would rescue cross-country jobs, and "Pune / Hybrid" (no country
  // word, no "remote" substring) would be wrongly dropped for a
  // Remote-targeting candidate. Only country-named targets participate.
  const countryTargets = targets.filter((t) => !/^(remote|anywhere|any|hybrid|on-?site)$/.test(t));
  let dropped = 0;
  const kept = jobs.filter((j) => {
    const isRemote = (j.remoteType || '').toLowerCase() === 'remote';
    const loc = (j.location || '').toLowerCase();
    // A remote posting that still NAMES a country ("Remote, US", "Remote - US")
    // is effectively that country's on-site payroll — a different-country
    // candidate cannot take it, so it is dropped like an on-site posting.
    const remoteCountry = isRemote ? countryOf(j.location || '') : '';
    let compatible: boolean;
    if (isRemote && remoteCountry && profileCountry && remoteCountry !== profileCountry) {
      // …unless the user explicitly targeted that country.
      compatible = countryTargets.some((t) => loc.includes(t));
    } else if (isRemote) {
      compatible = true;
    } else if (countryTargets.length) {
      compatible = countryTargets.some((t) => loc.includes(t));
      if (!compatible && profileCountry && countryOf(j.location || '') === profileCountry) compatible = true;
    } else if (profileCountry) {
      const jobCountry = countryOf(j.location || '');
      compatible = !jobCountry || jobCountry === profileCountry;
    } else {
      compatible = true; // no location signal — never over-filter
    }
    if (!compatible) dropped++;
    return compatible;
  });
  return { kept, dropped };
}

/**
 * Enforce 4 — EXPERIENCE-MATCH RULE: a posting that explicitly demands an
 * experience level the candidate is meaningfully short of is hidden, as are
 * internships for established professionals. Signals: "N+ years" in the
 * description, and seniority words in the title. Advisory on mismatch ≤ 2y
 * (bigger gaps hide the posting; a smaller gap is still showable).
 */
const SENIORITY_TITLES: Array<[RegExp, number]> = [
  [/\b(?:intern|internship|trainee)\b/i, 0],
  [/\b(?:director|vice president|vp of|head of)\b/i, 10],
  [/\bprincipal\b/i, 8],
  [/\bstaff\b/i, 6],
];

export function filterExperienceJobs<T extends { title?: string; description?: string }>(
  jobs: T[],
  yearsOfExperience: number,
): { kept: T[]; dropped: number } {
  let dropped = 0;
  const kept = jobs.filter((j) => {
    const title = (j.title || '').toLowerCase();
    const desc = j.description || '';

    // Explicit "N+ years" demand in the posting text
    const demanded = desc.match(/([0-9]{1,2})(?:\s*\+)?\s*(?:\-|to\s)?\s*[0-9]{0,2}\s*years?\b/i);
    if (demanded) {
      const needed = parseInt(demanded[1], 10);
      // optimal experience > candidate's +2 → hidden; exact is fine
      if (needed > yearsOfExperience + 2) { dropped++; return false; }
    }

    // Seniority-word heuristics. Two kinds of rules:
    //  - minimum-years titles (Staff/Principal/Director): hidden when the
    //    candidate hasn't reached that level yet
    //  - intern/trainee titles: hidden for established professionals (3y+)
    for (const [re, seniorYears] of SENIORITY_TITLES) {
      if (!re.test(title)) continue;
      if (seniorYears === 0) {
        if (yearsOfExperience >= 3) { dropped++; return false; }
      } else if (yearsOfExperience < seniorYears) { dropped++; return false; }
    }
    return true;
  });
  return { kept, dropped };
}

function cacheKey(userId: string, profile: CandidateProfile, options: DiscoveryOptions): string {  const fingerprint = JSON.stringify({
    u: userId,
    o: { k: options.keywords, s: options.sources, l: options.location, r: options.remoteOnly, m: options.minMatchScore, c: options.companies },
    p: { skills: profile.primarySkills, cats: profile.skills?.map(c => c.items).flat().sort(), yrs: profile.yearsOfExperience, loc: profile.location },
    rev: profile.updatedAt,
    pipeline: DISCOVERY_REV,
  });
  return crypto.createHash('sha1').update(fingerprint).digest('hex').slice(0, 24);
}

async function markStage(userId: string, jobId: string, status: DiscoveryJob['status'], progress: number, stage: string): Promise<void> {
  db.updateDiscoveryJob(userId, jobId, { status, progress, stage });
}

/** The discovery core: shared by fresh runs, cache misses, and stale-job resumes. */
async function executeDiscovery(userId: string, jobId: string, profile: CandidateProfile, options: DiscoveryOptions): Promise<{ result: DiscoveryJobResult; jobIds: string[] }> {
  await markStage(userId, jobId, 'running', 10, 'Scanning portals…');

  // Tier 0 — REAL JOB BOARDS (issue #10): fetch live postings from public ATS
  // boards. Targets come from explicit options.companies, keywords that name a
  // known board, or — when the run names nothing — DEFAULT_BOARD_TARGETS, so a
  // default scan is ALWAYS real data, never AI-synthesized. Zero AI quota.
  // The strict filter chain below applies to board jobs EXACTLY as to AI jobs.
  // If the boards yield nothing (404s, timeouts, or keyword-miss), we fall
  // through to the agent chain unchanged.
  let rawDiscovered: Array<Omit<JobPosting, 'id' | 'userId' | 'discoveredAt'>> = [];
  let provider = 'mock';
  let rawScanned = 0;
  let boardTargets = resolveDiscoveryTargets({ companies: options.companies, keywords: options.keywords });
  if (!boardTargets.length && !options.companies?.length) {
    // No explicit companies and no board-name keyword: scan the curated
    // default boards so the run is grounded in live postings.
    boardTargets = parseBoardTargets(DEFAULT_BOARD_TARGETS);
  }
  if (boardTargets.length) {
    await markStage(userId, jobId, 'running', 20, `Checking ${boardTargets.length} live job board(s)…`);
    const scan = await scanBoards(boardTargets);
    const okBoards = scan.reports.filter((b) => b.status === 'ok');
    rawScanned = scan.jobs.length;
    console.log(`[discovery] boards: ${scan.reports.map((b) => `${b.target}=${b.status}/${b.count}`).join(', ') || 'none'}`);
    // Relevance gate: keep postings that match the candidate's role family or
    // at least two of their skills, then rank by fit and cap the batch. Without
    // this, one incidental skill mention made sales/accounting roles from a 5k
    // posting board look like "matches".
    const rows = selectBoardJobsForProfile(scan.jobs, profile, options.keywords);
    if (rows.length) {
      rawDiscovered = rows.map(({ job: r, ...fit }) => {
        return {
          company: r.company,
          title: r.title,
          location: r.location,
          remoteType: r.remoteType,
          employmentType: r.employmentType,
          salaryRange: '',
          source: 'Company Direct' as const,
          sourceUrl: r.sourceUrl,
          portalType: r.ats === 'ashby' ? 'direct' as const : r.ats,
          description: r.description,
          requiredSkills: fit.matchingSkills,
          matchScore: fit.matchScore,
          matchingSkills: fit.matchingSkills,
          missingSkills: [],
          fitRationale: fit.fitRationale,
          status: 'discovered' as const,
          postedDate: r.postedDate,
          postedDaysAgo: r.postedDaysAgo,
          isStale: false,
          isConflictOfInterest: false,
        };
      });
      provider = `boards:${okBoards.map((b) => b.ats).filter((v, i, a) => a.indexOf(v) === i).join('+') || 'none'}`;
    }
  }

  if (!rawDiscovered.length) {
    const agent = await discoverJobsWithAgent(profile, options);
    rawDiscovered = agent.jobs;
    provider = agent.provider;
  }
  await markStage(userId, jobId, 'running', 55, `Parsed ${rawDiscovered.length} raw openings (source: ${provider})`);

  // Share the scan: store the raw template in the shared pool so any user with
  // this market fingerprint reuses it (per-user filters apply at serve time).
  try {
    savePoolEntryFromScan(profile, options, rawDiscovered);
  } catch (poolErr) {
    console.warn('[discovery] pool write skipped:', poolErr);
  }

  // Honour the "Remote only" toggle. The flag was stored on saved searches but
  // never actually applied to a run, so a remote-only request still returned
  // on-site postings.
  let droppedRemoteCount = 0;
  if (options.remoteOnly) {
    const beforeRemote = rawDiscovered.length;
    rawDiscovered = rawDiscovered.filter((j) => (j.remoteType || '').toLowerCase() === 'remote');
    droppedRemoteCount = beforeRemote - rawDiscovered.length;
  }

  // Enforce 1: STRICT 45-DAY FRESHNESS RULE (see filterStaleJobs)
  // Enforce 2: STRICT CURRENT/LAST EMPLOYER EXCLUSION RULE (see filterConflictJobs)
  const freshJobs = filterStaleJobs(rawDiscovered);
  const droppedStaleCount = rawDiscovered.length - freshJobs.length;
  await markStage(userId, jobId, 'running', 65, `Freshness filter: ${droppedStaleCount} stale dropped`);

  const allExcluded = excludedEmployers(profile);
  const eligibleJobs = filterConflictJobs(freshJobs, allExcluded);
  const droppedConflictCount = freshJobs.length - eligibleJobs.length;
  await markStage(userId, jobId, 'running', 75, `Conflict shield: ${droppedConflictCount} blocked`);

  // Enforce 3: preferred-location guard (own country / targets / Remote).
  // An explicit kickoff market WINS over the profile location — typing
  // "Dubai" into the search is an intent to see Dubai openings, not more
  // of the profile's home market. When the kickoff has no location, the
  // parsed profile location governs ("an explicit 'India' run must guard
  // like an India profile" — same rule, symmetric).
  //
  // A bare "Remote"/"Anywhere" is not a country: treating it as one made the
  // guard a no-op while the UI showed it as the active market. Unspecified
  // markets now skip the country rule entirely instead of pretending.
  const market = (options.location || profile.location || '').trim();
  const marketUnspecified = !market || /^(remote|anywhere|any)$/i.test(market);
  const { kept: locatedJobs, dropped: droppedLocationCount } = marketUnspecified
    ? { kept: eligibleJobs, dropped: 0 }
    : filterLocationJobs(eligibleJobs, market, profile.targetLocations || []);
  if (droppedLocationCount > 0) {
    await markStage(userId, jobId, 'running', 80, `Location policy: ${droppedLocationCount} beyond ${market}`);
  }

  // Enforce 4: experience demand guard.
  const { kept: experienceJobs, dropped: droppedExperienceCount } = filterExperienceJobs(
    locatedJobs, profile.yearsOfExperience || 0,
  );

  const newJobs: JobPosting[] = experienceJobs.map((j) => ({
    ...j,
    id: 'job_' + crypto.randomUUID().slice(0, 8),
    userId,
    discoveredAt: new Date().toISOString(),
    isStale: false,
    isConflictOfInterest: false,
    // Gemini's responseSchema isn't strictly enforced — the model may omit
    // array fields, which would crash the UI's job cards. Normalize here.
    requiredSkills: Array.isArray(j.requiredSkills) ? j.requiredSkills : [],
    matchingSkills: Array.isArray(j.matchingSkills) ? j.matchingSkills : [],
    missingSkills: Array.isArray(j.missingSkills) ? j.missingSkills : [],
    description: j.description || '',
    fitRationale: j.fitRationale || '',
  }));

  db.addJobs(newJobs);
  await markStage(userId, jobId, 'running', 85, `Stored ${newJobs.length} openings`);

  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'discovery',
    action: 'AGENT_DISCOVERY_COMPLETED',
    details: `Agent scanned portals. Stored ${newJobs.length} active matching jobs. Filtered out ${droppedStaleCount} stale jobs (>45 days), intercepted ${droppedConflictCount} current employer openings, ${droppedLocationCount} postings outside ${marketUnspecified ? 'the (unset) region' : market}${droppedRemoteCount ? `, and ${droppedRemoteCount} non-remote postings` : ''}.`,
    severity: 'success',
    metadata: {
      keywords: options.keywords || profile.targetRoles,
      rawScanned,
      staleFiltered: droppedStaleCount,
      conflictsBlocked: droppedConflictCount,
      locationFiltered: droppedLocationCount,
      remoteFiltered: droppedRemoteCount,
    },
  });

  db.addAgentLog({
    id: 'log_' + crypto.randomUUID().slice(0, 8),
    userId,
    triggeredAt: new Date().toISOString(),
    status: 'completed',
    keywords: options.keywords || profile.targetRoles,
    sources: options.sources || ['LinkedIn', 'Workday Portal', 'Naukri', 'Indeed'],
    jobsFound: newJobs.length,
    jobsFilteredOldCount: droppedStaleCount,
    jobsFilteredConflictCount: droppedConflictCount,
    message: `Discovered ${newJobs.length} qualified roles. 45-day freshness verified. Conflict-of-interest check applied.`,
    details: [
      ...newJobs.map((j) => `${j.company}: ${j.title} (${j.matchScore}% fit, Posted ${j.postedDaysAgo}d ago)`),
      ...(rawScanned ? [`Scanned ${rawScanned} live postings from public boards`] : []),
      ...(droppedStaleCount > 0 ? [`Discarded ${droppedStaleCount} postings older than 45 days`] : []),
      ...(droppedConflictCount > 0 ? [`Blocked ${droppedConflictCount} postings matching current employer/exclusions`] : []),
      ...(droppedLocationCount > 0 ? [`Dropped ${droppedLocationCount} postings outside ${market}`] : []),
      ...(droppedRemoteCount > 0 ? [`Dropped ${droppedRemoteCount} non-remote postings (remote-only run)`] : []),
      provider.startsWith('boards:')
        ? `Job source: ${provider} — live ATS boards, no agent quota used`
        : `AI tier: ${provider}${provider !== 'gemini-3.8-flash' ? ' — primary Gemini quota/busy, degraded per fallback chain' : ''}`,
    ],
  });

  return {
    result: {
      jobsFound: newJobs.length,
      rawJobsScanned: rawScanned,
      staleJobsFiltered: droppedStaleCount,
      conflictJobsBlocked: droppedConflictCount,
      locationJobsFiltered: droppedLocationCount || undefined,
      remoteJobsFiltered: droppedRemoteCount || undefined,
      experienceFiltered: droppedExperienceCount > 0 ? droppedExperienceCount : undefined,
    },
    jobIds: newJobs.map(j => j.id),
  };
}async function runJob(userId: string, jobId: string, profile: CandidateProfile, options: DiscoveryOptions): Promise<void> {
  try {
    const { result, jobIds } = await executeDiscovery(userId, jobId, profile, options);
    db.updateDiscoveryJob(userId, jobId, {
      status: 'completed',
      progress: 100,
      stage: 'Discovery complete',
      result,
      completedAt: new Date().toISOString(),
      jobIdsDiscovered: jobIds,
    });
  } catch (err) {
    console.error("[discovery] run failed:", err);
    db.updateDiscoveryJob(userId, jobId, {
      status: 'failed',
      stage: 'Failed',
      error: err instanceof Error ? err.message : String(err),
      completedAt: new Date().toISOString(),
    });
  } finally {
    inflight.delete(jobId);
  }
}

export function startDiscovery(userId: string, options: DiscoveryOptions): { jobId: string; status: DiscoveryJob['status']; cooldownSeconds?: number; cached: boolean; result?: DiscoveryJobResult } {
  const profile = db.getProfile(userId);
  if (!profile) {
    const notFound = new Error('Profile not found') as Error & { httpStatus: number };
    notFound.httpStatus = 404;
    throw notFound;
  }

  // 1) In-flight dedupe: an unfinished run for this user returns its job, not a new one.
  const running = db.getLatestDiscoveryJob(userId);
  if (running && (running.status === 'queued' || running.status === 'running')) {
    return { jobId: running.id, status: running.status, cached: false };
  }

  // 2) Shared discovery pool: another user already scanned this exact market
  //    within the TTL → instant completion, ZERO agent quota. This check runs
  //    before the per-user cooldown (pool serves cost quota, not spent here).
  const poolKey = poolKeyOf(profile, options);
  const poolEntry = db.getPoolEntry(poolKey);
  if (poolEntry && Date.now() - new Date(poolEntry.fetchedAt).getTime() < POOL_TTL_MS) {
    const adapted = adaptPoolJobsForUser(poolEntry, profile, options);
    if (adapted) {
      const now = new Date().toISOString();
      console.log(`[discovery] user ${userId} served from shared pool ${poolKey.slice(0, 8)} (${adapted.jobs.length} jobs)`);
      db.putPoolEntry({ ...poolEntry, lastRequestedAt: now, requestCount: poolEntry.requestCount + 1 });
      db.addJobs(adapted.jobs);

      const result: DiscoveryJobResult = {
        jobsFound: adapted.jobs.length,
        rawJobsScanned: poolEntry.jobs.length,
        staleJobsFiltered: adapted.droppedStale,
        conflictJobsBlocked: adapted.droppedConflict,
        locationJobsFiltered: adapted.droppedLocation || undefined,
        remoteJobsFiltered: adapted.droppedRemote || undefined,
        experienceFiltered: adapted.droppedExperience > 0 ? adapted.droppedExperience : undefined,
      };
      const job: DiscoveryJob = {
        id: 'disc_' + crypto.randomUUID().slice(0, 8),
        userId,
        status: 'completed',
        createdAt: now,
        completedAt: now,
        updatedAt: now,
        options,
        progress: 100,
        stage: `Served from shared discovery pool (no agent quota used)`,
        result,
      };
      db.addDiscoveryJob(job);
      db.addAgentLog({
        id: 'log_' + crypto.randomUUID().slice(0, 8),
        userId,
        triggeredAt: now,
        status: 'completed',
        keywords: options.keywords || profile.targetRoles,
        sources: options.sources || ['Shared Pool'],
        jobsFound: adapted.jobs.length,
        jobsFilteredOldCount: adapted.droppedStale,
        jobsFilteredConflictCount: adapted.droppedConflict,
        message: `Served ${adapted.jobs.length} qualified roles from the shared discovery pool (shared scan, zero extra agent quota).`,
        details: [
          ...adapted.jobs.map((j) => `${j.company}: ${j.title} (${j.matchScore}% fit, Posted ${j.postedDaysAgo}d ago)`),
          ...(adapted.droppedLocation > 0 ? [`Location policy: ${adapted.droppedLocation} postings outside the requested market`] : []),
          ...(adapted.droppedRemote > 0 ? [`Remote-only run: ${adapted.droppedRemote} non-remote postings hidden`] : []),
          `Pool age: ${Math.max(0, Math.round((Date.now() - new Date(poolEntry.fetchedAt).getTime()) / 3_600_000))}h since the market scan.`,
        ],
      });
      return { jobId: job.id, status: 'completed', cached: true, result };
    }
  }

  // 3) Free-tier cooldown.
  if (running && Date.now() - new Date(running.createdAt).getTime() < USER_COOLDOWN_MS && running.status !== 'failed') {
    const cooldownSeconds = Math.max(1, Math.ceil((USER_COOLDOWN_MS - (Date.now() - new Date(running.createdAt).getTime())) / 1000));
    return { jobId: running.id, status: running.status, cooldownSeconds, cached: false };
  }

  // 4) Result cache: identical scan within TTL → instant completion, zero quota.
  const key = cacheKey(userId, profile, options);
  const cachedEntry = resultCache.get(key);
  if (cachedEntry && cachedEntry.expiresAt > Date.now()) {
    const job: DiscoveryJob = {
      id: 'disc_' + crypto.randomUUID().slice(0, 8),
      userId,
      status: 'completed',
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      options,
      progress: 100,
      stage: 'Served from cache (no agent quota used)',
      result: cachedEntry.result,
    };
    db.addDiscoveryJob(job);
    return { jobId: job.id, status: 'completed', cached: true, result: cachedEntry.result };
  }

  // 5) Fresh run.
  const job: DiscoveryJob = {
    id: 'disc_' + crypto.randomUUID().slice(0, 8),
    userId,
    status: 'queued',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    options,
    progress: 5,
    stage: 'Queued',
  };
  db.addDiscoveryJob(job);

  // fire-and-forget: the HTTP response returns now; work continues below
  const work = runJob(userId, job.id, profile, options);
  inflight.set(job.id, work);
  scheduleRun(() => inflight.get(job.id) || work);

  return { jobId: job.id, status: job.status, cached: false };
}

/**
 * Status evaluation for GET /agent/discover/:jobId.
 * Also the cross-instance self-healer: a job stranded in queued/running
 * beyond STALE_JOB_MS (serverless eviction kills scheduled work) is resumed
 * inline by this poll — guarded so two instances cannot double-run.
 */
export function pollDiscovery(userId: string, jobId: string): DiscoveryJob | undefined {
  const job = db.getDiscoveryJob(userId, jobId);
  if (!job) return undefined;

  const isStale = (job.status === 'queued' || job.status === 'running') &&
    Date.now() - new Date(job.updatedAt).getTime() > STALE_JOB_MS;

  if (isStale && !inflight.has(job.id)) {
    const profile = db.getProfile(userId);
    if (!profile) return job;

    const staleMs = Date.now() - new Date(job.updatedAt).getTime();
    db.updateDiscoveryJob(userId, job.id, {
      stage: `Resumed after ${Math.round(staleMs / 1000)}s interruption`,
    });
    console.warn(`[discovery] resuming stranded job ${job.id} (${Math.round(staleMs / 1000)}s stale)`);
    inflight.set(job.id, runJob(userId, job.id, profile, job.options));
  }

  return job;
}

/** Used by the routes to convert start errors into HTTP responses. */
export function asHttpError(err: unknown): { httpStatus: number; message: string } | null {
  if (err && typeof err === 'object' && 'httpStatus' in err && 'message' in err) {
    return { httpStatus: (err as { httpStatus: number }).httpStatus, message: (err as { message: string }).message };
  }
  return null;
}

// ─── Shared DiscoveryPool ────────────────────────────────────────────────────
// ONE market scan per (skills fingerprint + search filters), shared across
// users. The pool stores template postings unfiltered by user-specific rules;
// each user's 45d freshness, conflict shield, location and min-score are
// applied at serve time. Free-tier quota math: N identical users = 1 agent run.
import { DiscoveryPoolEntry, PoolSkillContext } from './types.js';

const POOL_TTL_MS = 4 * 60 * 60_000; // entry freshness window (matches the cron cadence)

/** Shared fingerprint — deliberately excludes userId and profile.updatedAt. */
export function poolKeyOf(profile: CandidateProfile, options: DiscoveryOptions): string {
  const fp = JSON.stringify({
    k: options.keywords, s: options.sources, l: options.location, r: options.remoteOnly, m: options.minMatchScore, c: options.companies,
    skills: profile.primarySkills,
    cats: profile.skills?.map((c) => c.items).flat().sort(),
    yrs: profile.yearsOfExperience,
    pipeline: DISCOVERY_REV,
  });
  return crypto.createHash('sha1').update(fp).digest('hex').slice(0, 24);
}

function skillContextOf(profile: CandidateProfile): PoolSkillContext {
  return {
    primarySkills: profile.primarySkills,
    skillItems: profile.skills?.map((c) => c.items).flat() || [],
    targetRoles: profile.targetRoles,
    yearsOfExperience: profile.yearsOfExperience,
    currentEmployer: profile.currentEmployer,
    excludedEmployers: [],
    location: profile.location,
    preferredWorkType: profile.workdayPreferences?.preferredWorkType,
  };
}

/** Prompt-able profile rebuilt from a stored skill context (used by the sweeper). */
function profileFromSkillContext(ctx: PoolSkillContext): CandidateProfile {
  return {
    id: 'pool', userId: 'pool', fullName: 'Discovery Pool', email: '', phone: '',
    location: ctx.location || 'United States', headline: '', summary: '',
    linkedinUrl: '', githubUrl: '', portfolioUrl: '',
    currentEmployer: ctx.currentEmployer || '',
    excludedEmployers: [],
    skills: [{ category: 'Primary', items: ctx.skillItems }],
    primarySkills: ctx.primarySkills,
    workdayPreferences: { preferredWorkType: ctx.preferredWorkType } as unknown as CandidateProfile['workdayPreferences'],
    targetRoles: ctx.targetRoles,
    targetLocations: ctx.location ? [ctx.location] : [],
    yearsOfExperience: ctx.yearsOfExperience,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeTemplateJob(t: any): any {
  return {
    ...t,
    company: t.company || 'Unknown',
    title: t.title || 'Untitled',
    requiredSkills: Array.isArray(t.requiredSkills) ? t.requiredSkills : [],
    matchingSkills: Array.isArray(t.matchingSkills) ? t.matchingSkills : [],
    missingSkills: Array.isArray(t.missingSkills) ? t.missingSkills : [],
    description: t.description || '',
  };
}

/**
 * Pure pool→user adapter: ages postings by the elapsed pool age, then applies
 * the USER-SIDE filters only (45d, conflict shield, min score). Exported for
 * unit tests. Returns null when the pooled scan yields nothing for this user
 * (caller falls through to a fresh run).
 */
export function adaptPoolJobsForUser(
  entry: Pick<DiscoveryPoolEntry, 'jobs' | 'fetchedAt'>,
  profile: CandidateProfile,
  options: DiscoveryOptions,
): { jobs: JobPosting[]; droppedStale: number; droppedConflict: number; droppedLocation: number; droppedRemote: number; droppedExperience: number; droppedScore: number } | null {
  const now = Date.now();
  // Per-job aging beats entry-wide aging: incremental sweeps add fresh jobs to
  // an old pool without touching the historical postings' fetch dates.
  const ageBumpFor = (t: { jobFetchedAt?: string }) =>
    Math.floor((now - new Date(t.jobFetchedAt || entry.fetchedAt).getTime()) / 86_400_000);

  const aged = entry.jobs.map((t: any) => {
    const baseDays = typeof t.postedDaysAgo === 'number' ? t.postedDaysAgo : 10;
    return { ...t, postedDaysAgo: baseDays + ageBumpFor(t) };
  });

  const fresh = filterStaleJobs(aged);
  const droppedStale = aged.length - fresh.length;

  const excluded = excludedEmployers(profile);
  const nonConflict = filterConflictJobs(fresh, excluded);
  const droppedConflict = fresh.length - nonConflict.length;

  // Remote-only is a per-user rule even when the pool was scanned for everyone.
  const remoteScoped = options.remoteOnly
    ? nonConflict.filter((j) => (String((j as { remoteType?: string }).remoteType || '').toLowerCase() === 'remote'))
    : nonConflict;
  const droppedRemote = nonConflict.length - remoteScoped.length;

  // Enforce 3: preferred-location (same country, target locations, or Remote).
  // Same rule as the fresh path: the kickoff location is a market signal
  // when the parsed profile has none, and a bare "Remote" carries no country.
  const market = (options.location || profile.location || '').trim();
  const marketUnspecified = !market || /^(remote|anywhere|any)$/i.test(market);
  const { kept: located, dropped: droppedLocation } = marketUnspecified
    ? { kept: remoteScoped, dropped: 0 }
    : filterLocationJobs(remoteScoped, market, profile.targetLocations || []);

  // Enforce 4: experience demand vs the candidate's years.
  const { kept: experienceMatched, dropped: droppedExperience } = filterExperienceJobs(
    located, profile.yearsOfExperience || 0,
  );

  const minScore = options.minMatchScore ?? 0;
  const scoreOk = experienceMatched.filter((j) => ((j as { matchScore?: number }).matchScore ?? 0) >= minScore);
  const droppedScore = located.length - scoreOk.length;

  if (scoreOk.length === 0) return null;

  const jobs: JobPosting[] = scoreOk.map((t: any) => ({
    ...t,
    id: 'job_' + crypto.randomUUID().slice(0, 8),
    userId: profile.userId,
    discoveredAt: new Date().toISOString(),
    isStale: false,
    isConflictOfInterest: false,
    requiredSkills: Array.isArray(t.requiredSkills) ? t.requiredSkills : [],
    matchingSkills: Array.isArray(t.matchingSkills) ? t.matchingSkills : [],
    missingSkills: Array.isArray(t.missingSkills) ? t.missingSkills : [],
    description: t.description || '',
    fitRationale: t.fitRationale || '',
  }));

  return { jobs, droppedStale, droppedConflict, droppedLocation, droppedRemote, droppedExperience, droppedScore };
}

/** Store / refresh a pool template from a raw scan (called on every fresh run). */
export function savePoolEntryFromScan(
  profile: CandidateProfile,
  options: DiscoveryOptions,
  rawDiscovered: Omit<JobPosting, 'id' | 'userId' | 'discoveredAt'>[],
): void {
  const now = new Date().toISOString();
  const poolKey = poolKeyOf(profile, options);
  const prev = db.getPoolEntry(poolKey);
  db.putPoolEntry({
    poolKey,
    keywords: options.keywords,
    sources: options.sources,
    location: options.location,
    remoteOnly: options.remoteOnly,
    skillContext: skillContextOf(profile),
    jobs: rawDiscovered.map((j) => ({ ...normalizeTemplateJob(j), jobFetchedAt: now })) as DiscoveryPoolEntry['jobs'],
    fetchedAt: now,
    firstScanAt: prev?.firstScanAt || now,
    lastRequestedAt: now,
    requestCount: (prev?.requestCount || 0) + 1,
  });
}

const TEMPLATE_MAX_JOBS = 60;

/**
 * Incremental scan merge: a fresh scan (typically the cron sweeper asking the
 * model for "jobs posted in the last 1–2 days") is folded INTO the existing
 * history instead of replacing it. Dedupe key = company+title (case/space
 * insensitive); the newest posting of a pair wins. History caps at
 * TEMPLATE_MAX_JOBS, pruned oldest-and-stale-first so the serve-time 45-day
 * window never shows calendar-rotten entries to users.
 */
export function mergePoolJobs(
  existing: Array<Partial<DiscoveryPoolEntry['jobs'][number]>>,
  fresh: Array<Partial<DiscoveryPoolEntry['jobs'][number]>>,
  now: string,
): DiscoveryPoolEntry['jobs'] {
  const keyOf = (j: any) =>
    `${(j.company || '').toLowerCase().replace(/\s+/g, '')}|${(j.title || '').toLowerCase().replace(/\s+/g, '')}`;

  const merged = new Map<string, any>();
  for (const j of existing) merged.set(keyOf(j), j);
  for (const j of fresh) {
    const withStamp = { ...normalizeTemplateJob(j), jobFetchedAt: now };
    merged.set(keyOf(j), withStamp); // fresh data wins on collision
  }

  const all = Array.from(merged.values());
  // Prune: drop postings that are already >60 days from their fetch moment.
  const nowMs = Date.parse(now);
  const prunable = all.filter((j: any) => {
    const fetched = Date.parse(String(j.jobFetchedAt || j.postedDate || now));
    const base = typeof j.postedDaysAgo === 'number' ? j.postedDaysAgo : 10;
    return nowMs - fetched + base * 86_400_000 < 61 * 86_400_000;
  });
  // Cap: keep the freshest N by posting age (asc).
  prunable.sort((a: any, b: any) => (a.postedDaysAgo ?? 10) - (b.postedDaysAgo ?? 10));
  return prunable.slice(0, TEMPLATE_MAX_JOBS);
}

/**
 * Stable identity for a posting across scans — mirrors mergePoolJobs' dedupe
 * key so an alert never repeats a posting the user was already told about.
 */
export function postingIdentity(j: { company?: string; title?: string }): string {
  return `${String(j.company || '').toLowerCase().replace(/\s+/g, '')}|${String(j.title || '').toLowerCase().replace(/\s+/g, '')}`;
}

/**
 * Turn a cron sweep's newly-added postings into notifications (+ email when a
 * provider is configured) for every saved search bound to that pool. Returns
 * the number of searches that actually received an alert. Idempotent: postings
 * are deduped per saved search via notifiedJobKeys.
 */
export function notifySavedSearchAlerts(
  poolKey: string,
  fresh: Array<{ company?: string; title?: string }>,
): number {
  const searches = db.savedSearchesForPool(poolKey);
  if (!searches.length || !fresh.length) return 0;
  let alerted = 0;
  for (const s of searches) {
    try {
      const already = new Set(s.notifiedJobKeys || []);
      const unseen = fresh.filter((j) => !already.has(postingIdentity(j)));
      if (!unseen.length) continue;
      const n = unseen.length;
      const sample = unseen.slice(0, 3).map((j) => `${j.title || 'Role'} @ ${j.company || 'Company'}`).join('; ');
      db.createNotification(
        s.userId,
        'saved_search_alert',
        `${n} new job${n === 1 ? '' : 's'} for "${s.name}"`,
        `${n} new opening${n === 1 ? '' : 's'} matched your saved search: ${sample}${n > 3 ? '…' : ''}`,
        '/'
      );
      db.markSavedSearchAlerted(s.id, unseen.map(postingIdentity));
      alerted += 1;
    } catch (err) {
      console.error('[sweep] saved-search alert failed:', err);
    }
  }
  return alerted;
}

/**
 * Cron sweeper: re-market-scans the most-requested pool entries so users find
 * new postings without triggering a run themselves. Bounded by maxEntries to
 * respect the free-tier budget (2 refreshes per 4h tick by default).
 */
export async function sweepDiscoveryPool(maxEntries = 2): Promise<{
  swept: number;
  alertsSent: number;
  results: Array<{ poolKey: string; jobsFound: number; newJobs: number; alerts: number; error?: string }>;
}> {
  const entries = db.getActivePoolEntries(7, maxEntries);
  const results: Array<{ poolKey: string; jobsFound: number; newJobs: number; alerts: number; error?: string }> = [];
  let alertsSent = 0;

  for (const entry of entries) {
    const profile = profileFromSkillContext(entry.skillContext);
    const options: DiscoveryOptions = {
      keywords: entry.keywords, sources: entry.sources,
      location: entry.location, remoteOnly: entry.remoteOnly,
    };
    try {
      console.log(`[sweep] refreshing pool entry ${entry.poolKey.slice(0, 8)}…`);
      // Incremental mode: ask the model ONLY for postings from the last ~2 days
      // so the sweep costs the same quota but exclusively buys new coverage.
      const { jobs: raw } = await discoverJobsWithAgent(profile, { ...options, recencyWindowDays: 2 });
      const now = new Date().toISOString();
      const beforeKeys = new Set(entry.jobs.map(postingIdentity));
      const freshOnly = raw.filter((j) => !beforeKeys.has(postingIdentity(j)));
      db.putPoolEntry({
        ...entry,
        jobs: mergePoolJobs(entry.jobs, raw, now),
        firstScanAt: entry.firstScanAt || entry.fetchedAt,
        fetchedAt: now,
        lastRequestedAt: now,
      });
      const alerts = freshOnly.length ? notifySavedSearchAlerts(entry.poolKey, freshOnly) : 0;
      alertsSent += alerts;
      results.push({ poolKey: entry.poolKey, jobsFound: raw.length, newJobs: freshOnly.length, alerts });
      console.log(`[sweep] ${entry.poolKey.slice(0, 8)} → ${raw.length} fresh postings, ${freshOnly.length} new, ${alerts} alert(s)`);
    } catch (err) {
      console.error('[sweep] entry refresh failed:', err);
      results.push({ poolKey: entry.poolKey, jobsFound: 0, newJobs: 0, alerts: 0, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return { swept: entries.length, alertsSent, results };
}
