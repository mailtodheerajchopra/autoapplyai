# ApplyMatica browser extension (beta)

A small Chrome extension that types the application package you prepared in
ApplyMatica into the employer's Workday form, highlights every field it filled,
and **stops there**. You review the form and press Submit yourself.

> It is a filling assistant, not an auto-applier. No submit clicks, no password
> walls, no file uploads on your behalf.

## Install (unpacked, ~1 minute)

1. Download `applymatica-extension.zip` from the site (landing page →
   **Download for Chrome**); release assets keep a versioned copy.
2. Unzip it somewhere permanent — Chrome loads the folder from disk.
3. Open `chrome://extensions` → enable **Developer mode**.
4. Click **Load unpacked** → select the unzipped folder.
5. Pin **ApplyMatica — Workday autofill** to the toolbar.

Building from source instead:

```bash
npm run extension:build   # esbuild → extension/js/*.js
npm run extension:zip     # → public/applymatica-extension.zip (+ versioned copy)
```

The bundles and the zip are committed, so usually there is nothing to build.
Works in Chrome and other Chromium browsers (Edge, Brave). Firefox support is
not part of this MVP.

## Connect it to your account

1. Open ApplyMatica (`https://www.applymatica.com`) and sign in.
2. Click the extension icon → **Open ApplyMatica to connect** (or **I'm signed
   in — refresh** if the tab is already open).
3. The bridge content script hands the extension the same JWT the site already
   stores in `localStorage`. Nothing is typed into the popup.

The token lives in `chrome.storage.local` and is only ever sent to the
ApplyMatica origin configured under **Settings**. **Disconnect** removes it.

## Fill a Workday application

1. In ApplyMatica, prepare the application (**Autofill / Review** on a job) so a
   package exists in `pending_review`.
2. Open the employer's Workday application page.
3. Click the extension icon → pick the package (the one matching the open
   Workday host is preselected) → **Fill this Workday page**.
4. A panel appears on the page listing what was filled, what was skipped, and
   what you must do manually (CV upload, repeatable work-experience sections).
5. Review/correct the fields, attach your CV, and press Workday's Submit button.

The extension never clicks Submit, Next, or Apply.

### What gets filled

| Area | Filled |
|---|---|
| Legal name, email, phone, address, city, state, postal, country | ✅ |
| Yes/No screening questions (work authorization, sponsorship, relocation) | ✅ |
| Selects (notice period, how-did-you-hear, etc.) when an option matches | ✅ |
| Text/textarea answers prepared and scored ≥ 50 in ApplyMatica | ✅ |
| Tailored cover letter (single cover-letter textarea) | ✅ |
| Resume file input | ❌ browsers forbid it — the panel tells you which file to attach |
| Repeatable work experience / education sections | ❌ left to you (values are on the review page) |
| Checkboxes, passwords, search boxes | ❌ never touched |

Fields that already contain a value are left alone unless you tick
**Overwrite fields that already have a value** in the popup.

## Why this is safe

- **No secrets:** the payload endpoint excludes the credential-vault password
  and the email verification code. Covered by tests.
- **No submit:** the content script contains no click on submit/next/apply.
- **No cross-origin token leak:** only `chrome-extension://` origins get CORS
  headers, auth is a Bearer token (never cookies), and the token is bound to the
  configured ApplyMatica origin.
- **No remote code:** all bundles ship with the extension; MV3 CSP applies.
- **Audit trail:** each fill posts a count-only report, logged as
  `EXTENSION_FILLED_FIELDS` ("prepared", never "submitted").

## Development

```bash
npm run extension:build    # esbuild → extension/js/*.js
npm run extension:icons    # regenerate PNG icons (needs Pillow)
npx vitest run tests/extension-matcher.test.ts tests/extension-api.test.ts
```

**Offline DOM harness.** `extension/dev/workday-mock.html` is a Workday-style
form that loads the real bundled content script with a stubbed
`chrome.runtime`. Use it to verify fills, highlighting, the review panel and the
"never submits" guarantee without a live tenant:

```bash
npm run extension:build
python -m http.server 8000          # repo root
# open http://localhost:8000/extension/dev/workday-mock.html
# then in the console: await window.runAutofill()
```

`window.__submitClicks` must stay `0`. The review panel also has **Copy report**
for sharing unmatched field labels from a real tenant.

- `extension/src/matcher.ts` — pure label/answer matching (unit-tested).
- `extension/src/dom.ts` — DOM discovery, native value setters, undo.
- `extension/src/content.ts` — message handler + shadow-DOM review panel.
- `extension/src/background.ts` — API calls and token storage.
- `extension/src/bridge.ts` — token handoff from the web app.
- `extension/src/popup.ts` — popup UI.

Self-hosting on a different domain? Add the origin to `host_permissions` and
`content_scripts.matches` in `extension/manifest.json`, then set it under
**Settings** in the popup. `localhost:3000` is already allowed for development.

## Known limitations (beta)

- Workday markup varies per tenant; matching is label-based and best-effort.
  The review panel always lists unmatched answers so nothing disappears silently.
- Workday's newer "apply with resume" flow may pre-fill contact fields; enable
  **Overwrite** if you want ApplyMatica's values to win.
- The extension does not run inside cross-origin iframes.
- Chrome Web Store listing is not published yet; load it unpacked for now.
