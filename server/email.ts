/**
 * Email delivery.
 *
 * Real provider: **Resend** (https://resend.com) over its HTTP API — no SDK
 * dependency and serverless-friendly. Configure:
 *
 *   RESEND_API_KEY="re_..."            # required to actually send
 *   EMAIL_FROM="ApplyMatica <noreply@yourdomain.com>"   # optional
 *   EMAIL_NOTIFICATIONS_ENABLED="true" # opt in to non-critical notifications
 *
 * When no provider is configured (local dev / tests) delivery is logged and
 * reported as not-sent. Crucially, callers must NOT expose one-time codes in
 * production responses: if email is misconfigured the user simply does not
 * receive the code (fail closed), rather than the code leaking to the client.
 */

export function emailProviderConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

/** Non-critical notifications (application status, referral events, …). */
export function emailNotificationsEnabled(): boolean {
  return process.env.EMAIL_NOTIFICATIONS_ENABLED === 'true' || emailProviderConfigured();
}

function fromAddress(): string {
  return process.env.EMAIL_FROM || 'ApplyMatica <onboarding@resend.dev>';
}

export interface EmailResult {
  sent: boolean;
  /** True when no provider is configured and delivery was only logged. */
  sandboxed: boolean;
}

export async function sendEmail(to: string, subject: string, text: string, html?: string): Promise<EmailResult> {
  if (!to) return { sent: false, sandboxed: false };

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    // No provider: keep OTP flows usable in dev, but never pretend in tests.
    if (process.env.NODE_ENV !== 'test') {
      console.log(`[email] (no provider configured) to=${to} subject=${subject}`);
    }
    return { sent: false, sandboxed: true };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromAddress(),
        to: [to],
        subject,
        text,
        ...(html ? { html } : {}),
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.warn(`[email] Resend rejected (${res.status}) to=${to}: ${detail.slice(0, 200)}`);
      return { sent: false, sandboxed: false };
    }
    return { sent: true, sandboxed: false };
  } catch (err) {
    console.warn('[email] delivery failed:', err instanceof Error ? err.message : err);
    return { sent: false, sandboxed: false };
  }
}

function codeHtml(heading: string, intro: string, code: string, expiryMinutes: number, footNote: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;padding:24px">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;border:1px solid #e2e8f0">
    <h1 style="margin:0 0 8px;font-size:20px;color:#0f172a">${heading}</h1>
    <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569">${intro}</p>
    <div style="font-size:34px;font-weight:700;letter-spacing:10px;color:#4338ca;background:#eef2ff;border-radius:12px;padding:16px;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,monospace">${code}</div>
    <p style="margin:20px 0 0;font-size:13px;color:#64748b">This code expires in ${expiryMinutes} minutes.</p>
    <p style="margin:8px 0 0;font-size:13px;color:#94a3b8">${footNote}</p>
  </div>
</body></html>`;
}

/** One-time passcode for corporate-email / employment verification. */
export async function sendOtpEmail(to: string, code: string, purpose: string): Promise<EmailResult> {
  const subject = 'Your ApplyMatica verification code';
  const text = `Your ApplyMatica ${purpose} code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email.`;
  const html = codeHtml(
    'Verify your email',
    `Use this code to confirm your ${purpose} on ApplyMatica.`,
    code,
    10,
    'If you did not request this code, ignore this email — no action is needed.'
  );
  return sendEmail(to, subject, text, html);
}

/** Password reset code. */
export async function sendPasswordResetEmail(to: string, code: string, expiryMinutes = 15): Promise<EmailResult> {
  const subject = 'Reset your ApplyMatica password';
  const text = `Your ApplyMatica password reset code is ${code}. It expires in ${expiryMinutes} minutes. If you did not request a reset, you can safely ignore this email — your password will not change.`;
  const html = codeHtml(
    'Reset your password',
    'Use this code to choose a new password for your ApplyMatica account.',
    code,
    expiryMinutes,
    'If you did not request a password reset, ignore this email — your password will not change.'
  );
  return sendEmail(to, subject, text, html);
}
