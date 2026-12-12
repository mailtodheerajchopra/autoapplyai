(() => {
  // extension/src/shared.ts
  var MIN_ANSWER_CONFIDENCE = 50;

  // extension/src/matcher.ts
  var STOP_WORDS = /* @__PURE__ */ new Set([
    "a",
    "an",
    "the",
    "of",
    "to",
    "in",
    "on",
    "for",
    "and",
    "or",
    "is",
    "are",
    "was",
    "were",
    "do",
    "does",
    "did",
    "you",
    "your",
    "yours",
    "we",
    "our",
    "with",
    "at",
    "as",
    "by",
    "be",
    "been",
    "will",
    "would",
    "have",
    "has",
    "had",
    "this",
    "that",
    "these",
    "those",
    "it",
    "its",
    "from",
    "if",
    "can",
    "could",
    "should",
    "please",
    "enter",
    "select",
    "provide",
    "type",
    "field",
    "required",
    "optional"
  ]);
  function normalize(text) {
    return String(text || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }
  function tokenize(text) {
    return normalize(text).split(" ").filter((t) => t.length > 1 && !STOP_WORDS.has(t));
  }
  function scoreLabel(question, label) {
    const q = normalize(question);
    const l = normalize(label);
    if (!q || !l) return 0;
    if (q === l) return 1;
    if (l.length >= 8 && q.includes(l)) return 0.92;
    if (l.length >= 8 && l.includes(q)) return 0.95;
    const qt = Array.from(new Set(tokenize(question)));
    const lt = Array.from(new Set(tokenize(label)));
    if (!qt.length || !lt.length) return 0;
    const ltSet = new Set(lt);
    const common = qt.filter((t) => ltSet.has(t)).length;
    if (!common) return 0;
    const containment = common / qt.length;
    const coverage = common / lt.length;
    return 0.7 * containment + 0.3 * coverage;
  }
  function yesNoPolarity(answer) {
    const n = normalize(answer);
    if (/^yes\b/.test(n) || /^y\b/.test(n)) return "yes";
    if (/^no\b/.test(n) || /^n\b/.test(n)) return "no";
    return null;
  }
  function matchOption(answer, options) {
    const polarity = yesNoPolarity(answer);
    if (polarity) {
      const exact = options.find((o) => normalize(o) === polarity);
      if (exact) return { option: exact, score: 0.99 };
      const prefixed = options.find((o) => normalize(o).startsWith(polarity + " "));
      if (prefixed) return { option: prefixed, score: 0.9 };
    }
    const at = new Set(tokenize(answer));
    let best = null;
    for (const option of options) {
      const ot = new Set(tokenize(option));
      if (!ot.size) continue;
      let common = 0;
      at.forEach((t) => {
        if (ot.has(t)) common += 1;
      });
      const score = common / Math.max(at.size, ot.size);
      if (!best || score > best.score) best = { option, score };
    }
    return best && best.score > 0 ? best : null;
  }
  var CONTACT_RULES = [
    {
      key: "email",
      patterns: [/\be mail\b/, /\bemail\b/, /\be mail address\b/]
    },
    {
      key: "phone",
      patterns: [/\bphone\b/, /\bmobile\b/, /\bcontact number\b/, /\btelephone\b/],
      excludes: [/\bcountry code\b/, /\bextension\b/]
    },
    {
      key: "postalCode",
      patterns: [/\bpostal code\b/, /\bpostcode\b/, /\bzip\b/, /\bzip code\b/]
    },
    {
      key: "addressLine1",
      patterns: [/\baddress line 1\b/, /\baddress 1\b/, /\bstreet address\b/, /\bhome address\b/, /^address$/],
      excludes: [/\bcity\b/, /\bstate\b/, /\bprovince\b/, /\bpostal\b/, /\bzip\b/, /\bcountry\b/, /\bemail\b/]
    },
    {
      key: "city",
      patterns: [/\bcity\b/, /\btown\b/]
    },
    {
      key: "state",
      patterns: [/\bstate\b/, /\bprovince\b/, /\bregion\b/],
      excludes: [/\bstatement\b/, /\bunited states\b/]
    },
    {
      key: "country",
      patterns: [/\bcountry\b/],
      excludes: [/\bphone\b/, /\bmobile\b/, /\bcode\b/]
    },
    {
      key: "firstName",
      patterns: [/\bfirst name\b/, /\bgiven name\b/, /\bforename\b/]
    },
    {
      key: "lastName",
      patterns: [/\blast name\b/, /\bfamily name\b/, /\bsurname\b/]
    }
  ];
  function contactFieldFor(label) {
    const raw = String(label || "");
    if (raw.includes("?")) return null;
    const n = normalize(label);
    if (!n) return null;
    if (/^(do|does|are|is|will|would|have|has|can|could|should|did|what|why|how|when|where)\b/.test(n)) {
      return null;
    }
    for (const rule of CONTACT_RULES) {
      if (rule.excludes?.some((p) => p.test(n))) continue;
      if (rule.patterns.some((p) => p.test(n))) return rule.key;
    }
    return null;
  }
  var MIN_MATCH = 0.6;
  function bestAnswerFor(field, payload, used) {
    let best = null;
    for (const answer of payload.answers) {
      if (used.has(answer.id)) continue;
      if (!Number.isFinite(answer.confidence) || answer.confidence < MIN_ANSWER_CONFIDENCE) continue;
      const score = scoreLabel(answer.question, field.group || field.label);
      if (!best || score > best.score) best = { answer, score };
    }
    return best && best.score >= MIN_MATCH ? best : null;
  }
  function planFill(payload, fields) {
    const actions = [];
    const manual = [];
    const usedFields = /* @__PURE__ */ new Set();
    const usedAnswers = /* @__PURE__ */ new Set();
    for (const field of fields) {
      if (field.kind === "file") {
        const name = payload.resumeFileName ? `\u201C${payload.resumeFileName}\u201D` : "your CV";
        manual.push(`Attach ${name} to \u201C${field.label || "Resume upload"}\u201D \u2014 browsers do not let extensions set file inputs.`);
        usedFields.add(field.id);
        continue;
      }
      if (field.kind !== "text" && field.kind !== "textarea" && field.kind !== "select") continue;
      const key = contactFieldFor(field.label);
      if (!key) continue;
      const value = payload.contact[key];
      if (!value) continue;
      if (field.kind === "select") {
        const pick = matchOption(value, field.options || []);
        if (!pick || pick.score < 0.5) continue;
        actions.push({
          fieldId: field.id,
          value: pick.option,
          source: "contact",
          confidence: 0.9,
          reason: `From your ApplyMatica contact profile (${key}).`
        });
        usedFields.add(field.id);
        continue;
      }
      actions.push({
        fieldId: field.id,
        value,
        source: "contact",
        confidence: 1,
        reason: `From your ApplyMatica contact profile (${key}).`
      });
      usedFields.add(field.id);
    }
    if (payload.coverLetter) {
      const cover = fields.find(
        (f) => !usedFields.has(f.id) && f.kind === "textarea" && /cover\s*letter/.test(normalize(f.label))
      );
      if (cover) {
        actions.push({
          fieldId: cover.id,
          value: payload.coverLetter,
          source: "cover",
          confidence: 1,
          reason: "Tailored cover letter generated for this role."
        });
        usedFields.add(cover.id);
      }
    }
    for (const field of fields) {
      if (usedFields.has(field.id)) continue;
      if (field.kind === "select") {
        const best = bestAnswerFor(field, payload, usedAnswers);
        if (!best) continue;
        const pick = matchOption(best.answer.answer, field.options || []);
        if (!pick) continue;
        actions.push({
          fieldId: field.id,
          value: pick.option,
          source: "answer",
          confidence: Math.round(best.answer.confidence),
          reason: best.answer.reasoning
        });
        usedFields.add(field.id);
        usedAnswers.add(best.answer.id);
        continue;
      }
      if (field.kind === "radio") {
        const best = bestAnswerFor(field, payload, usedAnswers);
        if (!best) continue;
        const polarity = yesNoPolarity(best.answer.answer);
        const option = normalize(field.option || "");
        if (!polarity || !(option === polarity || option.startsWith(polarity + " "))) continue;
        actions.push({
          fieldId: field.id,
          value: "checked",
          source: "answer",
          confidence: Math.round(best.answer.confidence),
          reason: best.answer.reasoning
        });
        usedFields.add(field.id);
        usedAnswers.add(best.answer.id);
        continue;
      }
      if (field.kind === "text" || field.kind === "textarea") {
        const best = bestAnswerFor(field, payload, usedAnswers);
        if (!best) continue;
        actions.push({
          fieldId: field.id,
          value: best.answer.answer,
          source: "answer",
          confidence: Math.round(best.answer.confidence),
          reason: best.answer.reasoning
        });
        usedFields.add(field.id);
        usedAnswers.add(best.answer.id);
      }
    }
    if (payload.workExperience.length || payload.education.length) {
      manual.push("Work experience and education: repeatable sections are left to you (the values are in the review page).");
    }
    return {
      actions,
      unmatchedQuestions: payload.answers.filter((a) => !usedAnswers.has(a.id)).map((a) => a.question),
      manual
    };
  }

  // extension/src/dom.ts
  var CONTROL_SELECTOR = "input, textarea, select";
  function textOf(el) {
    return (el?.textContent || "").replace(/\s+/g, " ").trim();
  }
  function isVisible(el) {
    if (el.hidden) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  function labelText(el) {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return cleanLabel(aria);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy.split(/\s+/).map((id) => textOf(document.getElementById(id))).filter(Boolean);
      if (parts.length) return cleanLabel(parts.join(" "));
    }
    if (el.id) {
      const explicit = document.querySelector(`label[for="${cssEscape(el.id)}"]`);
      if (explicit) return cleanLabel(textOf(explicit));
    }
    const wrapping = el.closest("label");
    if (wrapping) return cleanLabel(textOf(wrapping));
    const container = el.closest(
      'fieldset, [role="group"], [data-automation-id*="formField"], [data-automation-id*="FormField"]'
    );
    if (container) {
      const label = container.querySelector('legend, label, [data-automation-id*="label"]');
      if (label && label !== el) {
        const text = cleanLabel(textOf(label));
        if (text) return text;
      }
    }
    let prev = el.previousElementSibling;
    while (prev) {
      const text = cleanLabel(textOf(prev));
      if (text && !prev.querySelector(CONTROL_SELECTOR)) return text;
      prev = prev.previousElementSibling;
    }
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return cleanLabel(placeholder);
    return cleanLabel(el.getAttribute("name") || "");
  }
  function cleanLabel(raw) {
    return String(raw || "").replace(/\s+/g, " ").replace(/\s*\*+\s*$/, "").replace(/\s*:\s*$/, "").trim().slice(0, 300);
  }
  function cssEscape(value) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
    return value.replace(/["\\]/g, "\\$&");
  }
  function isSearchBox(el, label) {
    const n = normalize(label);
    if (n === "search" || n === "search jobs" || n === "search by keyword") return true;
    const type = el.type?.toLowerCase();
    if (type === "search") return true;
    const name = normalize(el.getAttribute("name") || "");
    const id = normalize(el.id || "");
    return /(^| )search( |$)/.test(name) || /(^| )search( |$)/.test(id);
  }
  function groupLabelFor(el, option) {
    const container = el.closest(
      'fieldset, [role="radiogroup"], [role="group"], [data-automation-id*="formField"], [data-automation-id*="FormField"]'
    );
    if (!container) return "";
    const legend = container.querySelector("legend");
    if (legend) return cleanLabel(textOf(legend));
    const candidate = Array.from(container.querySelectorAll('label, [data-automation-id*="label"]')).map((n) => cleanLabel(textOf(n))).find((t) => t && t !== option && !/^(yes|no)$/i.test(t));
    return candidate || "";
  }
  function discoverFields() {
    const nodes = Array.from(document.querySelectorAll(CONTROL_SELECTOR));
    const out = [];
    let index = 0;
    for (const el of nodes) {
      const tag = el.tagName.toLowerCase();
      const input = el;
      const type = (input.type || "").toLowerCase();
      if (["hidden", "password", "submit", "button", "image", "reset", "search"].includes(type)) continue;
      if (input.disabled) continue;
      if (tag !== "select" && type !== "file" && !isVisible(el)) continue;
      if (type !== "radio" && type !== "file" && input.readOnly) continue;
      if (type === "checkbox") continue;
      const label = labelText(el);
      if (isSearchBox(el, label)) continue;
      if (type === "file") {
        out.push({
          field: { id: `amf_${index++}`, label: label || "Resume upload", kind: "file" },
          el
        });
        continue;
      }
      if (type === "radio") {
        const option = label || cleanLabel(input.value || "");
        const group = groupLabelFor(el, option);
        out.push({
          field: {
            id: `amf_${index++}`,
            label: group ? `${group} \u2014 ${option}` : option,
            kind: "radio",
            group: group || label,
            option,
            hasValue: !el.closest('[role="radiogroup"], fieldset') ? input.checked : void 0
          },
          el
        });
        continue;
      }
      if (tag === "select") {
        const select = el;
        out.push({
          field: {
            id: `amf_${index++}`,
            label,
            kind: "select",
            options: Array.from(select.options).map((o) => cleanLabel(o.text)).filter(Boolean),
            hasValue: select.value !== "" && select.selectedIndex > 0
          },
          el
        });
        continue;
      }
      const kind = tag === "textarea" ? "textarea" : "text";
      out.push({
        field: {
          id: `amf_${index++}`,
          label,
          kind,
          hasValue: Boolean(el.value?.trim())
        },
        el
      });
    }
    return out;
  }
  function nativeSetValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }
  function setSelectValue(select, wanted) {
    const target = normalize(wanted);
    const options = Array.from(select.options);
    const found = options.find((o) => normalize(o.text) === target) || options.find((o) => normalize(o.text).includes(target)) || options.find((o) => normalize(o.value) === target);
    if (!found) return null;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    if (setter) setter.call(select, found.value);
    else select.value = found.value;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return cleanLabel(found.text);
  }
  function highlight(el, reason) {
    el.style.outline = "2px solid #22c55e";
    el.style.outlineOffset = "1px";
    el.setAttribute("data-applymatica-filled", reason);
    el.setAttribute("title", `ApplyMatica: ${reason}`);
  }
  function collectPlanActions(payload, options) {
    const discovered = discoverFields();
    const plan = planFill(payload, discovered.map((d) => d.field));
    const byId = new Map(discovered.map((d) => [d.field.id, d]));
    const applied = [];
    const skipped = [];
    const undoStack = [];
    for (const action of plan.actions) {
      const target = byId.get(action.fieldId);
      if (!target) continue;
      const { field, el } = target;
      if (field.kind === "text" || field.kind === "textarea") {
        const current = el.value;
        if (current && !options.overwrite && current !== action.value) {
          skipped.push({ label: field.label, reason: "already has a value \u2014 left untouched" });
          continue;
        }
        nativeSetValue(el, action.value);
        highlight(el, action.reason);
        undoStack.push(() => {
          nativeSetValue(el, current);
          el.style.outline = "";
          el.removeAttribute("data-applymatica-filled");
        });
        applied.push({ label: field.label, value: action.value, reason: action.reason });
        continue;
      }
      if (field.kind === "select") {
        const select = el;
        const previous = select.value;
        if (previous && !options.overwrite) {
          skipped.push({ label: field.label, reason: "already selected \u2014 left untouched" });
          continue;
        }
        const selected = setSelectValue(select, action.value);
        if (!selected) {
          skipped.push({ label: field.label, reason: `could not find option \u201C${action.value}\u201D` });
          continue;
        }
        highlight(el, action.reason);
        undoStack.push(() => {
          select.value = previous;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          el.style.outline = "";
        });
        applied.push({ label: field.label, value: selected, reason: action.reason });
        continue;
      }
      if (field.kind === "radio") {
        const radio = el;
        if (radio.checked) {
          skipped.push({ label: field.label, reason: "already selected \u2014 left untouched" });
          continue;
        }
        radio.click();
        highlight(el, action.reason);
        undoStack.push(() => {
          radio.checked = false;
          radio.dispatchEvent(new Event("change", { bubbles: true }));
          el.style.outline = "";
        });
        applied.push({ label: field.label, value: field.option || "Yes/No", reason: action.reason });
      }
    }
    return {
      applied,
      skipped,
      manual: plan.manual,
      unmatchedQuestions: plan.unmatchedQuestions,
      summary: { filled: applied.length, skipped: skipped.length, manual: plan.manual.length },
      undo: () => {
        for (const fn of undoStack.reverse()) {
          try {
            fn();
          } catch {
          }
        }
      }
    };
  }

  // extension/src/content.ts
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "FILL_WORKDAY") return;
    try {
      const result = collectPlanActions(message.payload, { overwrite: Boolean(message.overwrite) });
      renderPanel(result, message.payload);
      chrome.runtime.sendMessage({
        type: "REPORT_FILL",
        applicationId: message.payload.applicationId,
        filled: result.applied.length,
        skipped: result.skipped.length,
        url: location.href
      }).catch(() => {
      });
      sendResponse({ ok: true, ...result.summary });
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  });
  function renderPanel(result, payload) {
    const existing = document.getElementById("applymatica-panel-host");
    if (existing) existing.remove();
    const host = document.createElement("div");
    host.id = "applymatica-panel-host";
    host.style.position = "fixed";
    host.style.bottom = "18px";
    host.style.right = "18px";
    host.style.zIndex = "2147483647";
    const root = host.attachShadow({ mode: "open" });
    const n = result.summary.filled;
    const title = [payload.jobTitle, payload.company].filter(Boolean).join(" \xB7 ");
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
        <div class="title">${escapeHtml(title || "Workday application")}</div>
        <div class="count">Filled <strong>${n}</strong> field${n === 1 ? "" : "s"} \xB7 ${result.summary.skipped} skipped</div>
      </div>
      <div class="warn">
        Review every field and answer. ApplyMatica never clicks Submit \u2014 that is your decision.
      </div>
      ${result.applied.length ? `
        <div class="section">
          <h4>Filled (${result.applied.length})</h4>
          <ul>${result.applied.map((a) => `
            <li><span class="label">${escapeHtml(a.label)}</span>: <span class="value">${escapeHtml(truncate(a.value, 120))}</span></li>
          `).join("")}</ul>
        </div>` : ""}
      ${result.skipped.length ? `
        <div class="section">
          <h4>Left for you (${result.skipped.length})</h4>
          <ul>${result.skipped.map((s) => `<li class="skip"><span class="label">${escapeHtml(s.label)}</span> \u2014 ${escapeHtml(s.reason)}</li>`).join("")}</ul>
        </div>` : ""}
      ${result.manual.length ? `
        <div class="section">
          <h4>Manual steps (${result.manual.length})</h4>
          <ul>${result.manual.map((m) => `<li class="manual">${escapeHtml(m)}</li>`).join("")}</ul>
        </div>` : ""}
      ${result.unmatchedQuestions.length ? `
        <div class="section">
          <h4>Answers not used here (${result.unmatchedQuestions.length})</h4>
          <ul>${result.unmatchedQuestions.map((q) => `<li class="muted">${escapeHtml(truncate(q, 110))}</li>`).join("")}</ul>
        </div>` : ""}
      <div class="actions">
        <button class="primary" id="am-close">Done</button>
        <button id="am-undo">Undo filled values</button>
        <button id="am-copy" title="Copy a diagnostic report to share when a field did not match">Copy report</button>
      </div>
    </div>`;
    root.getElementById("am-close")?.addEventListener("click", () => host.remove());
    root.getElementById("am-undo")?.addEventListener("click", () => {
      result.undo();
      host.remove();
    });
    root.getElementById("am-copy")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const report = {
        extensionVersion: (() => {
          try {
            return chrome.runtime.getManifest().version;
          } catch {
            return "unknown";
          }
        })(),
        host: location.hostname,
        path: location.pathname,
        jobTitle: payload.jobTitle || "",
        company: payload.company || "",
        filled: result.applied.map((a) => ({ label: a.label, value: truncate(a.value, 160) })),
        skipped: result.skipped,
        manual: result.manual,
        unmatchedQuestions: result.unmatchedQuestions
      };
      const ok = await copyText(JSON.stringify(report, null, 2));
      button.textContent = ok ? "Copied" : "Copy failed";
      setTimeout(() => {
        button.textContent = "Copy report";
      }, 2e3);
    });
    document.documentElement.appendChild(host);
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
  function truncate(text, max) {
    const s = String(text || "");
    return s.length > max ? `${s.slice(0, max - 1)}\u2026` : s;
  }
  function escapeHtml(text) {
    return String(text || "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[ch]);
  }
})();
