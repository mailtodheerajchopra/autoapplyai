import {
  User,
  CandidateProfile,
  CandidateReferralProfile,
  EmployeeProfile,
  ReferralJob,
  ReferralRequest,
  Notification,
  CandidateShortlist,
  SavedSearch,
  EmploymentVerification,
  BackgroundVerificationRequest,
  VerificationDocument,
  ConsentRecord,
  JobPosting,
  WorkdayApplication,
  ResumeDocument,
  AgentRunLog,
  AdminTenantSummary,
  AdminPlatformStats,
  SystemKeysResponse,
  SystemKeyInfo,
} from './types';

const TOKEN_KEY = 'autoapply_auth_token';

/** Result payload of a discovery run (mirrors server DiscoveryJobResult). */
export interface DiscoveryRunResult {
  jobsFound: number;
  rawJobsScanned?: number;
  staleJobsFiltered: number;
  conflictJobsBlocked: number;
  locationJobsFiltered?: number;
  remoteJobsFiltered?: number;
  experienceFiltered?: number;
}

// OAuth handoff: the provider callback redirects back with ?oauthToken=...
// (success) or ?oauthError=... (failure); consume both immediately, scrub the
// URL clean, and stash the error where the sign-in modal can surface it.
const OAUTH_ERROR_KEY = 'autoapply_oauth_error';
(function pickupOAuthParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const t = params.get('oauthToken');
    const e = params.get('oauthError');
    if (t) localStorage.setItem(TOKEN_KEY, t);
    if (e) sessionStorage.setItem(OAUTH_ERROR_KEY, e);
    if (t || e) {
      params.delete('oauthToken');
      params.delete('oauthError');
      const qs = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (qs ? '?' + qs : ''));
    }
  } catch { /* non-browser contexts — ignore */ }
})();

/** One-shot read of an OAuth failure stashed by the URL scrubber above. */
export function consumeStoredOAuthError(): string | null {
  try {
    const v = sessionStorage.getItem(OAUTH_ERROR_KEY);
    if (v) sessionStorage.removeItem(OAUTH_ERROR_KEY);
    return v;
  } catch {
    return null;
  }
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

async function fetchWithAuth<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, { ...options, headers });

  if (!response.ok) {
    const raw = await response.text();
    let errorMsg = `HTTP Error ${response.status}`;
    try {
      errorMsg = (JSON.parse(raw) as { error?: string }).error || errorMsg;
    } catch {
      // ignore JSON parse error
    }
    if (response.status === 401 && errorMsg.includes('Unknown session user')) {
      // NOT a bad token: a warm serverless instance whose snapshot predates
      // the user's registration (it self-heals by re-reading the durable
      // store). Keep the token so one unlucky request doesn't force logout —
      // the user can simply retry.
      throw new Error(errorMsg);
    }
    if (response.status === 401) {
      // Token-level failure (bad/expired signature) — the stored token is
      // unusable, drop it.
      setStoredToken(null);
    }
    throw new Error(errorMsg);
  }

  return response.json();
}

export const api = {
  // Auth
  async login(email: string, password: string):Promise<{ user: User; token: string; profile: CandidateProfile }> {
    const res = await fetchWithAuth<{ user: User; token: string; profile: CandidateProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setStoredToken(res.token);
    return res;
  },

  async getAuthProviders(): Promise<{ google: boolean; linkedin: boolean }> {
    try {
      const res = await fetch('/api/auth/oauth/config');
      if (!res.ok) return { google: false, linkedin: false };
      const cfg = await res.json() as { google?: boolean; linkedin?: boolean };
      return { google: !!cfg.google, linkedin: !!cfg.linkedin };
    } catch {
      return { google: false, linkedin: false };
    }
  },

  async register(name: string, email: string, password: string, roleIntent?: string): Promise<{ user: User; token: string; profile: CandidateProfile }> {
    const res = await fetchWithAuth<{ user: User; token: string; profile: CandidateProfile }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ name, email, password, roleIntent }),
    });
    setStoredToken(res.token);
    return res;
  },

  async demoSwitch(userId: string): Promise<{ user: User; token: string; profile: CandidateProfile }> {
    const res = await fetchWithAuth<{ user: User; token: string; profile: CandidateProfile }>('/api/auth/demo-switch', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
    setStoredToken(res.token);
    return res;
  },

  async listUsers(): Promise<{ id: string; email: string; name: string; role: 'candidate' | 'admin' }[]> {
    return fetchWithAuth('/api/auth/users');
  },

  async getDemoPersonas(): Promise<{ id: string; email: string; name: string; role: 'candidate' | 'admin' }[]> {
    return fetchWithAuth('/api/auth/demo-personas');
  },

  async updateRole(role: 'candidate' | 'admin'): Promise<{ success: boolean; role: 'candidate' | 'admin' }> {
    return fetchWithAuth('/api/auth/update-role', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
  },

  async getMe(): Promise<{ user: User; profile: CandidateProfile }> {
    return fetchWithAuth('/api/auth/me');
  },

  // Saved searches (daily email alerts)
  async listSavedSearches(): Promise<SavedSearch[]> {
    return fetchWithAuth('/api/saved-searches');
  },
  async createSavedSearch(input: {
    name?: string;
    keywords: string[];
    sources: string[];
    location?: string;
    remoteOnly?: boolean;
    minMatchScore?: number;
  }): Promise<SavedSearch> {
    return fetchWithAuth('/api/saved-searches', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  async deleteSavedSearch(id: string): Promise<{ deleted: boolean }> {
    return fetchWithAuth(`/api/saved-searches/${id}`, { method: 'DELETE' });
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<{ success: boolean; persisted?: boolean }> {
    return fetchWithAuth('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  /** Request a password-reset code by email. Always resolves generically. */
  async forgotPassword(email: string): Promise<{ sent: boolean; emailConfigured: boolean; expiresAt?: string; resetCode?: string }> {
    return fetchWithAuth('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  /** Complete a password reset with the emailed code. */
  async resetPassword(email: string, code: string, newPassword: string): Promise<{ success: boolean; persisted?: boolean }> {
    return fetchWithAuth('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, code, newPassword }),
    });
  },

  logout(): void {
    setStoredToken(null);
  },

  // Admin
  async getAdminTenants(): Promise<AdminTenantSummary[]> {
    return fetchWithAuth('/api/admin/tenants');
  },

  async getAdminStats(): Promise<AdminPlatformStats> {
    return fetchWithAuth('/api/admin/stats');
  },
  async getAdminReferralAnalytics(): Promise<any> {
    return fetchWithAuth('/api/admin/analytics/referrals');
  },
  async runAdminCleanup(): Promise<{ removedDocuments: number }> {
    return fetchWithAuth('/api/admin/cleanup', { method: 'POST' });
  },

  async deleteAdminUser(userId: string): Promise<{ deleted: boolean }> {
    return fetchWithAuth(`/api/admin/users/${userId}/delete`, { method: 'POST' });
  },

  // Profile
  async getProfile(): Promise<CandidateProfile> {
    return fetchWithAuth('/api/profile');
  },

  async updateProfile(updates: Partial<CandidateProfile>): Promise<CandidateProfile> {
    return fetchWithAuth('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  },

  // Referral marketplace (Milestone 1)
  async getCandidateReferralProfile(): Promise<CandidateReferralProfile | null> {
    return fetchWithAuth('/api/referral/candidate-profile');
  },
  async updateCandidateReferralProfile(updates: Partial<CandidateReferralProfile>): Promise<CandidateReferralProfile> {
    return fetchWithAuth('/api/referral/candidate-profile', {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  },
  async submitCandidateReferralProfile(): Promise<CandidateReferralProfile> {
    return fetchWithAuth('/api/referral/candidate-profile/submit', { method: 'POST' });
  },
  async getEmployeeProfile(): Promise<EmployeeProfile | null> {
    return fetchWithAuth('/api/employee/me');
  },
  async updateEmployeeProfile(updates: Partial<EmployeeProfile>): Promise<EmployeeProfile> {
    return fetchWithAuth('/api/employee/me', {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
  },
  async verifyCorporateEmail(): Promise<{ sent: boolean; expiresAt: string; verificationCode?: string }> {
    return fetchWithAuth('/api/employee/verify-corporate-email', { method: 'POST' });
  },
  async confirmCorporateEmail(code: string): Promise<{ verified: boolean; affiliationStatus: string }> {
    return fetchWithAuth('/api/employee/verify-corporate-email/confirm', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },

  // Referral marketplace (Milestone 2)
  async listReferralJobs(params?: { company?: string; status?: string }): Promise<ReferralJob[]> {
    const qs = new URLSearchParams(params as any).toString();
    return fetchWithAuth(`/api/referral/jobs${qs ? '?' + qs : ''}`);
  },
  async getMyReferralJobs(): Promise<ReferralJob[]> {
    return fetchWithAuth('/api/referral/jobs/mine');
  },
  async getReferralJob(id: string): Promise<ReferralJob> {
    return fetchWithAuth(`/api/referral/jobs/${id}`);
  },
  async createReferralJob(payload: Partial<ReferralJob>): Promise<ReferralJob> {
    return fetchWithAuth('/api/referral/jobs', { method: 'POST', body: JSON.stringify(payload) });
  },
  async updateReferralJob(id: string, payload: Partial<ReferralJob>): Promise<ReferralJob> {
    return fetchWithAuth(`/api/referral/jobs/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  },
  async publishReferralJob(id: string): Promise<ReferralJob> {
    return fetchWithAuth(`/api/referral/jobs/${id}/publish`, { method: 'POST' });
  },
  async closeReferralJob(id: string): Promise<ReferralJob> {
    return fetchWithAuth(`/api/referral/jobs/${id}/close`, { method: 'POST' });
  },
  async reportReferralJob(id: string, reason: string): Promise<ReferralJob> {
    return fetchWithAuth(`/api/referral/jobs/${id}/report`, { method: 'POST', body: JSON.stringify({ reason }) });
  },
  async createReferralRequest(referralJobId: string, coverNote?: string): Promise<ReferralRequest> {
    return fetchWithAuth('/api/referral/requests', { method: 'POST', body: JSON.stringify({ referralJobId, coverNote }) });
  },
  async getMyReferralRequests(): Promise<ReferralRequest[]> {
    return fetchWithAuth('/api/referral/requests/mine');
  },
  async getEmployeeReferralRequests(): Promise<ReferralRequest[]> {
    return fetchWithAuth('/api/referral/requests/for-employee');
  },
  async getReferralRequestHistory(id: string): Promise<any[]> {
    return fetchWithAuth(`/api/referral/requests/${id}/history`);
  },
  async updateReferralRequest(id: string, status: string, note?: string): Promise<ReferralRequest> {
    return fetchWithAuth(`/api/referral/requests/${id}`, { method: 'PATCH', body: JSON.stringify({ status, note }) });
  },
  async withdrawReferralRequest(id: string, note?: string): Promise<ReferralRequest> {
    return fetchWithAuth(`/api/referral/requests/${id}/withdraw`, { method: 'POST', body: JSON.stringify({ note }) });
  },
  async searchCandidates(params: { skills?: string; location?: string; minExperience?: number; jobId?: string }): Promise<any[]> {
    const qs = new URLSearchParams(params as any).toString();
    return fetchWithAuth(`/api/referral/candidates/search${qs ? '?' + qs : ''}`);
  },
  async createShortlist(candidateUserId: string, note?: string): Promise<CandidateShortlist> {
    return fetchWithAuth('/api/referral/shortlists', { method: 'POST', body: JSON.stringify({ candidateUserId, note }) });
  },
  async getShortlists(): Promise<CandidateShortlist[]> {
    return fetchWithAuth('/api/referral/shortlists');
  },
  async deleteShortlist(id: string): Promise<{ deleted: boolean }> {
    return fetchWithAuth(`/api/referral/shortlists/${id}`, { method: 'DELETE' });
  },
  async getNotifications(): Promise<Notification[]> {
    return fetchWithAuth('/api/notifications');
  },
  async markNotificationRead(id: string): Promise<{ read: boolean }> {
    return fetchWithAuth(`/api/notifications/${id}/read`, { method: 'PATCH' });
  },
  async markAllNotificationsRead(): Promise<{ success: boolean }> {
    return fetchWithAuth('/api/notifications/read-all', { method: 'POST' });
  },

  // Verification (Milestone 3)
  async listEmploymentVerifications(): Promise<EmploymentVerification[]> {
    return fetchWithAuth('/api/verification/employment');
  },
  async createEmploymentVerification(payload: Partial<EmploymentVerification>): Promise<EmploymentVerification> {
    return fetchWithAuth('/api/verification/employment', { method: 'POST', body: JSON.stringify(payload) });
  },
  async getEmploymentVerification(id: string): Promise<EmploymentVerification> {
    return fetchWithAuth(`/api/verification/employment/${id}`);
  },
  async grantEmploymentConsent(id: string): Promise<EmploymentVerification> {
    return fetchWithAuth(`/api/verification/employment/${id}/consent`, { method: 'POST' });
  },
  async withdrawEmploymentConsent(id: string): Promise<EmploymentVerification> {
    return fetchWithAuth(`/api/verification/employment/${id}/consent/withdraw`, { method: 'POST' });
  },
  async sendEmploymentEmailOtp(id: string): Promise<{ sent: boolean; expiresAt: string; verificationCode?: string }> {
    return fetchWithAuth(`/api/verification/employment/${id}/email-otp`, { method: 'POST' });
  },
  async confirmEmploymentEmailOtp(id: string, code: string): Promise<{ verified: boolean }> {
    return fetchWithAuth(`/api/verification/employment/${id}/email-otp/confirm`, { method: 'POST', body: JSON.stringify({ code }) });
  },
  async attachEmploymentDocument(id: string, documentId: string): Promise<EmploymentVerification> {
    return fetchWithAuth(`/api/verification/employment/${id}/documents`, { method: 'POST', body: JSON.stringify({ documentId }) });
  },
  async updateEmploymentVerification(id: string, payload: any): Promise<EmploymentVerification> {
    return fetchWithAuth(`/api/verification/employment/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  },
  async listBgvRequests(): Promise<BackgroundVerificationRequest[]> {
    return fetchWithAuth('/api/verification/bgv');
  },
  async createBgvRequest(checks?: string[]): Promise<BackgroundVerificationRequest> {
    return fetchWithAuth('/api/verification/bgv', { method: 'POST', body: JSON.stringify({ checks }) });
  },
  async getBgvRequest(id: string): Promise<BackgroundVerificationRequest> {
    return fetchWithAuth(`/api/verification/bgv/${id}`);
  },
  async grantBgvConsent(id: string): Promise<BackgroundVerificationRequest> {
    return fetchWithAuth(`/api/verification/bgv/${id}/consent`, { method: 'POST' });
  },
  async withdrawBgvConsent(id: string): Promise<BackgroundVerificationRequest> {
    return fetchWithAuth(`/api/verification/bgv/${id}/consent/withdraw`, { method: 'POST' });
  },
  async attachBgvDocument(id: string, documentId: string): Promise<BackgroundVerificationRequest> {
    return fetchWithAuth(`/api/verification/bgv/${id}/documents`, { method: 'POST', body: JSON.stringify({ documentId }) });
  },
  async updateBgvCheck(id: string, type: string, status: string, result?: string): Promise<BackgroundVerificationRequest> {
    return fetchWithAuth(`/api/verification/bgv/${id}/checks/${type}`, { method: 'PATCH', body: JSON.stringify({ status, result }) });
  },
  async uploadDocument(kind: string, mimeType: string, size: number, contentBase64?: string): Promise<VerificationDocument> {
    return fetchWithAuth('/api/documents', { method: 'POST', body: JSON.stringify({ kind, mimeType, size, contentBase64 }) });
  },
  async getDocumentContent(id: string): Promise<{ id: string; mimeType: string; contentBase64: string | null }> {
    return fetchWithAuth(`/api/documents/${id}/content`);
  },
  async deleteDocument(id: string): Promise<{ deleted: boolean }> {
    return fetchWithAuth(`/api/documents/${id}`, { method: 'DELETE' });
  },
  async getConsentRecords(): Promise<ConsentRecord[]> {
    return fetchWithAuth('/api/consent-records');
  },

  // Resumes

  async getResumes(): Promise<ResumeDocument[]> {
    return fetchWithAuth('/api/resumes');
  },

  async uploadResume(payload: {
    fileName: string;
    fileType: 'pdf' | 'docx' | 'md' | 'txt';
    contentBase64?: string;
    rawText?: string;
  }): Promise<{ resume: ResumeDocument; updatedProfile: CandidateProfile }> {
    return fetchWithAuth('/api/resumes/upload', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async deleteResume(id: string): Promise<{ success: boolean }> {
    return fetchWithAuth(`/api/resumes/${id}`, {
      method: 'DELETE',
    });
  },

  // Jobs
  async getJobs(): Promise<JobPosting[]> {
    return fetchWithAuth('/api/jobs');
  },

  /** Paste-a-JD tier: analyze a pasted description (or URL) against the profile. */
  async analyzeJob(input: { jobDescription?: string; url?: string; title?: string; company?: string; location?: string }): Promise<{
    analysis: {
      matchedSkills: string[];
      missingSkills: string[];
      matchScore: number;
      fitRationale: string;
      minYearsExperience: number | null;
      extractionSource: 'ai' | 'deterministic';
      notes: string[];
    };
    draft: Omit<JobPosting, 'id' | 'userId' | 'discoveredAt'>;
  }> {
    return fetchWithAuth('/api/jobs/analyze', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async addJob(job: Partial<JobPosting>): Promise<JobPosting> {
    return fetchWithAuth('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(job),
    });
  },

  async updateJob(id: string, updates: Partial<JobPosting>): Promise<JobPosting> {
    return fetchWithAuth(`/api/jobs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },

  async deleteJob(id: string): Promise<{ success: boolean }> {
    return fetchWithAuth(`/api/jobs/${id}`, {
      method: 'DELETE',
    });
  },

  // Agent — async pipeline (202 + poll)
  async kickoffAgentDiscovery(options: {
    keywords?: string[];
    sources?: string[];
    location?: string;
    remoteOnly?: boolean;
    minMatchScore?: number;
    /** Target companies for the live-board tier ("stripe", "greenhouse:acme", board URLs). */
    companies?: string[];
  }): Promise<{ jobId: string; status: 'queued' | 'running' | 'completed' | 'failed'; cached: boolean; result?: DiscoveryRunResult; pollUrl: string }> {
    return fetchWithAuth('/api/agent/discover', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  },

  async getDiscoveryJob(jobId: string): Promise<{
    jobId: string;
    status: 'queued' | 'running' | 'completed' | 'failed';
    progress: number;
    stage?: string;
    result?: DiscoveryRunResult;
    error?: string;
  }> {
    return fetchWithAuth(`/api/agent/discover/${jobId}`);
  },

  async getAgentLogs(): Promise<AgentRunLog[]> {
    return fetchWithAuth('/api/agent/logs');
  },

  // Workday Applications
  async triggerWorkdayAutofill(jobId: string): Promise<WorkdayApplication> {
    return fetchWithAuth(`/api/workday/autofill/${jobId}`, {
      method: 'POST',
    });
  },

  async getWorkdayReview(applicationId: string): Promise<WorkdayApplication> {
    return fetchWithAuth(`/api/workday/review/${applicationId}`);
  },

  async updateQuestionAnswer(
    applicationId: string,
    payload: {
      questionId?: string;
      newAnswer?: string;
      newCoverLetter?: string;
      contactInformation?: any;
    }
  ): Promise<WorkdayApplication> {
    return fetchWithAuth(`/api/workday/update-answer/${applicationId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  async aiRefineAnswer(
    applicationId: string,
    questionId: string,
    userGuidance: string
  ): Promise<{ app: WorkdayApplication; refinedAnswer: any }> {
    return fetchWithAuth(`/api/workday/ai-refine-answer/${applicationId}`, {
      method: 'POST',
      body: JSON.stringify({ questionId, userGuidance }),
    });
  },

  async sendWorkdayVerification(applicationId: string): Promise<{
    success: boolean;
    sentTo: string;
    code?: string;
    message: string;
  }> {
    return fetchWithAuth(`/api/workday/send-verification/${applicationId}`, {
      method: 'POST',
    });
  },

  async verifyWorkdayEmail(applicationId: string, code: string): Promise<{
    success: boolean;
    application: WorkdayApplication;
    message: string;
  }> {
    return fetchWithAuth(`/api/workday/verify-email/${applicationId}`, {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },

  async submitWorkdayApplication(applicationId: string): Promise<{
    success: boolean;
    application: WorkdayApplication;
    confirmationCode: string;
    message: string;
  }> {
    return fetchWithAuth(`/api/workday/submit/${applicationId}`, {
      method: 'POST',
    });
  },

  async syncWorkdayStatus(applicationId: string, status?: string): Promise<{
    success: boolean;
    application: WorkdayApplication;
    status: string;
    lastSyncAt: string;
  }> {
    return fetchWithAuth(`/api/workday/sync-status/${applicationId}`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
  },

  async getWorkdayVault(): Promise<any[]> {
    return fetchWithAuth('/api/workday/vault');
  },

  async getAuditLogs(): Promise<any[]> {
    return fetchWithAuth('/api/audit-logs');
  },

  async getRelevanceDiagnostics(): Promise<any> {
    return fetchWithAuth('/api/diagnostics/relevance');
  },

  async getApplications(): Promise<WorkdayApplication[]> {
    return fetchWithAuth('/api/applications');
  },

  // Key Management & Regeneration
  async getAdminKeys(): Promise<SystemKeysResponse> {
    return fetchWithAuth('/api/admin/keys');
  },

  async regenerateAdminKey(keyName: 'AUTH_SECRET' | 'CRON_SECRET' | 'ADMIN_API_KEY' | 'WORKDAY_ENCRYPTION_KEY' | 'ALL'): Promise<{
    success: boolean;
    regenerated: Record<string, string>;
    keys: SystemKeyInfo[];
    envExport: string;
    message: string;
  }> {
    return fetchWithAuth('/api/admin/keys/regenerate', {
      method: 'POST',
      body: JSON.stringify({ keyName }),
    });
  },

  async overrideAdminKey(keyName: string, value: string): Promise<{
    success: boolean;
    keys: SystemKeyInfo[];
    envExport: string;
    message: string;
  }> {
    return fetchWithAuth('/api/admin/keys/override', {
      method: 'POST',
      body: JSON.stringify({ keyName, value }),
    });
  },

  async getEnvExport(): Promise<{ envFileContent: string }> {
    return fetchWithAuth('/api/admin/keys/export-env');
  },

  async triggerManualSweep(): Promise<{
    success: boolean;
    summary: { swept: number; results: { poolKey: string; jobsFound: number; error?: string }[] };
    totalFound: number;
  }> {
    return fetchWithAuth('/api/admin/cron/trigger-now', {
      method: 'POST',
    });
  },

  async getCandidateApiKey(): Promise<{ apiKey: string; userId: string }> {
    return fetchWithAuth('/api/profile/api-key');
  },

  async regenerateCandidateApiKey(): Promise<{ success: boolean; apiKey: string }> {
    return fetchWithAuth('/api/profile/api-key/regenerate', {
      method: 'POST',
    });
  },
};
