# Launch kit (drafts)

Copy as-is or trim. The through-line everywhere: **honest, free, no auto-apply
theatre.** Never claim we submit applications, log into portals behind a
password wall, or read employer statuses.

---

## 1. Show HN

**Title:** Show HN: ApplyMatica – job discovery and Workday prep, no auto-apply

**Body:**

I got tired of retyping the same 40 fields into Workday, and of tools that
promise "one-click apply" and then quietly submit garbage. So I built the
opposite: a free, open-source job-search tool that prepares applications and
stops at the Submit button.

What it does:

- Scans public career boards (Greenhouse, Lever, Ashby, SmartRecruiters,
  Workable, Recruitee) — real postings, real links, no AI-invented jobs.
- Scores each posting against your CV with matching/missing skills and a
  plain-English rationale. Drops postings older than 45 days and blocks your
  current employer.
- Drafts Workday screening answers and a cover letter, with a confidence and a
  reason for each answer.
- A small Chrome extension fills those answers into the actual Workday form,
  highlights each field, and leaves Submit to you.

What it deliberately does not do: submit applications, store your Workday
password, or fake a confirmation code. The tracker uses self-reported status.

Stack: React + Express on Vercel, Supabase for durable state, Gemini free tier
with Groq fallback and a mock path, so the free tier survives quota exhaustion.
The extension is plain MV3 + esbuild; the matcher is unit-tested without a DOM.

Feedback I'd love: which Workday tenants break the label matching, and whether
the "review every field" panel is enough friction or still too much.

Repo: https://github.com/mailtodheerajchopra/autoapplyai

---

## 2. Reddit — r/jobs / r/cscareerquestions

**Title:** I built a free job-search tool that deliberately doesn't auto-apply

Most "auto-apply" tools optimize for volume and get people blacklisted. I took
the boring approach: discover real openings, score them honestly, prepare the
Workday answers and cover letter, then hand you a form that is 80% filled and
ask you to review and submit.

- Real board APIs only (Greenhouse, Lever, Ashby, SmartRecruiters, Workable,
  Recruitee); no invented listings.
- 45-day freshness rule, current-employer conflict shield, explainable scoring.
- Chrome extension fills Workday fields; it never clicks Submit or touches your
  password.
- Free and open source. No paywall, no "credits".

Happy to answer questions about the board scanning, the answer-matching logic,
or why I think auto-submit is a bad default.

---

## 3. LinkedIn

I shipped ApplyMatica: a free, open-source job-search workspace.

It discovers real openings from public career boards, explains the fit against
your CV, and prepares the Workday application — including screening answers and
a tailored cover letter — for your review.

The part I'm proudest of is what it refuses to do: it never submits for you,
never stores your Workday password, and never invents a confirmation code.

If you're job hunting (or know someone who is), it's free:
https://www.applymatica.com

#jobsearch #opensource #hiring #workday #buildinpublic

---

## 4. Product Hunt

**Tagline:** Prepare Workday applications in seconds — you still press Submit.

**Description:**

ApplyMatica is a free, open-source job-search workspace. It scans public
company career boards, scores each role against your CV with an explainable
rationale, and prepares the Workday application package: contact details,
screening answers with confidence scores, and a tailored cover letter.

A Chrome extension fills those answers into the real Workday form and highlights
every field. You review, attach your CV, and submit. No auto-apply, no fake
receipts, no password vault for employer portals.

**First comment:** Why we don't auto-submit: volume-optimized auto-appliers
produce low-quality applications and can get accounts flagged. Preparation is
the repetitive part; judgment should stay human. Ask me anything about scanning
six ATS APIs on a zero-dollar quota.

---

## 5. X / Threads thread

1. Job search tip: the repetitive part isn't deciding to apply, it's retyping
   the same 40 Workday fields. I built a free tool that prepares the form and
   stops before Submit.
2. It scans real career boards — Greenhouse, Lever, Ashby, SmartRecruiters,
   Workable, Recruitee — not AI-generated listings. Every job has a real URL.
3. Every match shows matching + missing skills and a rationale. Postings >45
   days old and your current employer are excluded by default.
4. A Chrome extension fills the Workday answers you approved, highlights each
   field, and reminds you what to attach. It never clicks Submit.
5. Free, open source, no credits: https://www.applymatica.com

---

## 6. Sequencing checklist

1. Publish the extension folder as a GitHub release asset (`applymatica-extension-v0.1.0.zip`).
2. Update the repo homepage/description/topics, cut `v0.1.0`, close shipped issues.
3. Post Show HN on a weekday morning (US Eastern), then Reddit ~2h later.
4. Reply to every comment for the first 4 hours; log recurring feedback as issues.
5. LinkedIn + X the next day; Product Hunt once the extension is in the Chrome
   Web Store (unpacked installs convert poorly from PH traffic).

## 7. Claims checklist (keep the copy honest)

- ✅ "prepares", "fills", "drafts", "highlights", "you review and submit"
- ✅ "scans public career boards", "real postings and links"
- ❌ "applies for you", "auto-applies", "submits while you sleep"
- ❌ "tracks your application status automatically" (status is self-reported)
- ❌ "guaranteed interviews", any conversion percentage we cannot measure
