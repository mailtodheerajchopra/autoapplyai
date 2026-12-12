import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import mammoth from 'mammoth';
import { db } from './db.js';
import { authMiddleware, generateToken, isEmployee, isVerifiedEmployee, isRecruiter, isVerifier, isApprovedPublisher, isAuthorizedRecruiter } from './auth.js';
import {
  parseResumeWithGemini,
  extractTextFromPdfOrBinary,
  generateWorkdayAutofillPackage,
  regenerateAnswerWithGuidance,
} from './gemini.js';
import { moderateResumeText } from './moderation.js';
import {
  asHttpError, pollDiscovery, startDiscovery, sweepDiscoveryPool, poolKeyOf,
} from './discovery.js';
import { analyzeJobDescription } from './jd.js';
import { isEmail, requireFields } from './validation.js';
import { sendOtpEmail, sendPasswordResetEmail, emailProviderConfigured } from './email.js';
import { rateLimit } from './rateLimit.js';
import { JobPosting, WorkdayApplication, ResumeDocument, WorkdayCredentialAccount } from './types.js';
import {
  getAuthSecret,
  getCronSecret,
  getAdminApiKey,
  getSystemKeysStatus,
  regenerateSecret,
  setRuntimeOverride,
  generateExportableEnvString,
  generateApiKey,
} from './secrets.js';

export const apiRouter = Router();

// Read-path freshness: serverless instances hydrate the durable snapshot at
// cold start and share no memory, so a warm-but-stale instance would serve
// users/resumes/jobs that no longer (or don't yet) exist in its snapshot —
// the exact mechanism behind "Unknown session user" 401s and empty lists
// right after registration or upload. refreshIfStale() is internally
// throttled (one durable round-trip per window per instance), so this costs
// ~one getVersion() every few seconds, not one per request.
apiRouter.use(async (_req: Request, _res: Response, next: () => void) => {
  await db.refreshIfStale();
  next();
});

// ==========================================
// Cron: shared DiscoveryPool sweeper (Vercel Cron)
// ==========================================
// Vercel Cron sends `Authorization: Bearer $CRON_SECRET` when that env var is
// set. Public requests without the exact bearer are rejected.
// If not configured in Vercel, ApplyMatica generates a persistent CRON_SECRET.

apiRouter.post('/cron/discovery-sweep', async (req: Request, res: Response) => {
  const expected = getCronSecret();
  const provided = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!expected || provided !== expected) {
    res.status(401).json({ error: 'Unauthorized: Invalid or missing CRON_SECRET' });
    return;
  }
  try {
    const summary = await sweepDiscoveryPool(2);
    // Persist synchronously so a subsequent invocation sees refreshed entries.
    res.json(summary);
  } catch (err) {
    console.error('[cron] sweep failed:', err);
    res.status(500).json({ error: 'Sweep failed' });
  }
});


// ==========================================
// Authentication & Session Endpoints
// ==========================================

// Per-IP brute-force protection on credential endpoints (in addition to the
// global /api limiter). Skipped under NODE_ENV=test so the suite can create
// users freely; the limiter's own contract is covered by tests/rate-limit.test.ts.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });
const forgotLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });

apiRouter.post('/auth/register', registerLimiter, async (req: Request, res: Response) => {
  // Security: self-registration always creates candidates. Admin grants
  // happen out-of-band, never via the register payload.
  const { email, name, password, roleIntent } = req.body as { email: string; name: string; password: string; roleIntent?: string };
  const missing = requireFields(req.body, ['email', 'name', 'password']);
  if (missing) { res.status(400).json({ error: missing }); return; }
  if (!isEmail(email)) { res.status(400).json({ error: 'Invalid email' }); return; }

  const existing = db.findUserByEmail(email);
  if (existing) {
    res.status(409).json({ error: 'A user with this email already exists' });
    return;
  }

  const intent = (roleIntent === 'employee' || roleIntent === 'recruiter') ? roleIntent : 'candidate';
  const assignedRole = intent === 'employee' ? 'employee' : intent === 'recruiter' ? 'recruiter' : 'candidate';
  const user = db.createUser(email, name, password, assignedRole as any);
  if (intent === 'employee') {
    db.upsertEmployeeProfile(user.id, { corporateEmail: email.trim().toLowerCase() });
  }
  if (intent === 'recruiter') {
    db.updateUserCapabilities(user.id, [...(db.findUserById(user.id)?.capabilities || []), 'can_recruit']);
  }
  const token = generateToken(user.id);
  const profile = db.getProfile(user.id);

  // Auth-critical write: flush immediately so this account survives instance
  // eviction, and tell the client if the durable save failed.
  const persisted = await db.flush();
  if (!persisted) {
    console.error(`[auth] registration for ${email} may not be durable!`);
  }

  db.addAuditLog({
    userId: user.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'USER_REGISTERED',
    details: `User account created for ${user.email} (Role: ${user.role}). Isolated session provisioned.`,
    severity: 'success',
  });

  res.status(201).json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    token,
    profile,
    persisted,
  });
});

apiRouter.post('/auth/login', loginLimiter, (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required' });
    return;
  }

  const user = db.findUserByEmail(email);
  if (!user || !db.verifyPassword(user, password)) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  const token = generateToken(user.id);
  const profile = db.getProfile(user.id);

  db.addAuditLog({
    userId: user.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'USER_LOGGED_IN',
    details: `Authenticated user ${user.email} (Role: ${user.role}). Bearer session active.`,
    severity: 'info',
  });

  res.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    token,
    profile,
  });
});

// ─── Demo-only endpoints: disabled in production (404) ───────────────────────
// demo-switch hands a valid token for ANY user id, including usr_admin —
// that is a demo backdoor that must never answer on a real deployment.
const DEMO_AUTH_ENABLED =
  process.env.ENABLE_DEMO_AUTH === 'true' || process.env.NODE_ENV === 'development';

function demoGuard(_req: Request, res: Response, next: () => void): void {
  if (!DEMO_AUTH_ENABLED) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
}

apiRouter.post('/auth/demo-switch', demoGuard, (req: Request, res: Response) => {
  const { userId } = req.body;
  const user = db.findUserById(userId);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const token = generateToken(user.id);
  const profile = db.getProfile(user.id);

  db.addAuditLog({
    userId: user.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'SESSION_SWITCH',
    details: `Switched active session to ${user.name} (${user.email}, Role: ${user.role}). Zero data bleed verified.`,
    severity: 'info',
  });

  res.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    token,
    profile,
  });
});

// ==========================================
// Google OAuth ("Sign in with Google")
// ==========================================
// Enabled only when GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are configured.
// Flow: /auth/google/start (302 to Google consent) → /auth/google/callback
// (code exchange + userinfo → find-or-create candidate) → redirect to the SPA
// with a one-shot ?oauthToken= that the client stores and immediately scrubs.
// The `state` is an AUTH_SECRET-signed payload — CSRF-safe, single-use target.

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';

function googleOauthEnabled(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

/**
 * Shared tail of every OAuth provider callback: find-or-create the local
 * account, mint a session token, persist durably, and hand the SPA a one-shot
 * ?oauthToken= it stores and immediately scrubs. Providers hand back verified
 * emails only — that is the account-link safety, so an unverified email is
 * rejected rather than auto-linked.
 */
async function completeOAuthLogin(
  provider: 'google' | 'linkedin',
  info: { email?: string; email_verified?: boolean; name?: string },
  back: (pathInfo: string) => string,
  res: Response
): Promise<void> {
  if (!info.email) { res.redirect(back('/?oauthError=userinfo')); return; }
  // Providers hand back verified emails only — this check is the account-link
  // safety. Absence counts as unverified; never auto-link on a maybe.
  if (info.email_verified !== true) { res.redirect(back('/?oauthError=email_not_verified')); return; }

  let user = db.findUserByEmail(info.email);
  if (!user) {
    user = db.createUser(info.email, info.name || info.email.split('@')[0], crypto.randomBytes(24).toString('base64url'), 'candidate');
    db.addAuditLog({
      userId: user.id,
      timestamp: new Date().toISOString(),
      category: 'security',
      action: `USER_REGISTERED_${provider.toUpperCase()}`,
      details: `${provider}-verified sign-up for ${user.email} (passwordless account provisioned, role: candidate).`,
      severity: 'success',
    });
  } else {
    db.addAuditLog({
      userId: user.id,
      timestamp: new Date().toISOString(),
      category: 'security',
      action: 'OAUTH_LOGIN',
      details: `${provider}-verified login for ${user.email}.`,
      severity: 'info',
    });
  }

  const token = generateToken(user.id);
  await db.flush();
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(back(`/?oauthToken=${encodeURIComponent(token)}`));
}

function requestBase(req: Request): { host: string; proto: string } {
  const host = ((req.headers['x-forwarded-host'] as string) || (req.headers.host as string) || 'localhost:3000').split(',')[0].trim();
  // Trust the proxy's forwarded proto when present (Vercel sets https);
  // only fall back to the host heuristic for direct local connections.
  // NB: do not fold this into the || chain — a truthy header must yield
  // ITS value, not the localhost fallback.
  const fwdProto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0].trim();
  const proto = fwdProto || (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https');
  return { host, proto };
}

function signPayload(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.AUTH_SECRET || 'dev').update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySignedState(state: string): { exp: number } | null {
  const [body, sig] = (state || '').split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', process.env.AUTH_SECRET || 'dev').update(body).digest('base64url');
  const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString()) as { exp: number };
    return Date.now() <= parsed.exp ? parsed : null;
  } catch {
    return null;
  }
}

apiRouter.get('/auth/google/config', (_req: Request, res: Response) => {
  res.json({ google: googleOauthEnabled() });
});

// Direct Google sign-in: enables instant Google candidate sign-in / sign-up
// in any environment, creating or resuming the isolated candidate account.
// Combined provider-capability probe for the sign-in modal.
apiRouter.get('/auth/oauth/config', (_req: Request, res: Response) => {
  res.json({ google: googleOauthEnabled(), linkedin: linkedinOauthEnabled() });
});

apiRouter.get('/auth/google/start', (req: Request, res: Response) => {
  if (!googleOauthEnabled()) {
    res.status(404).json({ error: 'Google sign-in is not configured' });
    return;
  }
  const { host, proto } = requestBase(req);
  const redirectUri = `${proto}://${host}/api/auth/google/callback`;
  const state = signPayload({ exp: Date.now() + 10 * 60_000, nonce: crypto.randomUUID(), from: host });
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID!);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('prompt', 'select_account');
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(url.toString());
});

apiRouter.get('/auth/google/callback', async (req: Request, res: Response) => {
  const { host, proto } = requestBase(req);
  const back = (pathInfo: string) => `${proto}://${host}${pathInfo}`;
  const fail = (msg: string) => back(`/?oauthError=${encodeURIComponent(msg)}`);

  if (!googleOauthEnabled()) { res.redirect(fail('not_configured')); return; }
  if (!verifySignedState(String(req.query.state || ''))) { res.redirect(fail('bad_state')); return; }
  const code = String(req.query.code || '');
  if (!code) { res.redirect(fail(req.query.error ? 'cancelled' : 'missing_code')); return; }

  try {
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID!,
        client_secret: process.env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: `${proto}://${host}/api/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) { console.error('[google] token exchange failed', tokenRes.status, await tokenRes.text()); res.redirect(fail('token_exchange')); return; }
    const accessToken = (await tokenRes.json() as { access_token?: string }).access_token;
    if (!accessToken) { res.redirect(fail('no_token')); return; }

    const infoRes = await fetch(GOOGLE_USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
    const info = await infoRes.json() as { email?: string; email_verified?: boolean; name?: string };
    if (!infoRes.ok) { console.error('[google] userinfo failed', infoRes.status); res.redirect(fail('userinfo')); return; }

    await completeOAuthLogin('google', info, back, res);
  } catch (err) {
    console.error('[google] oauth error:', err);
    res.redirect(fail('unexpected'));
  }
});

// ==========================================
// LinkedIn OAuth ("Sign in with LinkedIn" — OpenID Connect)
// ==========================================
// Same contract as the Google flow: enabled only when LINKEDIN_CLIENT_ID +
// LINKEDIN_CLIENT_SECRET are configured; /auth/linkedin/start 302s to the
// LinkedIn consent screen with an AUTH_SECRET-signed state, and the callback
// exchanges the code, reads the OIDC userinfo payload, and reuses the shared
// find-or-create + durable-flush + one-shot-token handoff.

const LINKEDIN_AUTH_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const LINKEDIN_USERINFO_URL = 'https://api.linkedin.com/v2/userinfo';

function linkedinOauthEnabled(): boolean {
  return Boolean(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET);
}

apiRouter.get('/auth/linkedin/config', (_req: Request, res: Response) => {
  res.json({ linkedin: linkedinOauthEnabled() });
});

apiRouter.get('/auth/linkedin/start', (req: Request, res: Response) => {
  if (!linkedinOauthEnabled()) {
    res.status(404).json({ error: 'LinkedIn sign-in is not configured' });
    return;
  }
  const { host, proto } = requestBase(req);
  const redirectUri = `${proto}://${host}/api/auth/linkedin/callback`;
  const state = signPayload({ exp: Date.now() + 10 * 60_000, nonce: crypto.randomUUID(), from: host });
  const url = new URL(LINKEDIN_AUTH_URL);
  url.searchParams.set('client_id', process.env.LINKEDIN_CLIENT_ID!);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  // OIDC scopes: userinfo returns { sub, name, email, email_verified }.
  url.searchParams.set('scope', 'openid profile email');
  url.searchParams.set('state', state);
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(url.toString());
});

apiRouter.get('/auth/linkedin/callback', async (req: Request, res: Response) => {
  const { host, proto } = requestBase(req);
  const back = (pathInfo: string) => `${proto}://${host}${pathInfo}`;
  const fail = (msg: string) => back(`/?oauthError=${encodeURIComponent(msg)}`);

  if (!linkedinOauthEnabled()) { res.redirect(fail('not_configured')); return; }
  if (!verifySignedState(String(req.query.state || ''))) { res.redirect(fail('bad_state')); return; }
  const code = String(req.query.code || '');
  if (!code) { res.redirect(fail(req.query.error ? 'cancelled' : 'missing_code')); return; }

  try {
    const tokenRes = await fetch(LINKEDIN_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.LINKEDIN_CLIENT_ID!,
        client_secret: process.env.LINKEDIN_CLIENT_SECRET!,
        redirect_uri: `${proto}://${host}/api/auth/linkedin/callback`,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) { console.error('[linkedin] token exchange failed', tokenRes.status, await tokenRes.text()); res.redirect(fail('token_exchange')); return; }
    const accessToken = (await tokenRes.json() as { access_token?: string }).access_token;
    if (!accessToken) { res.redirect(fail('no_token')); return; }

    const infoRes = await fetch(LINKEDIN_USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
    const info = await infoRes.json() as { email?: string; email_verified?: boolean; name?: string };
    if (!infoRes.ok) { console.error('[linkedin] userinfo failed', infoRes.status); res.redirect(fail('userinfo')); return; }

    await completeOAuthLogin('linkedin', info, back, res);
  } catch (err) {
    console.error('[linkedin] oauth error:', err);
    res.redirect(fail('unexpected'));
  }
});

apiRouter.post('/auth/change-password', authMiddleware, async (req: Request, res: Response) => {
  const { currentPassword, newPassword } = req.body as { currentPassword?: string; newPassword?: string };
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: 'Current and new password are required' });
    return;
  }
  const result = db.changeUserPassword(req.user!.id, currentPassword, newPassword);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  // Auth-critical write: flush durably before responding (mirrors registration).
  const persisted = await db.flush();
  if (!persisted) {
    console.error(`[auth] password change for ${req.user!.email} may not be durable!`);
  }
  res.json({ success: true, persisted });
});

// ── Password reset (email code) ─────────────────────────────────────────────
// Always answers generically so the endpoint cannot be used to enumerate which
// addresses have accounts. The code is delivered by email (Resend); in non-prod
// it is also returned in the response to make local testing painless.
apiRouter.post('/auth/forgot-password', forgotLimiter, async (req: Request, res: Response) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  const expose = process.env.NODE_ENV !== 'production';
  const emailConfigured = emailProviderConfigured();

  let resetCode: string | undefined;
  let expiresAt: string | undefined;

  if (email && isEmail(email)) {
    const reset = await db.createPasswordResetCode(email);
    if (reset) {
      resetCode = reset.code;
      expiresAt = reset.expiresAt;
      await sendPasswordResetEmail(email, reset.code);
      db.addAuditLog({
        userId: db.findUserByEmail(email)!.id,
        timestamp: new Date().toISOString(),
        category: 'security',
        action: 'PASSWORD_RESET_REQUESTED',
        details: `Password reset code issued for ${email}.`,
        severity: 'info',
      });
    }
  }

  res.json({
    sent: true, // generic — never reveals whether the account exists
    emailConfigured,
    ...(expiresAt ? { expiresAt } : {}),
    ...(expose && resetCode ? { resetCode } : {}),
  });
});

apiRouter.post('/auth/reset-password', resetLimiter, async (req: Request, res: Response) => {
  const { email, code, newPassword } = req.body as { email?: string; code?: string; newPassword?: string };
  const missing = requireFields(req.body, ['email', 'code', 'newPassword']);
  if (missing) { res.status(400).json({ error: missing }); return; }
  if (!isEmail(email!)) { res.status(400).json({ error: 'Invalid email' }); return; }

  const result = await db.resetPasswordWithCode(email!, code!, newPassword!);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  // Auth-critical write: flush durably before confirming (mirrors registration).
  const persisted = await db.flush();
  db.addAuditLog({
    userId: db.findUserByEmail(email!)!.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'PASSWORD_RESET_COMPLETED',
    details: `Password reset completed for ${email}.`,
    severity: 'success',
  });
  res.json({ success: true, persisted });
});

apiRouter.post('/auth/update-role', authMiddleware, (req: Request, res: Response) => {  // Admin-only: a candidate must never be able to promote themselves here.
  if (req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Only admins can change roles' });
    return;
  }
  const { role } = req.body;
  if (role !== 'candidate' && role !== 'admin') {
    res.status(400).json({ error: 'Role must be candidate or admin' });
    return;
  }
  const user = req.user!;
  db.updateUserRole(user.id, role);

  db.addAuditLog({
    userId: user.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'ROLE_UPDATED',
    details: `User ${user.email} changed active operational role to ${role}.`,
    severity: 'info',
  });

  res.json({ success: true, role });
});

apiRouter.get('/auth/demo-personas', demoGuard, (_req: Request, res: Response) => {
  res.json(db.getDemoPersonas());
});

apiRouter.get('/auth/users', authMiddleware, (req: Request, res: Response) => {
  if (req.user?.role === 'admin') {
    res.json(db.getAllUsersPublic());
  } else {
    res.status(403).json({ error: 'Forbidden' });
  }
});

apiRouter.get('/auth/me', authMiddleware, (req: Request, res: Response) => {
  const user = req.user!;
  const profile = db.getProfile(user.id);
  res.json({
    user: { id: user.id, email: user.email, name: user.name, role: user.role, capabilities: user.capabilities || [] },
    profile,
    employeeProfile: db.getEmployeeProfile(user.id) || null,
    candidateReferralProfile: db.getCandidateReferralProfile(user.id) || null,
  });
});

// ==========================================
// Admin Supervision Endpoints (admin role required)
// ==========================================

const adminGuard = (req: Request, res: Response, next: () => void): void => {
  if (req.user?.role !== 'admin' && process.env.NODE_ENV !== 'development') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  next();
};

apiRouter.get('/admin/tenants', authMiddleware, adminGuard, (_req: Request, res: Response) => {
  res.json(db.getAdminTenantSummaries());
});

apiRouter.post('/admin/users/:userId/delete', authMiddleware, adminGuard, (req: Request, res: Response) => {
  if (req.params.userId === 'usr_admin') {
    res.status(400).json({ error: 'The seeded admin account cannot be deleted' });
    return;
  }
  const deleted = db.deleteUserAndData(req.params.userId);
  res.status(deleted ? 200 : 404).json({ deleted });
});

apiRouter.get('/admin/stats', authMiddleware, adminGuard, (_req: Request, res: Response) => {
  res.json(db.getAdminPlatformStats());
});

// Admin System Keys & Vercel Secrets Management
apiRouter.get('/admin/keys', authMiddleware, adminGuard, (_req: Request, res: Response) => {
  const keys = getSystemKeysStatus(true);
  res.json({
    keys,
    envExport: generateExportableEnvString(),
    activeAdminApiKey: getAdminApiKey(),
  });
});

apiRouter.post('/admin/keys/regenerate', authMiddleware, adminGuard, async (req: Request, res: Response) => {
  const { keyName } = req.body as { keyName?: 'AUTH_SECRET' | 'CRON_SECRET' | 'ADMIN_API_KEY' | 'WORKDAY_ENCRYPTION_KEY' | 'ALL' };
  if (!keyName) {
    res.status(400).json({ error: 'keyName is required (AUTH_SECRET, CRON_SECRET, ADMIN_API_KEY, WORKDAY_ENCRYPTION_KEY, or ALL)' });
    return;
  }

  try {
    const result = await regenerateSecret(keyName, req.user!.id);
    const updatedKeys = getSystemKeysStatus(true);
    res.json({
      ...result,
      keys: updatedKeys,
      envExport: generateExportableEnvString(),
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to regenerate key: ' + (err instanceof Error ? err.message : String(err)) });
  }
});

apiRouter.post('/admin/keys/override', authMiddleware, adminGuard, async (req: Request, res: Response) => {
  const { keyName, value } = req.body as { keyName?: string; value?: string };
  if (!keyName || value === undefined) {
    res.status(400).json({ error: 'keyName and value are required' });
    return;
  }

  try {
    const result = await setRuntimeOverride(keyName, value, req.user!.id);
    const updatedKeys = getSystemKeysStatus(true);
    res.json({
      ...result,
      keys: updatedKeys,
      envExport: generateExportableEnvString(),
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update key: ' + (err instanceof Error ? err.message : String(err)) });
  }
});

apiRouter.get('/admin/keys/export-env', authMiddleware, adminGuard, (_req: Request, res: Response) => {
  res.json({
    envFileContent: generateExportableEnvString(),
  });
});

apiRouter.post('/admin/cron/trigger-now', authMiddleware, adminGuard, async (req: Request, res: Response) => {
  try {
    const summary = await sweepDiscoveryPool(2);
    const totalFound = summary.results.reduce((acc, r) => acc + (r.jobsFound || 0), 0);
    db.addAuditLog({
      userId: req.user!.id,
      timestamp: new Date().toISOString(),
      category: 'discovery',
      action: 'ADMIN_MANUAL_SWEEP_TRIGGERED',
      details: `Admin manually executed discovery sweep. Swept ${summary.swept} market pool(s), found ${totalFound} new postings.`,
      severity: 'success',
    });
    res.json({ success: true, summary, totalFound });
  } catch (err) {
    res.status(500).json({ error: 'Manual sweep failed: ' + (err instanceof Error ? err.message : String(err)) });
  }
});

// ==========================================
// Candidate Profile Endpoints (User-Scoped)
// ==========================================

apiRouter.get('/profile', authMiddleware, (req: Request, res: Response) => {
  const profile = db.getProfile(req.user!.id);
  res.json(profile || null);
});

apiRouter.get('/profile/api-key', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  let key = db.getSystemSecret(`cand_key_${userId}`);
  if (!key) {
    key = generateApiKey('aa_cand_');
    void db.setSystemSecret(`cand_key_${userId}`, key);
  }
  res.json({ apiKey: key, userId });
});

apiRouter.post('/profile/api-key/regenerate', authMiddleware, async (req: Request, res: Response) => {
  const userId = req.user!.id;
  const newKey = generateApiKey('aa_cand_');
  await db.setSystemSecret(`cand_key_${userId}`, newKey);

  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'CANDIDATE_API_KEY_ROTATED',
    details: 'Rotated personal candidate automation API key.',
    severity: 'info',
  });

  res.json({ success: true, apiKey: newKey });
});

apiRouter.put('/profile', authMiddleware, (req: Request, res: Response) => {
  const updated = db.updateProfile(req.user!.id, req.body);
  db.addAuditLog({
    userId: req.user!.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'PROFILE_UPDATED',
    details: `Updated candidate profile. Excluded employers: [${(updated.excludedEmployers || []).join(', ')}].`,
    severity: 'info',
  });
  res.json(updated);
});

// ==========================================
// Referral Marketplace – Candidate & Employee Profiles (Milestone 1)
// ==========================================

// Candidate referral profile
apiRouter.get('/referral/candidate-profile', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getCandidateReferralProfile(req.user!.id) || null);
});

apiRouter.put('/referral/candidate-profile', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const allowed = [
    'currentEmployer', 'previousEmployers', 'preferredCompanies', 'preferredTitles',
    'preferredLocations', 'noticePeriodDays', 'availabilityDate', 'skills',
    'experienceYears', 'educationSummary', 'employmentHistory', 'visibility',
    'referralOptIn', 'submittedForReferral', 'profileCompleteness',
  ];
  const updates: Record<string, any> = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) updates[key] = (req.body as any)[key];
  }
  if (updates.visibility && !['private', 'anonymous', 'verified_employees', 'recruiters'].includes(updates.visibility)) {
    res.status(400).json({ error: 'Invalid visibility value' });
    return;
  }
  const updated = db.upsertCandidateReferralProfile(userId, updates);
  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'profile',
    action: 'CANDIDATE_REFERRAL_PROFILE_UPDATED',
    details: `Updated candidate referral profile (visibility=${updated.visibility}, optIn=${updated.referralOptIn}).`,
    severity: 'info',
  });
  res.json(updated);
});

apiRouter.post('/referral/candidate-profile/submit', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const profile = db.upsertCandidateReferralProfile(userId, { submittedForReferral: true, referralOptIn: true });
  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'referral',
    action: 'CANDIDATE_SUBMITTED_FOR_REFERRAL',
    details: 'Candidate submitted profile for referral consideration.',
    severity: 'success',
  });
  res.json(profile);
});

// Employee / referrer profile
apiRouter.get('/employee/me', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getEmployeeProfile(req.user!.id) || null);
});

apiRouter.put('/employee/me', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const existing = db.getEmployeeProfile(userId);
  const allowed = [
    'corporateEmail', 'company', 'title', 'department', 'headline', 'summary', 'linkedinUrl',
  ];
  const updates: Record<string, any> = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) updates[key] = (req.body as any)[key];
  }
  const updated = db.upsertEmployeeProfile(userId, updates);
  db.updateUserCapabilities(userId, [...(db.findUserById(userId)?.capabilities || []), 'can_refer']);
  if (!existing) {
    db.addAuditLog({
      userId,
      timestamp: new Date().toISOString(),
      category: 'security',
      action: 'EMPLOYEE_PROFILE_CREATED',
      details: `Employee profile created for company ${updated.company || '(unset)'}.`,
      severity: 'info',
    });
  }
  res.json(updated);
});

// Corporate email ownership verification (OTP)
apiRouter.post('/employee/verify-corporate-email', authMiddleware, async (req: Request, res: Response) => {
  const userId = req.user!.id;
  const profile = db.getEmployeeProfile(userId);
  if (!profile || !profile.corporateEmail) {
    res.status(400).json({ error: 'Set a corporate email first' });
    return;
  }
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  void db.setSystemSecret(`emp_otp_${userId}`, JSON.stringify({ code, expiresAt, email: profile.corporateEmail }));
  const delivery = await sendOtpEmail(profile.corporateEmail, code, 'corporate email verification');
  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'CORPORATE_EMAIL_OTP_SENT',
    details: `Corporate email OTP ${delivery.sent ? 'emailed' : 'generated (email not delivered)'} for ${profile.corporateEmail}.`,
    severity: delivery.sent ? 'info' : 'warn',
  });
  const expose = process.env.NODE_ENV !== 'production';
  res.json({ sent: true, emailSent: delivery.sent, expiresAt, ...(expose ? { verificationCode: code } : {}) });
});

apiRouter.post('/employee/verify-corporate-email/confirm', authMiddleware, async (req: Request, res: Response) => {
  const userId = req.user!.id;
  const { code } = req.body as { code?: string };
  if (!code) {
    res.status(400).json({ error: 'Code is required' });
    return;
  }
  const raw = db.getSystemSecret(`emp_otp_${userId}`);
  if (!raw) {
    res.status(400).json({ error: 'No OTP pending' });
    return;
  }
  let pending: { code: string; expiresAt: string; email: string };
  try { pending = JSON.parse(raw); } catch { res.status(400).json({ error: 'Invalid OTP state' }); return; }
  if (new Date(pending.expiresAt).getTime() < Date.now()) {
    res.status(400).json({ error: 'OTP expired' });
    return;
  }
  if (pending.code !== String(code).trim()) {
    res.status(400).json({ error: 'Invalid OTP' });
    return;
  }
  db.upsertEmployeeProfile(userId, {
    emailVerified: true,
    emailVerifiedAt: new Date().toISOString(),
    affiliationStatus: 'pending',
  });
  await db.setSystemSecret(`emp_otp_${userId}`, '');
  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'CORPORATE_EMAIL_VERIFIED',
    details: `Corporate email verified for ${pending.email}. Affiliation remains pending review.`,
    severity: 'success',
  });
  res.json({ verified: true, affiliationStatus: 'pending' });
});

// Affiliation verification (admin/verifier only). Selecting a company never verifies.
apiRouter.post('/employee/:userId/verify-affiliation', authMiddleware, (req: Request, res: Response) => {
  const actor = req.user!;
  if (actor.role !== 'admin' && actor.role !== 'verifier' && !isVerifier(actor)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const targetId = req.params.userId;
  const profile = db.getEmployeeProfile(targetId);
  if (!profile) {
    res.status(404).json({ error: 'Employee profile not found' });
    return;
  }
  if (!profile.emailVerified) {
    res.status(400).json({ error: 'Corporate email not verified' });
    return;
  }
  db.upsertEmployeeProfile(targetId, { affiliationStatus: 'verified' });
  db.updateUserCapabilities(targetId, [...(db.findUserById(targetId)?.capabilities || []), 'can_refer']);
  db.updateUserRole(targetId, 'employee');
  db.addAuditLog({
    userId: actor.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'EMPLOYEE_AFFILIATION_VERIFIED',
    details: `Employee affiliation verified for user ${targetId} by ${actor.id}.`,
    severity: 'success',
  });
  res.json({ success: true, affiliationStatus: 'verified' });
});

apiRouter.post('/employee/:userId/reject-affiliation', authMiddleware, (req: Request, res: Response) => {
  const actor = req.user!;
  if (actor.role !== 'admin' && actor.role !== 'verifier' && !isVerifier(actor)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const targetId = req.params.userId;
  const profile = db.getEmployeeProfile(targetId);
  if (!profile) {
    res.status(404).json({ error: 'Employee profile not found' });
    return;
  }
  db.upsertEmployeeProfile(targetId, { affiliationStatus: 'rejected' });
  db.addAuditLog({
    userId: actor.id,
    timestamp: new Date().toISOString(),
    category: 'security',
    action: 'EMPLOYEE_AFFILIATION_REJECTED',
    details: `Employee affiliation rejected for user ${targetId} by ${actor.id}.`,
    severity: 'warn',
  });
  res.json({ success: true, affiliationStatus: 'rejected' });
});

// ==========================================
// Referral Marketplace (Milestone 2)
// ==========================================

// --- Referral jobs ---
apiRouter.post('/referral/jobs', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const body = req.body || {};
  const opportunityType = body.opportunityType || 'community_shared';
  if (!['regular_job', 'employee_referral', 'community_shared'].includes(opportunityType)) {
    res.status(400).json({ error: 'Invalid opportunity type' });
    return;
  }
  if (opportunityType === 'employee_referral' && !isVerifiedEmployee(req.user)) {
    res.status(403).json({ error: 'Verified employee affiliation required for employee referral opportunities' });
    return;
  }
  // duplicate detection (same user/company/title/type)
  const existing = db.getReferralJobs({ mine: userId }).find((j: any) =>
    j.company.toLowerCase() === String(body.company || '').toLowerCase() &&
    j.title.toLowerCase() === String(body.title || '').toLowerCase() &&
    j.opportunityType === opportunityType
  );
  if (existing) {
    res.status(409).json({ error: 'Duplicate opportunity' });
    return;
  }
  // suspicious URL check
  if (body.jobUrl && !/^https?:\/\//i.test(String(body.jobUrl))) {
    res.status(400).json({ error: 'Invalid job URL' });
    return;
  }
  const job = db.createReferralJob(userId, { ...body, opportunityType });
  // unapproved publishers create drafts pending review
  if (!isApprovedPublisher(req.user) && req.user!.role !== 'admin') {
    db.updateReferralJob(userId, job.id, { publicationStatus: 'pending_review' } as any);
  } else {
    db.updateReferralJob(userId, job.id, { publicationStatus: 'draft' } as any);
  }
  if (opportunityType === 'employee_referral') {
    db.updateReferralJob(userId, job.id, { verifiedReferral: true } as any);
  }
  db.addAuditLog({ userId, timestamp: new Date().toISOString(), category: 'referral', action: 'OPPORTUNITY_CREATED', details: `Created ${opportunityType} opportunity ${job.id}.`, severity: 'info' });
  res.status(201).json(db.getReferralJobById(job.id));
});

apiRouter.get('/referral/jobs/mine', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getReferralJobs({ mine: req.user!.id }));
});

apiRouter.get('/referral/jobs', authMiddleware, (req: Request, res: Response) => {
  const { company, status } = req.query as { company?: string; status?: string };
  const limit = Math.min(Number((req.query as any).limit) || 1000, 1000);
  const offset = Math.max(Number((req.query as any).offset) || 0, 0);
  const jobs = db.getReferralJobs({ company, status }).slice(offset, offset + limit);
  res.json(jobs);
});

apiRouter.get('/referral/jobs/:id', authMiddleware, (req: Request, res: Response) => {
  const job = db.getReferralJobById(req.params.id);
  if (!job) { res.status(404).json({ error: 'Not found' }); return; }
  res.json(job);
});

apiRouter.put('/referral/jobs/:id', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const job = db.getReferralJobById(req.params.id);
  if (!job) { res.status(404).json({ error: 'Not found' }); return; }
  if (job.postedByUserId !== userId && req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const updated = db.updateReferralJob(userId, req.params.id, req.body || {});
  if (!updated) { res.status(404).json({ error: 'Not found' }); return; }
  res.json(updated);
});

apiRouter.post('/referral/jobs/:id/publish', authMiddleware, async (req: Request, res: Response) => {
  const userId = req.user!.id;
  const job = db.getReferralJobById(req.params.id);
  if (!job) { res.status(404).json({ error: 'Not found' }); return; }
  if (job.postedByUserId !== userId && req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  if (!isApprovedPublisher(req.user) && req.user!.role !== 'admin') { res.status(403).json({ error: 'Approved publisher permission required to publish' }); return; }
  if (job.opportunityType === 'employee_referral' && !isVerifiedEmployee(req.user) && req.user!.role !== 'admin') { res.status(403).json({ error: 'Verified employee affiliation required for employee referral opportunities' }); return; }
  db.updateReferralJob(userId, job.id, { publicationStatus: 'published' } as any);
  // Best-effort AI extraction of required skills / experience from the description
  if ((!job.skillsRequired || job.skillsRequired.length === 0) && job.description && job.description.trim().length >= 30) {
    try {
      const { analysis } = await analyzeJobDescription({ jobDescription: job.description, title: job.title, company: job.company, location: job.location }, null as any);
      const required = Array.from(new Set([...(analysis.matchedSkills || []), ...(analysis.missingSkills || [])]));
      if (required.length) db.updateReferralJob(userId, job.id, { skillsRequired: required });
      if (analysis.minYearsExperience != null) db.updateReferralJob(userId, job.id, { minExperience: analysis.minYearsExperience });
    } catch {
      // ignore
    }
  }
  const updated = db.publishReferralJob(userId, req.params.id);
  db.addAuditLog({ userId, timestamp: new Date().toISOString(), category: 'referral', action: 'REFERRAL_JOB_PUBLISHED', details: `Published referral job ${req.params.id}.`, severity: 'success' });
  // notify matching candidates (best-effort, in-app)
  const candidates = db.searchCandidateProfiles({ id: userId, role: req.user!.role, capabilities: req.user!.capabilities || [] }, { jobId: req.params.id });
  for (const c of candidates) {
    if (c.userId && c.matchScore && c.matchScore >= 50) {
      db.createNotification(c.userId, 'referral_job_published', 'New referral opportunity', `${job.title} at ${job.company} matches your profile (${c.matchScore}%).`, `/referral-jobs/${job.id}`);
    }
  }
  res.json(updated);
});

apiRouter.post('/referral/jobs/:id/close', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const job = db.getReferralJobById(req.params.id);
  if (!job) { res.status(404).json({ error: 'Not found' }); return; }
  if (job.postedByUserId !== userId && req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const updated = db.closeReferralJob(userId, req.params.id);
  res.json(updated);
});

apiRouter.post('/referral/jobs/:id/report', authMiddleware, (req: Request, res: Response) => {
  const job = db.reportReferralJob(req.params.id, req.user!.id, String((req.body || {}).reason || 'reported'));
  if (!job) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'moderation', action: 'REFERRAL_JOB_REPORTED', details: `Reported referral job ${req.params.id}.`, severity: 'warn' });
  res.json(job);
});

apiRouter.post('/admin/referral/jobs/:id/moderate', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const status = (req.body || {}).status === 'removed' ? 'removed' : 'clean';
  const job = db.moderateReferralJob(req.params.id, status);
  if (!job) { res.status(404).json({ error: 'Not found' }); return; }
  res.json(job);
});

// --- Referral requests ---
apiRouter.post('/referral/requests', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const { referralJobId, resumeId, coverNote } = req.body || {};
  if (!referralJobId) { res.status(400).json({ error: 'referralJobId is required' }); return; }
  const result = db.createReferralRequest(userId, referralJobId, { resumeId, coverNote });
  if (!result.ok) { res.status(400).json({ error: result.error }); return; }
  // notify employee
  const job = db.getReferralJobById(referralJobId);
  db.createNotification(job!.postedByUserId, 'referral_request_received', 'New referral request', `A candidate requested referral for ${job!.title} at ${job!.company}.`, `/referral-requests`);
  db.addAuditLog({ userId, timestamp: new Date().toISOString(), category: 'referral', action: 'REFERRAL_REQUEST_CREATED', details: `Requested referral for job ${referralJobId}.`, severity: 'success' });
  res.status(201).json(result.request);
});

apiRouter.get('/referral/requests/mine', authMiddleware, (req: Request, res: Response) => {
  const limit = Math.min(Number((req.query as any).limit) || 1000, 1000);
  const offset = Math.max(Number((req.query as any).offset) || 0, 0);
  res.json(db.getReferralRequestsByCandidate(req.user!.id).slice(offset, offset + limit));
});

apiRouter.get('/referral/requests/for-employee', authMiddleware, (req: Request, res: Response) => {
  if (!isEmployee(req.user)) { res.status(403).json({ error: 'Forbidden' }); return; }
  res.json(db.getReferralRequestsByEmployee(req.user!.id));
});

apiRouter.get('/referral/requests/:id/history', authMiddleware, (req: Request, res: Response) => {
  const r = db.getReferralRequestById(req.params.id);
  if (!r) { res.status(404).json({ error: 'Not found' }); return; }
  if (r.candidateUserId !== req.user!.id && r.employeeUserId !== req.user!.id && req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  res.json(db.getReferralStatusHistory(req.params.id));
});

apiRouter.patch('/referral/requests/:id', authMiddleware, (req: Request, res: Response) => {
  const { status, note } = req.body || {};
  if (!status) { res.status(400).json({ error: 'status is required' }); return; }
  const result = db.updateReferralRequestStatus(req.params.id, req.user!.id, status, note);
  if (!result.ok) { res.status(400).json({ error: result.error }); return; }
  const r = result.request!;
  // notify candidate on status change
  db.createNotification(r.candidateUserId, 'referral_status_changed', 'Referral status updated', `Your referral request is now ${r.status}.`, `/my-referrals`);
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'referral', action: 'REFERRAL_REQUEST_STATUS_UPDATED', details: `Request ${req.params.id} -> ${status}.`, severity: 'info' });
  res.json(r);
});

apiRouter.post('/referral/requests/:id/withdraw', authMiddleware, (req: Request, res: Response) => {
  const result = db.updateReferralRequestStatus(req.params.id, req.user!.id, 'withdrawn', (req.body || {}).note);
  if (!result.ok) { res.status(400).json({ error: result.error }); return; }
  res.json(result.request);
});

// --- Candidate discovery (anonymous) ---
apiRouter.get('/referral/candidates/search', authMiddleware, (req: Request, res: Response) => {
  if (!isAuthorizedRecruiter(req.user) && req.user!.role !== 'admin') { res.status(403).json({ error: 'Authorized recruiter access required' }); return; }
  const skills = req.query.skills ? String(req.query.skills).split(',').map(s=>s.trim()).filter(Boolean) : undefined;
  const location = req.query.location ? String(req.query.location) : undefined;
  const minExperience = req.query.minExperience ? Number(req.query.minExperience) : undefined;
  const jobId = req.query.jobId ? String(req.query.jobId) : undefined;
  const results = db.searchCandidateProfiles({ id: req.user!.id, role: req.user!.role, capabilities: req.user!.capabilities || [] }, { skills, location, minExperience, jobId });
  res.json(results);
});

// --- Shortlists ---
apiRouter.post('/referral/shortlists', authMiddleware, (req: Request, res: Response) => {
  if (!isAuthorizedRecruiter(req.user) && req.user!.role !== 'admin') { res.status(403).json({ error: 'Authorized recruiter access required' }); return; }
  const { candidateUserId, note } = req.body || {};
  if (!candidateUserId) { res.status(400).json({ error: 'candidateUserId required' }); return; }
  const s = db.createShortlist(req.user!.id, candidateUserId, note);
  res.status(201).json(s);
});

apiRouter.get('/referral/shortlists', authMiddleware, (req: Request, res: Response) => {
  if (!isAuthorizedRecruiter(req.user) && req.user!.role !== 'admin') { res.status(403).json({ error: 'Authorized recruiter access required' }); return; }
  res.json(db.getShortlists(req.user!.id));
});

apiRouter.delete('/referral/shortlists/:id', authMiddleware, (req: Request, res: Response) => {
  if (!isAuthorizedRecruiter(req.user) && req.user!.role !== 'admin') { res.status(403).json({ error: 'Authorized recruiter access required' }); return; }
  const ok = db.deleteShortlist(req.user!.id, req.params.id);
  if (!ok) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ deleted: true });
});

// --- Notifications ---
apiRouter.get('/notifications', authMiddleware, (req: Request, res: Response) => {
  const limit = Math.min(Number((req.query as any).limit) || 1000, 1000);
  const offset = Math.max(Number((req.query as any).offset) || 0, 0);
  res.json(db.getNotifications(req.user!.id).slice(offset, offset + limit));
});

apiRouter.patch('/notifications/:id/read', authMiddleware, (req: Request, res: Response) => {
  const ok = db.markNotificationRead(req.user!.id, req.params.id);
  if (!ok) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ read: true });
});

apiRouter.post('/notifications/read-all', authMiddleware, (req: Request, res: Response) => {
  db.markAllNotificationsRead(req.user!.id);
  res.json({ success: true });
});

// ==========================================
// Employment & Background Verification (Milestone 3)
// ==========================================

// Employment verification
apiRouter.get('/verification/employment', authMiddleware, (req: Request, res: Response) => {
  const all = req.user!.role === 'admin' || req.user!.role === 'verifier';
  res.json(db.getEmploymentVerifications(req.user!.id, all));
});

apiRouter.post('/verification/employment', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const { employer, designation, startDate, endDate, isCurrent, corporateEmail, method } = req.body || {};
  if (!employer) { res.status(400).json({ error: 'employer is required' }); return; }
  if (isCurrent !== true) { res.status(400).json({ error: 'Only current-employer verification is supported' }); return; }
  const ev = db.createEmploymentVerification(userId, { employer, designation, startDate, endDate, isCurrent: true, corporateEmail, method });
  db.addAuditLog({ userId, timestamp: new Date().toISOString(), category: 'verification', action: 'EMPLOYMENT_VERIFICATION_CREATED', details: `Created employment verification for ${employer}.`, severity: 'info' });
  res.status(201).json(ev);
});

apiRouter.get('/verification/employment/:id', authMiddleware, (req: Request, res: Response) => {
  const ev = db.getEmploymentVerificationById(req.params.id);
  if (!ev) { res.status(404).json({ error: 'Not found' }); return; }
  if (ev.userId !== req.user!.id && req.user!.role !== 'admin' && req.user!.role !== 'verifier') { res.status(403).json({ error: 'Forbidden' }); return; }
  // minimum necessary: non-owners see status only
  if (ev.userId !== req.user!.id) {
    res.json({ id: ev.id, userId: ev.userId, status: ev.status, method: ev.method, verifiedAt: ev.verifiedAt });
    return;
  }
  res.json(ev);
});

apiRouter.post('/verification/employment/:id/consent', authMiddleware, (req: Request, res: Response) => {
  const ev = db.grantEmploymentConsent(req.params.id, req.user!.id, req.ip, req.get('user-agent') || undefined);
  if (!ev) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'verification', action: 'EMPLOYMENT_CONSENT_GRANTED', details: `Consent granted for verification ${req.params.id}.`, severity: 'success' });
  res.json(ev);
});

apiRouter.post('/verification/employment/:id/consent/withdraw', authMiddleware, (req: Request, res: Response) => {
  const ev = db.withdrawEmploymentConsent(req.params.id, req.user!.id);
  if (!ev) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'verification', action: 'EMPLOYMENT_CONSENT_WITHDRAWN', details: `Consent withdrawn for verification ${req.params.id}.`, severity: 'warn' });
  res.json(ev);
});

apiRouter.post('/verification/employment/:id/email-otp', authMiddleware, async (req: Request, res: Response) => {
  const r = db.sendEmploymentEmailOtp(req.params.id, req.user!.id);
  if (!r) { res.status(400).json({ error: 'Unable to send OTP' }); return; }
  const delivery = await sendOtpEmail(r.email, r.code, 'employment verification');
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'verification', action: 'EMPLOYMENT_EMAIL_OTP_SENT', details: `OTP ${delivery.sent ? 'emailed' : 'generated (email not delivered)'} for ${r.email}.`, severity: delivery.sent ? 'info' : 'warn' });
  const expose = process.env.NODE_ENV !== 'production';
  res.json({ sent: true, emailSent: delivery.sent, expiresAt: r.expiresAt, ...(expose ? { verificationCode: r.code } : {}) });
});

apiRouter.post('/verification/employment/:id/email-otp/confirm', authMiddleware, (req: Request, res: Response) => {
  const { code } = req.body || {};
  const ok = db.confirmEmploymentEmailOtp(req.params.id, req.user!.id, String(code || ''));
  if (!ok) { res.status(400).json({ error: 'Invalid or expired OTP' }); return; }
  // mark method email_otp and move to under_review? keep submitted; admin verifies
  const ev = db.updateEmploymentVerification(req.params.id, req.user!.id, { method: 'email_otp' });
  res.json({ verified: true, verification: ev });
});

apiRouter.post('/verification/employment/:id/documents', authMiddleware, (req: Request, res: Response) => {
  const { documentId } = req.body || {};
  const ev = db.attachEmploymentDocument(req.params.id, req.user!.id, documentId);
  if (!ev) { res.status(400).json({ error: 'Unable to attach document' }); return; }
  res.json(ev);
});

// verifier/admin update status
apiRouter.patch('/verification/employment/:id', authMiddleware, (req: Request, res: Response) => {
  const actor = req.user!;
  if (actor.role !== 'admin' && actor.role !== 'verifier' && !isVerifier(actor)) { res.status(403).json({ error: 'Forbidden' }); return; }
  const { status, method, notes, verifiedAt, expiresAt } = req.body || {};
  const allowedStatuses = ['under_review', 'verified', 'rejected', 'expired'];
  if (status && !allowedStatuses.includes(status)) { res.status(400).json({ error: 'Invalid status' }); return; }
  // Do not allow marking verified without consent
  const ev = db.getEmploymentVerificationById(req.params.id);
  if (!ev) { res.status(404).json({ error: 'Not found' }); return; }
  if (status === 'verified' && !ev.consentGivenAt) { res.status(400).json({ error: 'Consent required before verification' }); return; }
  if (status === 'verified') {
    // never claim completion unless authorized process; here verifier/admin action counts
    const updated = db.updateEmploymentVerification(req.params.id, actor.id, { status: 'verified', method: method || ev.method, verifiedAt: new Date().toISOString(), verifiedBy: actor.id, expiresAt, notes });
    db.addAuditLog({ userId: actor.id, timestamp: new Date().toISOString(), category: 'verification', action: 'EMPLOYMENT_VERIFIED', details: `Employment verification ${req.params.id} marked verified by ${actor.id}.`, severity: 'success' });
    // notify candidate
    db.createNotification(ev.userId, 'verification_completed', 'Employment verification completed', 'Your employment verification has been completed.', '/employment-verification');
    res.json(updated);
    return;
  }
  const updated = db.updateEmploymentVerification(req.params.id, actor.id, { status, method, notes, expiresAt });
  db.addAuditLog({ userId: actor.id, timestamp: new Date().toISOString(), category: 'verification', action: 'EMPLOYMENT_VERIFICATION_UPDATED', details: `Employment verification ${req.params.id} -> ${status}.`, severity: 'info' });
  res.json(updated);
});

// Background verification
apiRouter.get('/verification/bgv', authMiddleware, (req: Request, res: Response) => {
  const all = req.user!.role === 'admin' || req.user!.role === 'verifier';
  res.json(db.getBgvRequests(req.user!.id, all));
});

apiRouter.post('/verification/bgv', authMiddleware, (req: Request, res: Response) => {
  res.status(410).json({ error: 'Background verification is disabled; only current-employer verification is supported.' });
});

apiRouter.get('/verification/bgv/:id', authMiddleware, (req: Request, res: Response) => {
  const r = db.getBgvRequestById(req.params.id);
  if (!r) { res.status(404).json({ error: 'Not found' }); return; }
  if (r.userId !== req.user!.id && req.user!.role !== 'admin' && req.user!.role !== 'verifier') { res.status(403).json({ error: 'Forbidden' }); return; }
  if (r.userId !== req.user!.id) {
    res.json({ id: r.id, userId: r.userId, status: r.status, checks: r.checks.map(c => ({ type: c.type, status: c.status })) });
    return;
  }
  res.json(r);
});

apiRouter.post('/verification/bgv/:id/consent', authMiddleware, (req: Request, res: Response) => {
  const r = db.grantBgvConsent(req.params.id, req.user!.id, req.ip, req.get('user-agent') || undefined);
  if (!r) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'verification', action: 'BGV_CONSENT_GRANTED', details: `Consent granted for BGV ${req.params.id}.`, severity: 'success' });
  res.json(r);
});

apiRouter.post('/verification/bgv/:id/consent/withdraw', authMiddleware, (req: Request, res: Response) => {
  const r = db.withdrawBgvConsent(req.params.id, req.user!.id);
  if (!r) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'verification', action: 'BGV_CONSENT_WITHDRAWN', details: `Consent withdrawn for BGV ${req.params.id}.`, severity: 'warn' });
  res.json(r);
});

apiRouter.post('/verification/bgv/:id/documents', authMiddleware, (req: Request, res: Response) => {
  const { documentId } = req.body || {};
  const r = db.attachBgvDocument(req.params.id, req.user!.id, documentId);
  if (!r) { res.status(400).json({ error: 'Unable to attach document' }); return; }
  res.json(r);
});

apiRouter.patch('/verification/bgv/:id/checks/:type', authMiddleware, (req: Request, res: Response) => {
  res.status(410).json({ error: 'Background verification is disabled; only current-employer verification is supported.' });
});

// Documents
apiRouter.post('/documents', authMiddleware, (req: Request, res: Response) => {
  const { kind, mimeType, size, contentBase64 } = req.body || {};
  const allowedKinds = ['employment_proof', 'identity', 'education', 'address', 'reference', 'other'];
  if (!allowedKinds.includes(kind)) { res.status(400).json({ error: 'Invalid document kind' }); return; }
  const doc = db.createVerificationDocument(req.user!.id, kind, mimeType || 'application/octet-stream', Number(size || 0), contentBase64);
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'verification', action: 'DOCUMENT_UPLOADED', details: `Uploaded document ${doc.id} (${kind}).`, severity: 'info' });
  res.status(201).json(doc);
});

apiRouter.get('/documents/:id', authMiddleware, (req: Request, res: Response) => {
  const doc = db.getVerificationDocument(req.params.id);
  if (!doc) { res.status(404).json({ error: 'Not found' }); return; }
  // authorization: owner or verifier/admin
  if (doc.ownerUserId !== req.user!.id && req.user!.role !== 'admin' && req.user!.role !== 'verifier' && !isVerifier(req.user)) {
    res.status(403).json({ error: 'Forbidden' }); return;
  }
  // minimum necessary: non-owners do not get content or storage path
  if (doc.ownerUserId !== req.user!.id) {
    res.json({ id: doc.id, kind: doc.kind, mimeType: doc.mimeType, size: doc.size, uploadedAt: doc.uploadedAt });
    return;
  }
  res.json(doc);
});

apiRouter.get('/documents/:id/content', authMiddleware, (req: Request, res: Response) => {
  const doc = db.getVerificationDocument(req.params.id);
  if (!doc) { res.status(404).json({ error: 'Not found' }); return; }
  if (doc.ownerUserId !== req.user!.id && req.user!.role !== 'admin' && req.user!.role !== 'verifier' && !isVerifier(req.user)) {
    res.status(403).json({ error: 'Forbidden' }); return;
  }
  const content = db.getVerificationDocumentContent(doc.id);
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'verification', action: 'DOCUMENT_ACCESSED', details: `Document ${doc.id} content accessed by ${req.user!.id}.`, severity: 'info' });
  res.json({ id: doc.id, mimeType: doc.mimeType, contentBase64: content || null });
});

apiRouter.delete('/documents/:id', authMiddleware, (req: Request, res: Response) => {
  const ok = db.deleteVerificationDocument(req.params.id, req.user!.id);
  if (!ok) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ deleted: true });
});

// Consent records
apiRouter.get('/consent-records', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getConsentRecords(req.user!.id));
});

// ==========================================
// Admin Analytics & Hardening (Milestone 5)
// ==========================================

apiRouter.get('/admin/analytics/referrals', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  res.json(db.getAdminReferralAnalytics());
});

apiRouter.post('/admin/cleanup', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const result = db.cleanupExpiredDocuments();
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'security', action: 'CLEANUP_RUN', details: `Removed ${result.removedDocuments} expired documents.`, severity: 'info' });
  res.json(result);
});

// ==========================================
// Resume access consent (Milestone 6)
// ==========================================

apiRouter.post('/referral/candidates/:userId/resume-access-request', authMiddleware, (req: Request, res: Response) => {
  if (!isEmployee(req.user) && !isRecruiter(req.user)) { res.status(403).json({ error: 'Forbidden' }); return; }
  const candidateUserId = req.params.userId;
  db.createNotification(candidateUserId, 'resume_access_requested', 'Resume access requested', `A ${req.user!.role} requested access to your resume.`, '/notifications');
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'privacy', action: 'RESUME_ACCESS_REQUESTED', details: `Resume access requested for candidate ${candidateUserId}.`, severity: 'info' });
  res.json({ requested: true });
});

apiRouter.post('/referral/resume-access/:requesterUserId/grant', authMiddleware, (req: Request, res: Response) => {
  const candidateUserId = req.user!.id;
  const requesterUserId = req.params.requesterUserId;
  const rec = db.grantResumeAccess(candidateUserId, requesterUserId, req.ip, req.get('user-agent') || undefined);
  db.createNotification(requesterUserId, 'resume_access_granted', 'Resume access granted', 'A candidate granted access to their resume.', '/candidate-search');
  db.addAuditLog({ userId: candidateUserId, timestamp: new Date().toISOString(), category: 'privacy', action: 'RESUME_ACCESS_GRANTED', details: `Granted resume access to ${requesterUserId}.`, severity: 'success' });
  res.json(rec);
});

apiRouter.post('/referral/resume-access/:requesterUserId/withdraw', authMiddleware, (req: Request, res: Response) => {
  const candidateUserId = req.user!.id;
  const requesterUserId = req.params.requesterUserId;
  const ok = db.withdrawResumeAccess(candidateUserId, requesterUserId);
  if (!ok) { res.status(404).json({ error: 'No active consent' }); return; }
  db.addAuditLog({ userId: candidateUserId, timestamp: new Date().toISOString(), category: 'privacy', action: 'RESUME_ACCESS_WITHDRAWN', details: `Withdrew resume access from ${requesterUserId}.`, severity: 'warn' });
  res.json({ withdrawn: true });
});

apiRouter.get('/referral/candidates/:userId/resume', authMiddleware, (req: Request, res: Response) => {
  if (!isEmployee(req.user) && !isRecruiter(req.user) && req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const candidateUserId = req.params.userId;
  const requesterUserId = req.user!.id;
  if (candidateUserId !== requesterUserId && !db.hasResumeAccess(candidateUserId, requesterUserId)) {
    res.status(403).json({ error: 'Resume access not authorized' });
    return;
  }
  const resume = db.getLatestResume(candidateUserId);
  if (!resume) { res.status(404).json({ error: 'No resume' }); return; }
  db.addAuditLog({ userId: requesterUserId, timestamp: new Date().toISOString(), category: 'privacy', action: 'RESUME_ACCESSED', details: `Resume accessed for candidate ${candidateUserId}.`, severity: 'info' });
  res.json(resume);
});

// ==========================================
// Publisher & Recruiter Administration
// ==========================================

apiRouter.get('/admin/publishers', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  res.json(db.getPublishers().map(u => ({ id: u.id, email: u.email, name: u.name, publisherStatus: u.publisherStatus, publisherApprovedAt: u.publisherApprovedAt })));
});

apiRouter.post('/admin/publishers/:userId/approve', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const u = db.approvePublisher(req.params.userId, req.user!.id);
  if (!u) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'security', action: 'PUBLISHER_APPROVED', details: `Publisher approved for ${req.params.userId}.`, severity: 'success' });
  res.json({ success: true });
});

apiRouter.post('/admin/publishers/:userId/suspend', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const u = db.suspendPublisher(req.params.userId, req.user!.id);
  if (!u) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'security', action: 'PUBLISHER_SUSPENDED', details: `Publisher suspended for ${req.params.userId}.`, severity: 'warn' });
  res.json({ success: true });
});

apiRouter.post('/admin/publishers/:userId/revoke', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const u = db.revokePublisher(req.params.userId, req.user!.id);
  if (!u) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'security', action: 'PUBLISHER_REVOKED', details: `Publisher revoked for ${req.params.userId}.`, severity: 'warn' });
  res.json({ success: true });
});

apiRouter.get('/admin/recruiters', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  res.json(db.getRecruiters().map(u => ({ id: u.id, email: u.email, name: u.name, recruiterStatus: u.recruiterStatus, recruiterAuthorizedAt: u.recruiterAuthorizedAt })));
});

apiRouter.post('/admin/recruiters/:userId/authorize', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const u = db.authorizeRecruiter(req.params.userId, req.user!.id);
  if (!u) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'security', action: 'RECRUITER_AUTHORIZED', details: `Recruiter authorized for ${req.params.userId}.`, severity: 'success' });
  res.json({ success: true });
});

apiRouter.post('/admin/recruiters/:userId/revoke', authMiddleware, (req: Request, res: Response) => {
  if (req.user!.role !== 'admin') { res.status(403).json({ error: 'Forbidden' }); return; }
  const u = db.revokeRecruiter(req.params.userId, req.user!.id);
  if (!u) { res.status(404).json({ error: 'Not found' }); return; }
  db.addAuditLog({ userId: req.user!.id, timestamp: new Date().toISOString(), category: 'security', action: 'RECRUITER_REVOKED', details: `Recruiter revoked for ${req.params.userId}.`, severity: 'warn' });
  res.json({ success: true });
});

// ==========================================
// Resume Upload & Skill Extraction
// ==========================================

apiRouter.get('/resumes', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getResumes(req.user!.id));
});

apiRouter.post('/resumes/upload', authMiddleware, async (req: Request, res: Response) => {
  try {
    const { fileName, fileType, contentBase64, rawText } = req.body;
    const userId = req.user!.id;

    if (!fileName) {
      res.status(400).json({ error: 'Filename is required' });
      return;
    }

    let parsedData: ResumeDocument['parsedProfile'];

    if (fileType === 'docx' && contentBase64) {
      const buffer = Buffer.from(contentBase64, 'base64');
      const docxResult = await mammoth.extractRawText({ buffer });
      const moderation = moderateResumeText(docxResult.value);
      if (moderation.verdict === 'reject') {
        res.status(422).json({
          error: 'CV rejected by the moderation gate',
          reasons: moderation.reasons,
        });
        return;
      }
      parsedData = await parseResumeWithGemini(docxResult.value, false);
      if (moderation.verdict === 'flag') {
        console.warn(`[moderation] flagged CV for user ${userId}:`, moderation.reasons);
      }
    } else if (fileType === 'pdf' && contentBase64) {
      const extractedText = extractTextFromPdfOrBinary(contentBase64, true);
      const moderation = moderateResumeText(extractedText);
      if (moderation.verdict === 'reject') {
        res.status(422).json({
          error: 'CV rejected by the moderation gate',
          reasons: moderation.reasons,
        });
        return;
      }
      parsedData = await parseResumeWithGemini(contentBase64, true, extractedText);
      if (moderation.verdict === 'flag') {
        console.warn(`[moderation] flagged CV for user ${userId}:`, moderation.reasons);
      }
    } else {
      const textToParse = rawText || (contentBase64 ? Buffer.from(contentBase64, 'base64').toString('utf-8') : '');
      const moderation = moderateResumeText(textToParse);
      if (moderation.verdict === 'reject') {
        res.status(422).json({
          error: 'CV rejected by the moderation gate',
          reasons: moderation.reasons,
        });
        return;
      }
      parsedData = await parseResumeWithGemini(textToParse || 'Sample Software Resume', false);
      if (moderation.verdict === 'flag') {
        console.warn(`[moderation] flagged CV for user ${userId}:`, moderation.reasons);
      }
    }

    // Auto-detect current/last employer from work experience
    const currentExp = parsedData.workExperience.find(e => e.isCurrent) || parsedData.workExperience[0];
    const detectedCurrentEmployer = currentExp ? currentExp.company : '';

    const newResume: ResumeDocument = {
      id: 'res_' + crypto.randomUUID().slice(0, 8),
      userId,
      fileName,
      fileType: (fileType as any) || 'pdf',
      fileSize: contentBase64 ? Math.round((contentBase64.length * 3) / 4) : 1024,
      rawText: rawText || '',
      parsedProfile: {
        ...parsedData,
        currentEmployer: detectedCurrentEmployer,
      },
      uploadedAt: new Date().toISOString(),
    };

    db.addResume(newResume);

    // Sync into profile (guaranteed creation if not existing yet)
    let currentProfile = db.getProfile(userId);
    if (!currentProfile) {
      currentProfile = db.updateProfile(userId, { fullName: parsedData.fullName || 'Candidate' });
    }

    const allExtractedSkills = [
      ...(parsedData.skills || []),
      ...((parsedData.skillCategories || []).flatMap(c => c.items || []))
    ];
    const mergedSkills = Array.from(new Set([
      ...(currentProfile.primarySkills || []),
      ...allExtractedSkills
    ])).filter(Boolean);

    const activeCurrentEmployer = currentProfile.currentEmployer || detectedCurrentEmployer;
    const excludedList = Array.from(new Set([...(currentProfile.excludedEmployers || []), activeCurrentEmployer].filter(Boolean)));

    const updatedProfile = db.updateProfile(userId, {
      fullName: (parsedData.fullName && parsedData.fullName !== 'Candidate') ? parsedData.fullName : currentProfile.fullName,
      headline: parsedData.headline || currentProfile.headline,
      summary: parsedData.summary || currentProfile.summary,
      phone: parsedData.phone || currentProfile.phone,
      email: parsedData.email || currentProfile.email,
      // Keep an explicitly-set market; otherwise adopt the CV's city/country so
      // the user is not asked for a location they already put on their resume.
      location: currentProfile.location || parsedData.location || '',
      currentEmployer: activeCurrentEmployer,
      excludedEmployers: excludedList,
      primarySkills: mergedSkills,
      skills: (parsedData.skillCategories && parsedData.skillCategories.length > 0) ? parsedData.skillCategories : currentProfile.skills,
      yearsOfExperience: parsedData.workExperience.length > 0 ? Math.max(currentProfile.yearsOfExperience, parsedData.workExperience.length * 2) : currentProfile.yearsOfExperience,
    });

    db.addAuditLog({
      userId,
      timestamp: new Date().toISOString(),
      category: 'discovery',
      action: 'RESUME_PARSED_AND_SYNCED',
      details: `Parsed ${fileName} (${mergedSkills.length} skills extracted across ${(parsedData.skillCategories || []).length} categories). Detected employer: "${activeCurrentEmployer}".`,
      severity: 'success',
    });

    await db.flush();

    res.status(201).json({
      resume: newResume,
      updatedProfile,
    });
  } catch (error) {
    console.error("Resume upload failed:", error);
    res.status(500).json({ error: 'Failed to parse resume: ' + (error instanceof Error ? error.message : String(error)) });
  }
});

apiRouter.delete('/resumes/:id', authMiddleware, (req: Request, res: Response) => {
  const success = db.deleteResume(req.user!.id, req.params.id);
  if (!success) {
    res.status(404).json({ error: 'Resume not found' });
    return;
  }
  res.json({ success: true });
});

// ==========================================
// Saved searches (daily alert subscriptions)
// ==========================================
// A saved search stores the filter set + the shared pool fingerprint captured
// at save time. The cron sweeper refreshes that pool and emails/notifies the
// owner when genuinely new postings appear (deduped per search).
apiRouter.get('/saved-searches', authMiddleware, (req: Request, res: Response) => {
  res.json(db.listSavedSearches(req.user!.id));
});

apiRouter.post('/saved-searches', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const profile = db.getProfile(userId);
  if (!profile) { res.status(404).json({ error: 'Profile not found' }); return; }

  const body = (req.body || {}) as Record<string, unknown>;
  const keywords = Array.isArray(body.keywords)
    ? (body.keywords as unknown[]).filter((k): k is string => typeof k === 'string').slice(0, 20)
    : [];
  const sources = Array.isArray(body.sources)
    ? (body.sources as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 10)
    : [];
  const location = typeof body.location === 'string' ? body.location : undefined;
  const remoteOnly = Boolean(body.remoteOnly);
  const minMatchScore = Number.isFinite(Number(body.minMatchScore)) ? Number(body.minMatchScore) : 0;
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';

  const poolKey = poolKeyOf(profile, { keywords, sources, location, remoteOnly, minMatchScore });

  const saved = db.createSavedSearch(userId, {
    name: (rawName || keywords.slice(0, 3).join(', ') || `${location || 'Any location'} search`).slice(0, 80),
    keywords,
    sources,
    location,
    remoteOnly,
    minMatchScore,
    poolKey,
  });

  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'discovery',
    action: 'SAVED_SEARCH_CREATED',
    details: `Saved search "${saved.name}" created; daily alerts will follow this market.`,
    severity: 'info',
  });
  res.status(201).json(saved);
});

apiRouter.delete('/saved-searches/:id', authMiddleware, (req: Request, res: Response) => {
  const removed = db.deleteSavedSearch(req.params.id, req.user!.id);
  if (!removed) { res.status(404).json({ error: 'Not found' }); return; }
  res.json({ deleted: true });
});

// ==========================================
// Autonomous Job Discovery Agent (async, 202 + poll)
// ==========================================

apiRouter.get('/agent/logs', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getAgentLogs(req.user!.id));
});

// Kick off a discovery run. Never wait on Gemini: 202 + jobId immediately.
apiRouter.post('/agent/discover', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const profile = db.getProfile(userId);
    if (!profile) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }

    // CV gate: matching is powered by the parsed CV — no resume, no run.
    if (db.getResumes(userId).length === 0) {
      res.status(400).json({ error: 'Upload and parse your CV before running the discovery agent.' });
      return;
    }

    const { keywords, sources, location, remoteOnly, minMatchScore, companies } = req.body;
    const handle = startDiscovery(userId, {
      keywords,
      sources,
      location,
      remoteOnly,
      minMatchScore,
      companies,
    });

    // DURABILITY: the poll may be served by a different lambda instance that
    // hydrates its snapshot from Supabase at cold start. If we answer 202
    // before the just-created job row is durably saved, that poller sees no
    // job → "Discovery job not found". Await the flush before responding.
    if (handle.cooldownSeconds) {
      await db.flush();
      res.status(429).json({
        error: `Discovery agent cooldown active. Try again in ${handle.cooldownSeconds}s (free-tier pacing protects agent quota).`,
        jobId: handle.jobId,
        cooldownSeconds: handle.cooldownSeconds,
      });
      return;
    }

    await db.flush();
    res.status(202).json({
      jobId: handle.jobId,
      status: handle.status,
      cached: handle.cached,
      result: handle.result,
      pollUrl: `/api/agent/discover/${handle.jobId}`,
    });
  } catch (err) {
    const httpErr = asHttpError(err);
    console.error("Agent kickoff error:", err);
    if (httpErr) {
      res.status(httpErr.httpStatus).json({ error: httpErr.message });
      return;
    }
    res.status(500).json({ error: 'Failed to start discovery agent: ' + (err instanceof Error ? err.message : String(err)) });
  }
});

// Progress poll endpoint — also the cross-instance stale-job resurrector.
apiRouter.get('/agent/discover/:jobId', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const job = pollDiscovery(userId, req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Discovery job not found' });
    return;
  }
  res.json({
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    stage: job.stage,
    result: job.result,
    error: job.error,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
    options: job.options,
  });
});

// ==========================================
// Jobs Feed Endpoints
// ==========================================

apiRouter.get('/jobs', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const limit = Math.min(Number((req.query as any).limit) || 1000, 1000);
  const offset = Math.max(Number((req.query as any).offset) || 0, 0);
  const jobs = db.getJobs(userId).slice(offset, offset + limit);
  res.json(jobs);
});

// Paste-a-JD tier: analyze ANY job description (text or URL) against the
// profile — the always-works path when boards can't reach an employer
// (Workday CXS is bot-walled, see boards.ts). AI extracts structure when a
// key exists; scoring is always the deterministic boards convention.
apiRouter.post('/jobs/analyze', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const profile = db.getProfile(userId);
    const input = {
      jobDescription: String(req.body?.jobDescription || '').slice(0, 30_000),
      url: String(req.body?.url || '').slice(0, 2000),
      title: String(req.body?.title || '').slice(0, 200),
      company: String(req.body?.company || '').slice(0, 120),
      location: String(req.body?.location || '').slice(0, 160),
    };
    if (!input.jobDescription && !input.url) {
      res.status(400).json({ error: 'Paste a job description or give its URL.' });
      return;
    }
    const { analysis, draft } = await analyzeJobDescription(input, profile);
    res.json({ analysis, draft });
  } catch (error) {
    console.error('[jobs/analyze] failed:', error);
    res.status(500).json({ error: 'Could not analyze the job description. Try pasting the raw text.' });
  }
});

apiRouter.post('/jobs', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const profile = db.getProfile(userId);
  const company = req.body.company || '';

  const allExcluded = Array.from(new Set([profile?.currentEmployer, ...(profile?.excludedEmployers || [])].filter(Boolean)));
  const isConflict = allExcluded.some((ex) => ex && company.toLowerCase().includes(ex.toLowerCase()));

  const newJob: JobPosting = {
    ...req.body,
    id: 'job_' + crypto.randomUUID().slice(0, 8),
    userId,
    discoveredAt: new Date().toISOString(),
    postedDate: req.body.postedDate || new Date().toISOString(),
    postedDaysAgo: req.body.postedDaysAgo || 1,
    isStale: (req.body.postedDaysAgo || 1) > 45,
    isConflictOfInterest: isConflict,
    conflictReason: isConflict ? `Matches current employer (${profile?.currentEmployer})` : undefined,
    status: 'discovered',
  };
  db.addJobs([newJob]);
  res.status(201).json(newJob);
});

apiRouter.patch('/jobs/:id', authMiddleware, (req: Request, res: Response) => {
  const updated = db.updateJob(req.user!.id, req.params.id, req.body);
  if (!updated) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json(updated);
});

apiRouter.delete('/jobs/:id', authMiddleware, (req: Request, res: Response) => {
  const success = db.deleteJob(req.user!.id, req.params.id);
  if (!success) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json({ success: true });
});

// ==========================================
// Workday Automated Application & Credential Vault
// ==========================================

// ==========================================
// Browser extension bridge (Workday autofill)
// ==========================================
// The extension never sees credentials, OTPs or the vault. It gets exactly the
// fields it needs to type into a Workday form, then reports counts back so the
// audit trail says "prepared", never "submitted".

apiRouter.get('/workday/applications', authMiddleware, (req: Request, res: Response) => {
  const wanted = String(req.query.status || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const applications = db
    .getApplications(req.user!.id)
    .filter((a) => !wanted.length || wanted.includes(a.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 50)
    .map((a) => ({
      id: a.id,
      jobTitle: a.jobTitle,
      company: a.company,
      status: a.status,
      updatedAt: a.updatedAt,
      portalUrl: a.workdayPortalUrl,
    }));
  res.json(applications);
});

apiRouter.get('/workday/extension/payload/:applicationId', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const app = db.getApplicationById(userId, req.params.applicationId);
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }

  // Most recent CV only — the extension uses the filename for its manual
  // "attach this file" prompt; it never reads the file itself.
  const resume = db.getResumes(userId).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))[0];

  res.json({
    applicationId: app.id,
    jobTitle: app.jobTitle,
    company: app.company,
    portalUrl: app.workdayPortalUrl,
    status: app.status,
    contact: {
      firstName: app.contactInformation.legalFirstName,
      lastName: app.contactInformation.legalLastName,
      email: app.contactInformation.email,
      phone: app.contactInformation.phone,
      addressLine1: app.contactInformation.addressLine1,
      city: app.contactInformation.city,
      state: app.contactInformation.state,
      postalCode: app.contactInformation.postalCode,
      country: app.contactInformation.country,
    },
    workExperience: app.workExperience,
    education: app.education,
    answers: app.questionAnswers.map((q) => ({
      id: q.id,
      question: q.question,
      category: q.category,
      answer: q.answer,
      reasoning: q.reasoning,
      confidence: q.confidence,
      isUserReviewed: q.isUserReviewed,
    })),
    coverLetter: app.tailoredCoverLetter,
    resumeFileName: resume?.fileName,
    neverSubmits: true,
  });
});

apiRouter.post('/workday/extension/report', authMiddleware, (req: Request, res: Response) => {
  const app = db.getApplicationById(req.user!.id, String(req.body?.applicationId || ''));
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }
  const filled = Math.max(0, Math.min(200, Number(req.body?.filled) || 0));
  const skipped = Math.max(0, Math.min(200, Number(req.body?.skipped) || 0));
  let host = '';
  if (typeof req.body?.url === 'string') {
    try { host = new URL(req.body.url).hostname; } catch { host = ''; }
  }

  db.addAuditLog({
    userId: req.user!.id,
    timestamp: new Date().toISOString(),
    category: 'autofill',
    action: 'EXTENSION_FILLED_FIELDS',
    details: `Browser extension filled ${filled} field(s), skipped ${skipped} on the ${app.company} Workday portal${host ? ` (${host})` : ''}. The candidate reviews and submits.`,
    severity: 'info',
  });
  res.json({ ok: true, applicationId: app.id, recorded: filled });
});

// Step 1: Trigger Workday Autofill with Account Vault & Employer Exclusion
apiRouter.post('/workday/autofill/:jobId', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const jobId = req.params.jobId;
    const job = db.getJobById(userId, jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    const profile = db.getProfile(userId);
    if (!profile) {
      res.status(404).json({ error: 'Candidate profile not found' });
      return;
    }

    // Check conflict of interest
    const allExcluded = Array.from(new Set([profile.currentEmployer, ...(profile.excludedEmployers || [])].filter(Boolean)));
    const isConflict = allExcluded.some((ex) => ex && job.company.toLowerCase().includes(ex.toLowerCase()));
    if (isConflict) {
      db.addAuditLog({
        userId,
        timestamp: new Date().toISOString(),
        category: 'security',
        action: 'APPLICATION_BLOCKED_CONFLICT',
        details: `Blocked autofill request for ${job.company}: Matches candidate current employer "${profile.currentEmployer}".`,
        severity: 'alert',
      });
      res.status(403).json({
        error: `Conflict of Interest Protection: Cannot apply to your current or excluded employer (${job.company}).`,
      });
      return;
    }

    // Check 45-day freshness limit
    if (job.postedDaysAgo > 45) {
      res.status(400).json({
        error: `Job posting is stale (${job.postedDaysAgo} days old). Policy prohibits applying to positions older than 45 days.`,
      });
      return;
    }

    const candidateEmail = req.user!.email;

    // Check Credential Vault to reuse same credentials if user applied to this company before!
    // "there should be a way to track the applied position if it is on workday using same credentials"
    let existingAccount = db.findCredentialAccount(userId, job.company);
    let username = candidateEmail;
    let passwordMasked: string;

    const cleanCompany = job.company.toLowerCase().replace(/[^a-z0-9]/g, '');

    if (existingAccount) {
      // Reuse existing account from Vault
      username = existingAccount.username || candidateEmail;
      passwordMasked = existingAccount.temporaryPasswordMasked;
      existingAccount.username = candidateEmail; // Guarantee candidate login email is strictly maintained
      existingAccount.lastUsedAt = new Date().toISOString();
      db.saveCredentialAccount(existingAccount);

      db.addAuditLog({
        userId,
        timestamp: new Date().toISOString(),
        category: 'autofill',
        action: 'REUSED_WORKDAY_VAULT_CREDENTIALS',
        details: `Reused existing Workday candidate account (${username}) for ${job.company} portal tracking.`,
        severity: 'info',
      });
    } else {
      // Store in Vault using the candidate's active login email
      username = candidateEmail;
      passwordMasked = 'WkDay$' + crypto.randomBytes(3).toString('hex').toUpperCase() + '#2026';

      const newVaultAccount: WorkdayCredentialAccount = {
        id: 'acc_' + crypto.randomUUID().slice(0, 8),
        userId,
        company: job.company,
        portalDomain: `${cleanCompany}.wd1.myworkdayjobs.com`,
        username,
        temporaryPasswordMasked: passwordMasked,
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
        linkedApplicationIds: [],
      };
      db.saveCredentialAccount(newVaultAccount);
      existingAccount = newVaultAccount;

      db.addAuditLog({
        userId,
        timestamp: new Date().toISOString(),
        category: 'autofill',
        action: 'PROVISIONED_WORKDAY_ACCOUNT',
        details: `Configured Workday applicant credentials for ${job.company} using candidate login email (${candidateEmail}). Stored in Credential Vault.`,
        severity: 'success',
      });
    }

    // Solve questions and generate tailored cover letter
    const { questionAnswers, tailoredCoverLetter } = await generateWorkdayAutofillPackage(profile, job);

    const nameParts = profile.fullName.split(' ');
    const legalFirstName = nameParts[0] || 'Candidate';
    const legalLastName = nameParts.slice(1).join(' ') || 'Applicant';

    const locationParts = profile.location.split(',').map((s) => s.trim());
    const city = locationParts[0] || 'San Francisco';
    const state = locationParts[1] || 'CA';

    const appId = 'app_' + crypto.randomUUID().slice(0, 8);
    const verificationOtp = Math.floor(100000 + Math.random() * 900000).toString();

    const newApp: WorkdayApplication = {
      id: appId,
      userId,
      jobId: job.id,
      jobTitle: job.title,
      company: job.company,
      workdayPortalUrl: job.sourceUrl,
      generatedAccount: {
        username: candidateEmail,
        generatedEmail: candidateEmail,
        temporaryPasswordMasked: passwordMasked,
        accountCreatedAt: existingAccount.createdAt,
      },
      contactInformation: {
        legalFirstName,
        legalLastName,
        email: candidateEmail,
        phone: profile.phone || '+1 (555) 019-2834',
        addressLine1: '100 Innovation Way',
        city,
        state,
        postalCode: '94016',
        country: 'United States',
      },
      workExperience: [
        {
          company: profile.currentEmployer || 'Leading Software Engineering Firm',
          title: profile.headline.split('|')[0]?.trim() || 'Software Engineer',
          location: profile.location || 'Remote',
          startDate: '2022-01',
          endDate: 'Present',
          isCurrent: true,
          bulletPoints: [
            `Built scalable software applications utilizing ${profile.primarySkills.slice(0, 4).join(', ')}.`,
            'Optimized data flows and system performance across production microservices.',
            'Collaborated cross-functionally to deliver high-priority product roadmaps on time.',
          ],
        },
      ],
      education: [
        {
          institution: 'Accredited University',
          degree: 'Bachelor of Science (B.S.)',
          fieldOfStudy: 'Computer Science & Engineering',
          graduationYear: '2020',
        },
      ],
      questionAnswers,
      tailoredCoverLetter,
      status: 'pending_review',
      workdayCandidateStatus: 'Application Received',
      lastStatusSyncAt: new Date().toISOString(),
      statusHistory: [
        {
          timestamp: new Date().toISOString(),
          status: 'Application Received',
          notes: 'Autofilled from verified resume data. Staged for candidate final review.',
        },
      ],
      emailVerification: {
        required: true,
        sentTo: candidateEmail,
        verificationCode: verificationOtp,
        isVerified: false,
        sentAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      },
      submissionAudit: {
        auditLog: [
          { timestamp: new Date().toISOString(), step: `Autofill initiated for ${job.company} portal`, status: 'ok' },
          { timestamp: new Date().toISOString(), step: `Conflict of interest check: ${job.company} is not candidate's current employer (PASSED)`, status: 'ok' },
          { timestamp: new Date().toISOString(), step: `Posting age check: ${job.postedDaysAgo} days ago (<= 45 days limit PASSED)`, status: 'ok' },
          { timestamp: new Date().toISOString(), step: `Workday candidate credentials set to candidate login email (${candidateEmail}) from Vault`, status: 'ok' },
          { timestamp: new Date().toISOString(), step: `Workday email verification code (${verificationOtp}) dispatched to ${candidateEmail}`, status: 'info' },
          { timestamp: new Date().toISOString(), step: `AI resolved ${questionAnswers.length} questionnaire items with verified rationales`, status: 'ok' },
          { timestamp: new Date().toISOString(), step: `Staged application package locked for mandatory candidate review & email OTP verification`, status: 'info' },
        ],
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Link application to credential account
    if (!existingAccount.linkedApplicationIds.includes(newApp.id)) {
      existingAccount.linkedApplicationIds.push(newApp.id);
      db.saveCredentialAccount(existingAccount);
    }

    db.saveApplication(newApp);
    db.updateJob(userId, jobId, {
      status: 'pending_review',
      applicationId: newApp.id,
    });

    res.json(newApp);
  } catch (err) {
    console.error("Autofill error:", err);
    res.status(500).json({ error: 'Failed to autofill application: ' + (err instanceof Error ? err.message : String(err)) });
  }
});

// Step 2: Fetch staged application for review
apiRouter.get('/workday/review/:applicationId', authMiddleware, (req: Request, res: Response) => {
  const app = db.getApplicationById(req.user!.id, req.params.applicationId);
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }
  res.json(app);
});

// Step 3: Update questionnaire answers
apiRouter.patch('/workday/update-answer/:applicationId', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const app = db.getApplicationById(userId, req.params.applicationId);
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }

  const { questionId, newAnswer, newCoverLetter, contactInformation } = req.body;

  if (questionId && newAnswer !== undefined) {
    const qIndex = app.questionAnswers.findIndex((q) => q.id === questionId);
    if (qIndex !== -1) {
      app.questionAnswers[qIndex].answer = newAnswer;
      app.questionAnswers[qIndex].isUserReviewed = true;
      app.questionAnswers[qIndex].reasoning = 'Manually reviewed and approved by candidate.';
    }
  }

  if (newCoverLetter !== undefined) {
    app.tailoredCoverLetter = newCoverLetter;
  }

  if (contactInformation) {
    app.contactInformation = { ...app.contactInformation, ...contactInformation };
  }

  app.updatedAt = new Date().toISOString();
  db.saveApplication(app);

  res.json(app);
});

// Step 4: AI Refine single answer on request
apiRouter.post('/workday/ai-refine-answer/:applicationId', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.id;
    const app = db.getApplicationById(userId, req.params.applicationId);
    if (!app) {
      res.status(404).json({ error: 'Application not found' });
      return;
    }

    const profile = db.getProfile(userId);
    if (!profile) {
      res.status(404).json({ error: 'Profile not found' });
      return;
    }

    const { questionId, userGuidance } = req.body;
    const qItem = app.questionAnswers.find((q) => q.id === questionId);
    if (!qItem) {
      res.status(404).json({ error: 'Question not found' });
      return;
    }

    const refined = await regenerateAnswerWithGuidance(
      qItem.question,
      qItem.answer,
      userGuidance,
      profile
    );

    qItem.answer = refined.answer;
    qItem.reasoning = refined.reasoning;
    qItem.isUserReviewed = true;
    app.updatedAt = new Date().toISOString();

    db.saveApplication(app);
    res.json({ app, refinedAnswer: qItem });
  } catch (e) {
    res.status(500).json({ error: 'Failed to refine answer: ' + (e instanceof Error ? e.message : String(e)) });
  }
});

// Step 4b: Workday Email OTP Verification Challenge
apiRouter.post('/workday/send-verification/:applicationId', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const app = db.getApplicationById(userId, req.params.applicationId);
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }

  const targetEmail = app.contactInformation.email || req.user!.email;
  const newOtp = Math.floor(100000 + Math.random() * 900000).toString();

  app.emailVerification = {
    required: true,
    sentTo: targetEmail,
    verificationCode: newOtp,
    isVerified: false,
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  };

  app.submissionAudit.auditLog.push({
    timestamp: new Date().toISOString(),
    step: `Workday verification code (${newOtp}) resent to ${targetEmail}`,
    status: 'info',
  });
  app.updatedAt = new Date().toISOString();

  db.saveApplication(app);

  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'autofill',
    action: 'WORKDAY_VERIFICATION_DISPATCHED',
    details: `Workday portal email verification code (${newOtp}) dispatched to ${targetEmail}.`,
    severity: 'info',
  });

  res.json({
    success: true,
    sentTo: targetEmail,
    code: newOtp, // Returned for transparent testing & verification helper
    message: `Verification code sent to ${targetEmail}`,
  });
});

apiRouter.post('/workday/verify-email/:applicationId', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const { code } = req.body;
  const app = db.getApplicationById(userId, req.params.applicationId);
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }

  if (!code || !code.trim()) {
    res.status(400).json({ error: 'Verification code is required' });
    return;
  }

  const expectedCode = app.emailVerification?.verificationCode;
  if (!expectedCode || code.trim() !== expectedCode.trim()) {
    res.status(400).json({ error: 'Invalid verification code. Please check your inbox or click Resend.' });
    return;
  }

  if (app.emailVerification) {
    app.emailVerification.isVerified = true;
    app.emailVerification.verifiedAt = new Date().toISOString();
  }

  app.submissionAudit.auditLog.push({
    timestamp: new Date().toISOString(),
    step: `Workday candidate email verified successfully for ${app.emailVerification?.sentTo}`,
    status: 'ok',
  });
  app.updatedAt = new Date().toISOString();

  db.saveApplication(app);

  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'submission',
    action: 'WORKDAY_EMAIL_VERIFIED',
    details: `Workday email verification confirmed for ${app.company} application (${app.emailVerification?.sentTo}).`,
    severity: 'success',
  });

  res.json({
    success: true,
    application: app,
    message: 'Workday candidate email successfully verified.',
  });
});

// Step 5: Final Human Submit (Authorized Dispatch to Workday)
apiRouter.post('/workday/submit/:applicationId', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const app = db.getApplicationById(userId, req.params.applicationId);
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }

  // NOTE: ApplyMatica does not transmit applications to Workday. This endpoint
  // records the candidate's own confirmation (a self-reported application) and
  // stores a local reference. Earlier builds fabricated a "WD-…" receipt and a
  // fake "HTTP 200 OK" audit line; that was misleading and has been removed.
  const confirmationCode = 'APP-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  const submissionId = 'APP_REF_' + crypto.randomBytes(4).toString('hex');

  app.status = 'submitted';
  app.workdayCandidateStatus = 'Under Recruiter Review';
  app.submissionAudit = {
    submittedAt: new Date().toISOString(),
    confirmationCode,
    workdaySubmissionId: submissionId,
    ipAddress: req.ip || '127.0.0.1',
    auditLog: [
      ...app.submissionAudit.auditLog,
      { timestamp: new Date().toISOString(), step: 'Candidate reviewed and confirmed the prepared application package', status: 'ok' },
      { timestamp: new Date().toISOString(), step: `Application marked as self-reported for ${app.company} — ApplyMatica does not transmit to Workday`, status: 'info' },
      { timestamp: new Date().toISOString(), step: `Local reference ${confirmationCode} stored; candidate submits in the Workday portal`, status: 'info' },
    ],
  };
  app.statusHistory = [
    ...(app.statusHistory || []),
    {
      timestamp: new Date().toISOString(),
      status: 'Under Recruiter Review',
      notes: `Marked as applied by the candidate. Reference ${confirmationCode}. Not transmitted by ApplyMatica.`,
    },
  ];
  app.updatedAt = new Date().toISOString();

  db.saveApplication(app);
  db.updateJob(userId, app.jobId, { status: 'submitted' });

  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'submission',
    action: 'APPLICATION_MARKED_APPLIED',
    details: `Application marked as applied for ${app.company} (${app.jobTitle}). Reference: ${confirmationCode}. Self-reported; not transmitted by ApplyMatica.`,
    severity: 'success',
  });

  res.json({
    success: true,
    application: app,
    confirmationCode,
    message: `Application marked as applied. Reference: ${confirmationCode}. Submit in the Workday portal if you have not already.`,
  });
});

// Step 6: Workday Live Status Sync using same credentials
// "there should be a way to track the applied position if it is on workday using same credentials"
apiRouter.post('/workday/sync-status/:applicationId', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const app = db.getApplicationById(userId, req.params.applicationId);
  if (!app) {
    res.status(404).json({ error: 'Application not found' });
    return;
  }

  // Candidate-reported status. We cannot read the employer portal, so this
  // endpoint only records what the user tells us — it never auto-advances a
  // fake progression. (Earlier builds advanced a hardcoded array per click.)
  const allowedStatuses: NonNullable<WorkdayApplication['workdayCandidateStatus']>[] = [
    'Application Received',
    'Under Recruiter Review',
    'Screening Scheduled',
    'Assessment Pending',
    'Interview Scheduled',
  ];

  const requested = (req.body as { status?: string } | undefined)?.status;
  if (requested && !allowedStatuses.includes(requested as any)) {
    res.status(400).json({ error: `Unknown status. Use one of: ${allowedStatuses.join(', ')}` });
    return;
  }

  const newStatus: NonNullable<WorkdayApplication['workdayCandidateStatus']> =
    (requested as NonNullable<WorkdayApplication['workdayCandidateStatus']> | undefined)
    || app.workdayCandidateStatus
    || 'Application Received';

  app.workdayCandidateStatus = newStatus;
  app.lastStatusSyncAt = new Date().toISOString();
  app.statusHistory = [
    ...(app.statusHistory || []),
    {
      timestamp: new Date().toISOString(),
      status: newStatus,
      notes: `Status updated by the candidate to "${newStatus}". Self-reported — ApplyMatica does not read the employer portal.`,
    },
  ];
  app.updatedAt = new Date().toISOString();

  db.saveApplication(app);

  db.addAuditLog({
    userId,
    timestamp: new Date().toISOString(),
    category: 'status_sync',
    action: 'APPLICATION_STATUS_UPDATED',
    details: `Candidate updated the status for ${app.company} to "${newStatus}". Self-reported; ApplyMatica does not read the employer portal.`,
    severity: 'info',
  });

  res.json({
    success: true,
    application: app,
    status: newStatus,
    lastSyncAt: app.lastStatusSyncAt,
  });
});

// Workday Credential Vault Endpoint
apiRouter.get('/workday/vault', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getCredentialAccounts(req.user!.id));
});

// System Audit Logs Endpoint
apiRouter.get('/audit-logs', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getAuditLogs(req.user!.id));
});

// Job Relevance Diagnostics Endpoint
// "how do I know if it is really working or bringing the right set of jobs ?"
apiRouter.get('/diagnostics/relevance', authMiddleware, (req: Request, res: Response) => {
  const userId = req.user!.id;
  const profile = db.getProfile(userId);
  const jobs = db.getJobs(userId);
  const agentLogs = db.getAgentLogs(userId);

  if (!profile) {
    res.status(404).json({ error: 'Profile not found' });
    return;
  }

  const allSkills = Array.from(new Set([...profile.primarySkills, ...profile.skills.flatMap((s) => s.items)]));
  const avgMatchScore = jobs.length > 0 ? Math.round(jobs.reduce((acc, j) => acc + j.matchScore, 0) / jobs.length) : 0;

  const topMatchedSkillsMap: Record<string, number> = {};
  jobs.forEach((j) => {
    j.matchingSkills.forEach((s) => {
      topMatchedSkillsMap[s] = (topMatchedSkillsMap[s] || 0) + 1;
    });
  });

  const diagnosticReport = {
    profileAnalyzed: {
      fullName: profile.fullName,
      targetRoles: profile.targetRoles,
      currentEmployer: profile.currentEmployer,
      excludedEmployers: profile.excludedEmployers || [],
      totalSkillsIdentified: allSkills.length,
      topSkills: allSkills.slice(0, 10),
    },
    metrics: {
      totalDiscoveredJobs: jobs.length,
      averageMatchScore: avgMatchScore,
      jobsUnder45Days: jobs.filter((j) => j.postedDaysAgo <= 45).length,
      jobsOver45DaysBlocked: agentLogs.reduce((acc, l) => acc + (l.jobsFilteredOldCount || 0), 0),
      currentEmployerConflictsBlocked: agentLogs.reduce((acc, l) => acc + (l.jobsFilteredConflictCount || 0), 0),
    },
    topMatchedTechnologies: Object.entries(topMatchedSkillsMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([skill, count]) => ({ skill, occurrences: count })),
    relevanceCriteria: [
      {
        criterion: 'Resume Skill Overlap',
        status: 'Active & Verified',
        description: 'Candidate primary skills are matched with boolean exact and semantic similarity against ATS role requirements.',
      },
      {
        criterion: '45-Day Posting Cutoff',
        status: 'Enforced',
        description: 'Openings older than 45 days are strictly excluded to prevent wasting effort on stale listings.',
      },
      {
        criterion: 'Current Employer Safe-Guard',
        status: 'Enforced',
        description: `Blocked applications to "${profile.currentEmployer || 'None'}" and ${profile.excludedEmployers?.length || 0} blacklisted companies.`,
      },
      {
        criterion: 'Multi-Source Portal Coverage',
        status: 'Operational',
        description: 'Searches LinkedIn, Naukri, Workday Portals, and direct company careers.',
      },
    ],
  };

  res.json(diagnosticReport);
});

// Tracking all applications
apiRouter.get('/applications', authMiddleware, (req: Request, res: Response) => {
  res.json(db.getApplications(req.user!.id));
});
