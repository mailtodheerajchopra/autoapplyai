# Your TODO — do these in one sitting

Everything here needs **your** login or your browser. Code-side work is already
shipped and green (CI passing, 0 annotations). Work top to bottom; each block is
independent.

Time: ~45 minutes total.

---

## A. Resend (email) — ~15 min

This makes verification codes and password-reset emails actually send.

- [ ] **1. Create a Resend account** → https://resend.com (free tier: ~3,000
      emails/month, 100/day).
- [ ] **2. Verify a sending domain** → Resend → *Domains* → *Add Domain* →
      `applymatica.com`. Add the DNS records Resend shows (SPF + DKIM, usually
      `TXT`/`CNAME`) at your domain registrar, then click *Verify*. Wait until
      the status is **Verified** (minutes to a few hours).
      - No domain access yet? You can test by sending only to **your own**
        Resend account email using `onboarding@resend.dev` as the from address.
        That is not usable for real users.
- [ ] **3. Create an API key** → Resend → *API Keys* → *Create* → permission
      **Sending access**. Copy it (starts with `re_`). You will not see it again.
- [ ] **4. Add Vercel environment variables** → Vercel → project → *Settings* →
      *Environment Variables* (scope: Production **and** Preview):

      RESEND_API_KEY = re_xxxxxxxxxxxxxxxx
      EMAIL_FROM     = ApplyMatica <noreply@applymatica.com>

      `EMAIL_FROM` must use the domain you verified in step 2. A mismatch is the
      usual cause of Resend `403 domain not verified`.
- [ ] **5. Redeploy** → *Deployments* → newest → ⋯ → *Redeploy* (env changes do
      not apply to the running build).

### Verify it works

- [ ] Register a throwaway account with a real inbox you can open → the 6-digit
      code should arrive within ~10s. Check **spam** once.
- [ ] Click *Forgot password* → enter that email → code arrives → reset works →
      sign in with the new password.
- [ ] Open the Resend dashboard → *Emails* → confirm status **Delivered** (not
      just *Sent*). A bounce here means a DNS/domain problem, not an app bug.
- [ ] Sanity check the fail-closed path: temporarily remove `RESEND_API_KEY`,
      redeploy, request a code — the API must **not** return the code in the
      response. Put the key back and redeploy.

---

## B. GitHub repo — ~10 min

These make the repo look like a real project when launch traffic arrives.

- [ ] **1. Homepage** → repo → ⚙️ *Settings* → *General* →
      `https://www.applymatica.com`
- [ ] **2. Description** →
      `ApplyMatica — job discovery, application prep, and verified employee referrals. Free & open source.`
- [ ] **3. Topics** (Settings → *Topics*):
      `jobs`, `job-search`, `career`, `workday`, `ats`, `referrals`, `react`,
      `typescript`, `ai`, `supabase`
- [ ] **4. Cut release `v0.1.0`** → *Releases* → *Draft a new release* → tag
      `v0.1.0` → title `v0.1.0 — Workday autofill preview`.
      Attach `applymatica-extension-v0.1.0.zip` — download it first from
      `https://www.applymatica.com/applymatica-extension-v0.1.0.zip`, or use
      `C:\tmp\autoapplyai\public\applymatica-extension-v0.1.0.zip` locally.
      Body: copy the "What it does / What it does not do" section from
      `docs/launch-kit.md`.
- [ ] **5. Close issues `#1` and `#10`** (both shipped) with a one-line
      "Shipped in v0.1.0 — see the release."
- [ ] **6. Pin the repo** on your profile (⋯ → *Pin*).
- [ ] **7. (Optional) Rename** `autoapplyai` → `applymatica` in Settings.
      GitHub keeps redirects, but the extension docs and README links use the old
      name — tell me after you rename and I'll update every link in one commit.

> The `build` vs `test` status-check mismatch is already fixed in code — no
> action needed. Branch protection will find `build` on the next push.

---

## C. Extension on a real Workday tenant — ~10 min

This is the only verification I cannot do from here.

- [ ] **1. Update the extension.** It was rebuilt after your last install.
      - Zip route: re-download `https://www.applymatica.com/applymatica-extension.zip`,
        unzip over the old folder, then `chrome://extensions` → **Reload**.
      - Repo route: `chrome://extensions` → **Reload** on the ApplyMatica card.
      - Confirm the review panel now has a third button: **Copy report**.
- [ ] **2. Prepare one real package** on the site (a real job + a few screening
      answers).
- [ ] **3. Open that employer's Workday form and run the fill.** Check:
      - [ ] name, email, phone, address, city/state/postal/country correct
      - [ ] Yes/No radios selected as answered
      - [ ] select dropdowns show the right option (not blank)
      - [ ] screening textareas + cover letter filled
      - [ ] filled fields highlighted green
      - [ ] a field you typed first was **not** overwritten (overwrite off)
      - [ ] resume upload still empty
      - [ ] **Submit was never clicked**
      - [ ] **Undo** restores the form
- [ ] **4. If anything is wrong:** click **Copy report** and paste it to me.
      Unmatched labels are exactly what I need to extend the matcher.

Known limits (expected, not bugs): repeating work-experience/education rows stay
manual, file uploads are never touched, cross-origin iframes are unsupported.

---

## D. Launch week — only after A + B + C are done

Copy is ready in `docs/launch-kit.md`. Do not skip the extension test first —
Show HN traffic will install it within minutes.

- [ ] **1. Show HN** — weekday, ~9:00 ET. Title/body are in `docs/launch-kit.md`
      §1. Reply to every comment for the first 4 hours.
- [ ] **2. Reddit** — r/jobs + r/cscareerquestions, ~2h after HN (§2).
- [ ] **3. LinkedIn + X** — next day (§3, §5).
- [ ] **4. Product Hunt** — wait until the extension is in the Chrome Web Store;
      unpacked installs convert badly (§4).
- [ ] **5. Google Search Console** — re-submit `https://www.applymatica.com/sitemap.xml`
      and check for indexing errors after the redeploy.

---

## E. Optional, when you have a moment

- [ ] **Chrome Web Store** developer account ($5 one-time) → submit the zip from
      `public/applymatica-extension-v0.1.0.zip`. Listing copy: `docs/extension.md`
      + launch kit §4. This is what unlocks Product Hunt.
- [ ] **Resend domain warm-up**: if you plan to email more than ~100/day, raise
      the limit gradually rather than blasting on day one.
- [ ] **Vercel analytics** — open the dashboard after launch day and check for
      5xx on `/api/*`; the discovery pool makes most traffic cheap.

---

## What I'm doing while you work through this

Week 3 distribution work: social preview metadata + card, a published blog page
for the ATS engineering post, and cleaning the stale screenshot out of the
README. Nothing here blocks you.
