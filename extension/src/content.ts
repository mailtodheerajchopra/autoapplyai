/**
 * Content script for Workday pages (myworkdayjobs.com / workday.com).
 *
 * It discovers form controls, asks the pure matcher what to type, applies the
 * values with native setters (so Workday's React handlers notice), highlights
 * every filled field, and shows a review panel with an Undo button.
 *
 * Hard rules, verified by the absence of any submit click in this file:
 *   • never click a Submit / Apply / Next button
 *   • never touch password fields or file inputs
 *   • never overwrite a value the candidate already typed unless they opt in
 */
import { collectPlanActions } from './dom.js';

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'FILL_WORKDAY') return;
  try {
    const result = collectPlanActions(message.payload, { overwrite: Boolean(message.overwrite) });
    renderPanel(result, message.payload);
    chrome.runtime.sendMessage({
      type: 'REPORT_FILL',
      applicationId: message.payload.applicationId,
      filled: result.applied.length,
      skipped: result.skipped.length,
      url: location.href,
    }).catch(() => { /* popup may be closed */ });
    sendResponse({ ok: true, ...result.summary });
  } catch (err) {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
  return true;
});

interface PanelResult {
  applied: Array<{ label: string; value: string; reason: string }>;
  skipped: Array<{ label: string; reason: string }>;
  manual: string[];
  unmatchedQuestions: string[];
  summary: { filled: number; skipped: number; manual: number };
  undo: () => void;
}

function renderPanel(result: PanelResult, payload: { jobTitle?: string; company?: string }) {
  const existing = document.getElementById('applymatica-panel-host');
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = 'applymatica-panel-host';
  host.style.position = 'fixed';
  host.style.bottom = '18px';
  host.style.right = '18px';
  host.style.zIndex = '2147483647';

  const root = host.attachShadow({ mode: 'open' });
  const n = result.summary.filled;
  const title = [payload.jobTitle, payload.company].filter(Boolean).join(' · ');

  root.innerHTML = `
    <style>
      :host { all: initial; }
      .card {
        font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        width: 340px; max-height: 70vh; overflow: auto;
        background: #0f172a; color: #e2e8f0;
        border: 1px solid #334155; border-radius: 12px;
        box-shadow: 0 12px 40px rgba(0,0,0,.45);
      }
      .head { padding: 12px 14px 10px; border-bottom: 1px solid #1e293b; }
      .brand { font-weight: 700; font-size: 12px; letter-spacing: .06em; text-transform: uppercase; color: #818cf8; }
      .title { margin-top: 2px; font-weight: 600; color: #f8fafc; font-size: 13px; }
      .count { margin-top: 4px; color: #94a3b8; font-size: 12px; }
      .warn { margin: 10px 14px; padding: 8px 10px; border-radius: 8px; background: #422006; border: 1px solid #854d0e; color: #fde68a; font-size: 12px; }
      .section { padding: 8px 14px 0; }
      .section h4 { margin: 6px 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: #94a3b8; }
      ul { margin: 0; padding: 0; list-style: none; }
      li { padding: 3px 0; border-bottom: 1px dashed #1e293b; font-size: 12px; }
      li:last-child { border-bottom: 0; }
      .label { color: #cbd5e1; font-weight: 600; }
      .value { color: #86efac; word-break: break-word; }
      .skip { color: #fca5a5; }
      .manual { color: #fcd34d; }
      .actions { display: flex; gap: 8px; padding: 12px 14px 14px; }
      button { font: inherit; cursor: pointer; border-radius: 8px; padding: 7px 12px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; }
      button:hover { background: #273449; }
      button.primary { background: #4f46e5; border-color: #4f46e5; color: #fff; }
      button.primary:hover { background: #4338ca; }
      .muted { color: #94a3b8; }
      .hidden { display: none; }
    </style>
    <div class="card" role="dialog" aria-label="ApplyMatica autofill review">
      <div class="head">
        <div class="brand">ApplyMatica</div>
        <div class="title">${escapeHtml(title || 'Workday application')}</div>
        <div class="count">Filled <strong>${n}</strong> field${n === 1 ? '' : 's'} · ${result.summary.skipped} skipped</div>
      </div>
      <div class="warn">
        Review every field and answer. ApplyMatica never clicks Submit — that is your decision.
      </div>
      ${result.applied.length ? `
        <div class="section">
          <h4>Filled (${result.applied.length})</h4>
          <ul>${result.applied.map((a) => `
            <li><span class="label">${escapeHtml(a.label)}</span>: <span class="value">${escapeHtml(truncate(a.value, 120))}</span></li>
          `).join('')}</ul>
        </div>` : ''}
      ${result.skipped.length ? `
        <div class="section">
          <h4>Left for you (${result.skipped.length})</h4>
          <ul>${result.skipped.map((s) => `<li class="skip"><span class="label">${escapeHtml(s.label)}</span> — ${escapeHtml(s.reason)}</li>`).join('')}</ul>
        </div>` : ''}
      ${result.manual.length ? `
        <div class="section">
          <h4>Manual steps (${result.manual.length})</h4>
          <ul>${result.manual.map((m) => `<li class="manual">${escapeHtml(m)}</li>`).join('')}</ul>
        </div>` : ''}
      ${result.unmatchedQuestions.length ? `
        <div class="section">
          <h4>Answers not used here (${result.unmatchedQuestions.length})</h4>
          <ul>${result.unmatchedQuestions.map((q) => `<li class="muted">${escapeHtml(truncate(q, 110))}</li>`).join('')}</ul>
        </div>` : ''}
      <div class="actions">
        <button class="primary" id="am-close">Done</button>
        <button id="am-undo">Undo filled values</button>
        <button id="am-copy" title="Copy a diagnostic report to share when a field did not match">Copy report</button>
      </div>
    </div>`;

  root.getElementById('am-close')?.addEventListener('click', () => host.remove());
  root.getElementById('am-undo')?.addEventListener('click', () => {
    result.undo();
    host.remove();
  });
  root.getElementById('am-copy')?.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const report = {
      extensionVersion: (() => {
        try { return chrome.runtime.getManifest().version; } catch { return 'unknown'; }
      })(),
      host: location.hostname,
      path: location.pathname,
      jobTitle: payload.jobTitle || '',
      company: payload.company || '',
      filled: result.applied.map((a) => ({ label: a.label, value: truncate(a.value, 160) })),
      skipped: result.skipped,
      manual: result.manual,
      unmatchedQuestions: result.unmatchedQuestions,
    };
    const ok = await copyText(JSON.stringify(report, null, 2));
    button.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.textContent = 'Copy report'; }, 2000);
  });

  document.documentElement.appendChild(host);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through to execCommand */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function truncate(text: string, max: number): string {
  const s = String(text || '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function escapeHtml(text: string): string {
  return String(text || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch] as string));
}
