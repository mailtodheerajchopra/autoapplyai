/**
 * MV3 service worker: owns the auth token and the calls to the ApplyMatica API.
 * The token is captured from the web app's own localStorage (the user is
 * already signed in there) and kept in chrome.storage.local — never sent
 * anywhere except the configured ApplyMatica origin.
 */
import { ApplicationSummary, DEFAULT_BASE_URL, ExtensionPayload } from './shared.js';

interface StoredState {
  baseUrl: string;
  token?: string;
  connectedAt?: string;
}

async function getState(): Promise<StoredState> {
  const stored = await chrome.storage.local.get(['baseUrl', 'token', 'connectedAt']);
  return {
    baseUrl: typeof stored.baseUrl === 'string' && stored.baseUrl ? stored.baseUrl : DEFAULT_BASE_URL,
    token: typeof stored.token === 'string' ? stored.token : undefined,
    connectedAt: typeof stored.connectedAt === 'string' ? stored.connectedAt : undefined,
  };
}

function originOf(url: string): string | null {
  try { return new URL(url).origin; } catch { return null; }
}

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const { baseUrl, token } = await getState();
  if (!token) throw new ApiError('Not connected. Open ApplyMatica and sign in first.', 401);

  let res: Response;
  try {
    res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init?.headers || {}),
      },
    });
  } catch {
    throw new ApiError(`Cannot reach ${baseUrl}. Check your connection and the server URL in Settings.`, 0);
  }

  if (res.status === 401) {
    await chrome.storage.local.remove(['token', 'connectedAt']);
    throw new ApiError('Your session expired. Open ApplyMatica and sign in again.', 401);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError((data as { error?: string }).error || `Request failed (${res.status}).`, res.status);
  }
  return data as T;
}

function fail(err: unknown): { ok: false; error: string; status?: number } {
  const message = err instanceof Error ? err.message : String(err);
  return { ok: false, error: message, status: err instanceof ApiError ? err.status : undefined };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;

  if (type === 'CAPTURE_TOKEN') {
    (async () => {
      const { baseUrl } = await getState();
      const token = typeof message.token === 'string' ? message.token : '';
      if (!token) return { ok: false, error: 'No token found — sign in to ApplyMatica first.' };
      if (originOf(message.origin || '') !== originOf(baseUrl)) {
        return { ok: false, error: 'Token came from a different origin; ignoring.' };
      }
      await chrome.storage.local.set({ token, connectedAt: new Date().toISOString() });
      return { ok: true };
    })().then(sendResponse, (err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'GET_STATUS') {
    (async () => {
      const { baseUrl, token, connectedAt } = await getState();
      return { ok: true, connected: Boolean(token), baseUrl, connectedAt };
    })().then(sendResponse, (err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'SET_BASE_URL') {
    (async () => {
      const raw = String(message.baseUrl || '').trim();
      let url: URL;
      try { url = new URL(raw); } catch { return { ok: false, error: 'Enter a valid http(s) URL.' }; }
      if (!/^https?:$/.test(url.protocol)) return { ok: false, error: 'Only http(s) URLs are supported.' };
      const previous = await getState();
      const next = url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, ''));
      await chrome.storage.local.set({ baseUrl: next });
      if (originOf(previous.baseUrl) !== url.origin) await chrome.storage.local.remove(['token', 'connectedAt']);
      return { ok: true, baseUrl: next };
    })().then(sendResponse, (err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'DISCONNECT') {
    chrome.storage.local.remove(['token', 'connectedAt']).then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse(fail(err)),
    );
    return true;
  }

  if (type === 'SYNC_TOKEN') {
    (async () => {
      const { baseUrl } = await getState();
      const origin = originOf(baseUrl);
      const tabs = await chrome.tabs.query({ url: `${origin}/*` });
      for (const tab of tabs) {
        if (!tab.id) continue;
        try {
          const response = await chrome.tabs.sendMessage(tab.id, { type: 'REQUEST_TOKEN' });
          if (response?.token) {
            await chrome.storage.local.set({ token: response.token, connectedAt: new Date().toISOString() });
            return { ok: true, connected: true };
          }
        } catch { /* tab has no bridge (not loaded yet) */ }
      }
      return { ok: true, connected: Boolean((await getState()).token) };
    })().then(sendResponse, (err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'LIST_APPLICATIONS') {
    api<ApplicationSummary[]>('/api/workday/applications?status=pending_review,autofilled')
      .then((items) => sendResponse({ ok: true, items }))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'GET_PAYLOAD') {
    api<ExtensionPayload>(`/api/workday/extension/payload/${encodeURIComponent(String(message.applicationId || ''))}`)
      .then((payload) => sendResponse({ ok: true, payload }))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  if (type === 'REPORT_FILL') {
    api('/api/workday/extension/report', {
      method: 'POST',
      body: JSON.stringify({
        applicationId: message.applicationId,
        filled: Number(message.filled) || 0,
        skipped: Number(message.skipped) || 0,
        url: typeof message.url === 'string' ? message.url : undefined,
      }),
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse(fail(err)));
    return true;
  }

  return false;
});

// Keep the toolbar badge honest: no badge means "nothing filled yet".
chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' });
  chrome.action.setBadgeText({ text: '' });
});

export type { ExtensionPayload };
