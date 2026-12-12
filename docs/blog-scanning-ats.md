# Scanning six ATS APIs for free, with zero AI quota

*Published at <https://www.applymatica.com/blog/scanning-ats> — this file is the source
copy; edit here, then port changes to `public/blog/scanning-ats.html`.*

*Engineering notes from building ApplyMatica's job-discovery tier.*

Most job aggregators are either scrapers that break monthly or paid APIs that
cost more than a job seeker's budget. ApplyMatica needed real postings with real
URLs, for $0, and without inventing listings when a company's board is down.

The discovery tier ended up as a two-stage pipeline:

1. **Deterministic board scanning** — public JSON endpoints, no key, no model.
2. **Optional AI enrichment** — only for what the boards could not answer.

This post is about stage 1, because it carries most of the product's honesty
guarantees: every posting has a URL that a human can open.

## The six public endpoints

Large employers publish their own openings for their own careers pages. That
means the data is public, structured, and — unlike scraping HTML — unlikely to
change shape every sprint.

| ATS | Endpoint | Shape |
|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/{token}/jobs` | `{ jobs: [...] }` |
| Lever | `api.lever.co/v0/postings/{token}` | `[...]` |
| Ashby | `api.ashbyhq.com/posting-api/job-board/{token}` | `{ jobs: [...] }` |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/{token}/postings` | `{ content: [...] }` |
| Workable | `apply.workable.com/api/v1/widget/accounts/{token}` | `{ jobs: [...] }` |
| Recruitee | `{token}.recruitee.com/api/offers/` | `{ offers: [...] }` |

Each has its own date semantics, salary shape and description encoding. The
normalizer’s job is to produce one `RawBoardJob` with a stable dedupe key:

```ts
// `ats:token:id` is stable across scans; company+title catches cross-posting.
const dedupeKey = `${ats}:${token}:${externalId}`;
```

## Failure is data, not an exception

Public endpoints throttle, move and disappear. The scanner treats each target as
an independent probe and never fabricates results:

```ts
const res = await getJson(urlFor(ats, target.token), fetchImpl, timeoutMs);
if (res.status === 'not_found') {
  // Wrong token or the company moved ATS — try the next ATS for probes.
  continue;
}
if (res.status === 'error') {
  // Transient failure: record it, never invent jobs, keep scanning others.
  reports.push({ target: target.label, ats, status: 'error', count: 0 });
  break;
}
```

Every request is bounded by `AbortController`:

```ts
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
  const res = await fetchImpl(url, { signal: controller.signal });
  ...
} finally {
  clearTimeout(timer);
}
```

And the scan fans out in parallel. A sequential sweep of nine boards with an
8-second timeout can take 90 seconds; in parallel it costs roughly one slow
request. The shared result map is safe because mutations happen synchronously on
a single-threaded event loop.

Two dedupe passes keep the feed clean:

- exact: `ats:token:id` (same posting seen twice in one scan)
- fuzzy: `company|title` normalised to lowercase alphanumerics (same role
  cross-posted to Lever and Greenhouse)

## Zero-quota filtering and scoring

Only after the board scan do we touch the candidate's CV — and even then, most
of the work is deterministic.

1. **Keyword filter** over title and description (word-boundary matching, so
   "react" does not match "reactive").
2. **Skill-overlap score** using the same normalizer as the AI path:
   matching skills, missing skills, and a 0–100 fit score.
3. **Hard rules**: postings older than 45 days are dropped; the candidate's
   current employer is excluded; country/experience constraints apply.
4. **Optional AI enrichment** for the rationale and the long tail, with a
   timeout-bounded model chain (Gemini → Gemini-lite → Groq → mock).

That ordering matters. If the model quota is exhausted, discovery still returns
real postings — just with a deterministic rationale instead of a generated one.
Users never see an empty feed because a free tier ran out.

## The shared pool: N users, one scan

Identical searches produce identical market scans. The discovery pool keys an
entry on the skills fingerprint plus filters:

```ts
poolKey = hash(skillContext, keywords, sources, location, remoteOnly, minScore)
```

The first user pays for the scan; later users with the same fingerprint are
served from the pool, with their personal freshness, conflict and location rules
applied at serve time. A cron sweep refreshes the most-requested entries with an
incremental 2-day recency window, so new postings keep arriving without a
per-user model call.

This is also where saved-search alerts come from: the sweep diffs the refreshed
postings against the entry's history, dedupes by `company|title`, and only then
notifies.

## What I would do differently

- **Normalize dates defensively.** ATS feeds mix ISO strings, epoch
  milliseconds and "posted 3 days ago". One shared `daysSince` helper with tests
  beat six ad-hoc parsers.
- **Cap detail enrichment.** SmartRecruiters returns descriptions from a second
  endpoint; fetching all of them is slow. Enriching only the top N per company
  keeps a scan under a second while preserving enough text for scoring.
- **Record scan reports.** Returning per-board status (`ok`, `not_found`,
  `error`) turned "why is this company missing?" support questions into a single
  glance at the response.

The whole tier is dependency-free beyond `fetch`, runs on a free Vercel
function, and is covered by fixture-driven tests — including a board that times
out and a board that returns an empty list.

---

*Code: [`server/boards.ts`](https://github.com/mailtodheerajchopra/autoapplyai/blob/main/server/boards.ts) ·
[`server/discovery.ts`](https://github.com/mailtodheerajchopra/autoapplyai/blob/main/server/discovery.ts)*
