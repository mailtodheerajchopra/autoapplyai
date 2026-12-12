# ApplyMatica — Action Plan (Week 1)

Short tracker. The goal: make the product **honest, presentable, and shareable** before any launch push.
This file is the single source of truth — tick items as they ship.

> The older `plan.md` stays untouched: it is the product transformation contract. This is the go-to-market/ship tracker.

---

## Week 1 — "Stop the bleeding" (target: 2–3 days)

### P0 — Trust (nothing else matters until this is done)
- [x] **Honest submit flow.** `POST /workday/submit` no longer fabricates a Workday receipt.
      It records a **self-reported application** with an `APP-…` reference and says so in the UI.
- [x] **Honest status sync.** `POST /workday/sync-status` stops auto-advancing a fake progression.
      Status is **user-reported** (candidate updates it from the tracker).
- [x] **Remove "Auto-Apply" claims** from UI copy that we cannot back (README/landing/footer/modal).
- [x] **Disable demo auto-login.** No more silent login as "Alex Chen / HyperScale Cloud Tech".
      Demo becomes an explicit "Explore the demo" button.

### P0 — First impression
- [x] **Public landing page at `/`** (hero, 3-step how-it-works, features, honest "what we don't do").
- [x] **Sign up / Sign in CTA** opens the auth modal; demo CTA is labelled *Demo*.
- [x] **Brand consistency:** one name everywhere — `ApplyMatica` (title tag, footer, metadata).
- [x] **Remove dev artifact** "Free Hosting Guide (Vercel & Render)" from the public footer.
- [x] **Better empty state** for zero discovery results (explain filters + next step).

### P0 — Distribution surface (GitHub) — *manual, needs your login*
- [ ] Set repo **Homepage** → `https://www.applymatica.com`
- [ ] Set **Description** → `ApplyMatica — job discovery, application prep, and verified employee referrals. Free & open source.`
- [ ] Add **Topics**: `jobs`, `job-search`, `career`, `workday`, `ats`, `referrals`, `react`, `typescript`, `ai`, `supabase`
- [ ] Rename repo `autoapplyai` → `applymatica` (keeps redirects)
- [ ] Add a **Release** `v0.1.0` with short notes
- [ ] Close the 2 issues already shipped (#1 mobile nav, #10 boards adapter)
- [ ] Pin the repo; add a 60s demo GIF/screenshot set to the README

---

## Week 2 — "Make it real"
- [x] Real email provider (Resend free tier): corporate-email OTP + password reset (#11)
- [x] Saved searches + daily email alerts (cron already exists)
- [x] Per-IP rate limiting on auth routes (#6)
- [x] E2E smoke tests (auth + upload + discovery) (#3, #4)

## Week 3 — "Make it spread"
- [x] Chrome extension MVP: autofill Workday fields with generated answers (human review) — `extension/`, `docs/extension.md`
- [ ] Launch: Show HN, r/jobs, r/cscareerquestions, Product Hunt, LinkedIn — drafts in `docs/launch-kit.md`
- [x] Engineering post: "Scanning 6 ATS APIs for free, with zero AI quota" — draft in `docs/blog-scanning-ats.md`, published at `/blog/scanning-ats`

---

## Definition of done for Week 1
1. A stranger opens the site and understands the product in 5 seconds, with **no fake data and no fake login**.
2. No UI or README text claims we submit applications for the user.
3. `npm run lint && npm test && npm run build` are green.
4. GitHub repo has homepage, description, topics, and a release.

---

## Manual steps (need your GitHub/Vercel login)
1. Push this commit: `cd C:/tmp/autoapplyai && git push origin main`
2. Close issues #1 and #10, apply the GitHub metadata above, cut `v0.1.0`.
3. Redeploy on Vercel (or let the push trigger it).
4. Verify `/` on the live domain and re-run the Google Search Console check.
5. Optional: set `ENABLE_DEMO_AUTH=true` in Vercel to show the explicit "Explore the demo" button.
   Without it the landing page simply omits the demo CTA (anonymous visitors still get the landing page).
6. Extension: `chrome://extensions` → Developer mode → **Load unpacked** → `extension/`, then test on a real Workday tenant (`docs/extension.md`). The landing page hosts `public/applymatica-extension.zip`.
7. Extension distribution: `npm run extension:zip` refreshes the hosted stable zip plus a versioned copy; bump the version in `extension/manifest.json` when releasing. Attach the versioned zip to the `v0.1.0` GitHub release and publish to the Chrome Web Store once you have a developer account.

## Notes
- Workday submission stays **out of scope** until a real browser worker exists. Honesty beats a fake receipt.
- Every completed item gets a commit line in the log below.

## Log
- 2026-12-10: plan created.
- 2026-12-10: Week 1 code items done — honest submit (`APP-` refs, no fake 200 OK), user-reported status, demo auto-login removed, landing page added, brand unified to ApplyMatica, empty state rewritten. `lint` ✅ · `test` 142 passed / 2 skipped ✅ · `build` ✅.
- 2026-12-10: Week 2 started — real Resend email provider (`server/email.ts`), corporate-email OTP now emailed, full password-reset flow (`/auth/forgot-password` + `/auth/reset-password`, single-use 15-min codes, no account enumeration) with UI in the auth modal, and per-IP rate limiting on login/register/forgot/reset (`trust proxy` enabled). `lint` ✅ · `test` 148 passed / 2 skipped ✅ · `build` ✅.
- 2026-12-10: Saved searches + daily alerts — `saved_searches` store + CRUD (`/api/saved-searches`), "Save search" UI in discovery, and the cron sweeper now emails/notifies owners of genuinely new postings per saved search (deduped by company+title). `lint` ✅ · `test` 153 passed / 2 skipped ✅ · `build` ✅.
- 2026-12-11: Week 2 complete — E2E smoke test (`tests/e2e-smoke.test.ts`) drives the real HTTP surface as a brand-new user: register → upload CV → discovery (202 + poll) → jobs land → save search → forgot/reset password → re-login, plus a CV-gate 400 case. `lint` ✅ · `test` 155 passed / 2 skipped (157 total) ✅ · `build` ✅.
- 2026-12-11: Week 3 extension MVP — Manifest V3 Chrome extension (`extension/`) fills a prepared Workday package (contact fields, Yes/No + select answers, cover letter), highlights every field, and shows a shadow-DOM review panel with Undo. It never clicks Submit, never sets file inputs, and skips values you already typed unless you opt in. New extension API (`/api/workday/applications`, `/extension/payload/:id` with secrets stripped, `/extension/report`), CORS limited to `chrome-extension://` origins, token bridge from the web app, esbuild pipeline, icons, and 14 new tests. Launch kit (`docs/launch-kit.md`) and ATS-scanning blog draft (`docs/blog-scanning-ats.md`) added. The landing page now has a download/install section and the site hosts `public/applymatica-extension-v0.1.0.zip`, so the extension can be installed without a Web Store listing. `lint` ✅ · `test` 169 passed / 2 skipped (171 total) ✅ · `build` ✅.
- 2026-12-12: Extension QA — offline Workday harness (`extension/dev/workday-mock.html` + `workday-mock.js`) loads the real bundled content script against a Workday-style form with a stubbed `chrome.runtime`. Verified in Chromium: 13 filled / 1 skipped with overwrite off (prefilled address preserved), 14 filled / 0 skipped with overwrite on, Yes/No radios + selects + cover letter correct, file input untouched, Undo restores every field and removes the panel, `window.__submitClicks === 0`, `REPORT_FILL` sent. Added a **Copy report** button to the review panel for sharing unmatched labels from a real tenant. `lint` ✅ · `test` 169 passed / 2 skipped (171 total) ✅ · `build` ✅.
- 2026-12-12: Week 3 distribution surface — the engineering post is now published at `/blog/scanning-ats` as a standalone static page (canonical URL, Article `og:` tags, sitemap entry, footer link) instead of living only in `docs/`. Added a 1200×630 social preview card (`public/og-applymatica.png`) plus `og:image`/`twitter:*`/`og:url` metadata so launch links render a real card. Replaced the stale README screenshot (it still said "AutoApply AI" and claimed account creation/auto-prepare) with the brand card. CI job renamed `test` → `build` to match the branch-protection required check. Your one-sitting checklist lives in `TODO.md` (Resend, GitHub metadata, real-tenant test). `lint` ✅ · `test` 169 passed / 2 skipped (171 total) ✅ · `build` ✅.
- 2026-12-12: Discovery/flow bug fixes from real-tenant feedback — (1) **relevance**: board scans now go through `selectBoardJobsForProfile()` (title must match the role family, or ≥2 of the candidate's skills; ranked by fit, capped at 60) instead of storing every posting from every default board, so sales/accounting noise no longer passes the match floor; explicit search keywords match as phrases. (2) **location**: `remoteOnly` is now enforced on fresh and pooled runs, a bare "Remote"/"Anywhere" market is treated as unspecified (no fake market, no wrong-country guard), and result counts (`rawJobsScanned`, `locationJobsFiltered`, `remoteJobsFiltered`) explain what was dropped. (3) **resume re-prompt**: CV parsing extracts `location`, the upload route adopts it only when the profile has none, and the profile page shows a compact "CV on file — upload new CV" row instead of the full dropzone. Discovery UI adds a market placeholder, Remote-only toggle, last-scan summary bar and a reasoned empty state. `lint` ✅ · `test` 179 passed / 2 skipped (181 total) ✅ · `build` ✅.

## Configuration (Week 2)
Set these on Vercel to enable real email delivery:
- `RESEND_API_KEY` — from resend.com (free tier).
- `EMAIL_FROM` — e.g. `ApplyMatica <noreply@yourdomain.com>` (verify the domain at Resend first).
Without them, OTPs/codes are logged in dev and never sent in production (fail closed; codes are never returned in prod responses).
