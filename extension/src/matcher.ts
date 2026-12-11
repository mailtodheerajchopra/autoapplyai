/**
 * Pure planning logic: given the payload prepared in ApplyMatica and the form
 * fields a content script found on the page, decide what to type where.
 *
 * No DOM access here — this module is unit-tested directly, so the risky part
 * (guessing which field is which) is reviewable and regression-proof.
 */
import {
  ExtensionPayload,
  FillAction,
  FillPlan,
  FormField,
  MIN_ANSWER_CONFIDENCE,
} from './shared.js';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are',
  'was', 'were', 'do', 'does', 'did', 'you', 'your', 'yours', 'we', 'our',
  'with', 'at', 'as', 'by', 'be', 'been', 'will', 'would', 'have', 'has',
  'had', 'this', 'that', 'these', 'those', 'it', 'its', 'from', 'if', 'can',
  'could', 'should', 'please', 'enter', 'select', 'provide', 'type', 'field',
  'required', 'optional',
]);

export function normalize(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function tokenize(text: string): string[] {
  return normalize(text)
    .split(' ')
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
}

/**
 * Similarity of a stored question to a field label, 0–1.
 * Containment matters most (the label often adds "Required" or an option).
 */
export function scoreLabel(question: string, label: string): number {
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

export function yesNoPolarity(answer: string): 'yes' | 'no' | null {
  const n = normalize(answer);
  if (/^yes\b/.test(n) || /^y\b/.test(n)) return 'yes';
  if (/^no\b/.test(n) || /^n\b/.test(n)) return 'no';
  return null;
}

/** Pick the option that best represents an answer (Yes/No or a list item). */
export function matchOption(answer: string, options: string[]): { option: string; score: number } | null {
  const polarity = yesNoPolarity(answer);
  if (polarity) {
    const exact = options.find((o) => normalize(o) === polarity);
    if (exact) return { option: exact, score: 0.99 };
    const prefixed = options.find((o) => normalize(o).startsWith(polarity + ' '));
    if (prefixed) return { option: prefixed, score: 0.9 };
  }

  const at = new Set(tokenize(answer));
  let best: { option: string; score: number } | null = null;
  for (const option of options) {
    const ot = new Set(tokenize(option));
    if (!ot.size) continue;
    let common = 0;
    at.forEach((t) => { if (ot.has(t)) common += 1; });
    const score = common / Math.max(at.size, ot.size);
    if (!best || score > best.score) best = { option, score };
  }
  return best && best.score > 0 ? best : null;
}

type ContactKey = keyof ExtensionPayload['contact'];

const CONTACT_RULES: Array<{ key: ContactKey; patterns: RegExp[]; excludes?: RegExp[] }> = [
  {
    key: 'email',
    patterns: [/\be mail\b/, /\bemail\b/, /\be mail address\b/],
  },
  {
    key: 'phone',
    patterns: [/\bphone\b/, /\bmobile\b/, /\bcontact number\b/, /\btelephone\b/],
    excludes: [/\bcountry code\b/, /\bextension\b/],
  },
  {
    key: 'postalCode',
    patterns: [/\bpostal code\b/, /\bpostcode\b/, /\bzip\b/, /\bzip code\b/],
  },
  {
    key: 'addressLine1',
    patterns: [/\baddress line 1\b/, /\baddress 1\b/, /\bstreet address\b/, /\bhome address\b/, /^address$/],
    excludes: [/\bcity\b/, /\bstate\b/, /\bprovince\b/, /\bpostal\b/, /\bzip\b/, /\bcountry\b/, /\bemail\b/],
  },
  {
    key: 'city',
    patterns: [/\bcity\b/, /\btown\b/],
  },
  {
    key: 'state',
    patterns: [/\bstate\b/, /\bprovince\b/, /\bregion\b/],
    excludes: [/\bstatement\b/, /\bunited states\b/],
  },
  {
    key: 'country',
    patterns: [/\bcountry\b/],
    excludes: [/\bphone\b/, /\bmobile\b/, /\bcode\b/],
  },
  {
    key: 'firstName',
    patterns: [/\bfirst name\b/, /\bgiven name\b/, /\bforename\b/],
  },
  {
    key: 'lastName',
    patterns: [/\blast name\b/, /\bfamily name\b/, /\bsurname\b/],
  },
];

/** Which contact field a label refers to, if any. Questions are excluded. */
export function contactFieldFor(label: string): ContactKey | null {
  const raw = String(label || '');
  if (raw.includes('?')) return null;
  const n = normalize(label);
  if (!n) return null;
  // Question-style labels ("Do you require sponsorship to work in this
  // country?") contain contact words but are not contact inputs.
  if (/^(do|does|are|is|will|would|have|has|can|could|should|did|what|why|how|when|where)\b/.test(n)) {
    return null;
  }
  for (const rule of CONTACT_RULES) {
    if (rule.excludes?.some((p) => p.test(n))) continue;
    if (rule.patterns.some((p) => p.test(n))) return rule.key;
  }
  return null;
}

const MIN_MATCH = 0.6;

function bestAnswerFor(field: FormField, payload: ExtensionPayload, used: Set<string>) {
  let best: { answer: ExtensionPayload['answers'][number]; score: number } | null = null;
  for (const answer of payload.answers) {
    if (used.has(answer.id)) continue;
    if (!Number.isFinite(answer.confidence) || answer.confidence < MIN_ANSWER_CONFIDENCE) continue;
    const score = scoreLabel(answer.question, field.group || field.label);
    if (!best || score > best.score) best = { answer, score };
  }
  return best && best.score >= MIN_MATCH ? best : null;
}

/**
 * Build a fill plan. Greedy and deterministic:
 *   1. contact fields (labels are unambiguous)
 *   2. cover letter (one dedicated textarea)
 *   3. stored answers → selects / radios / text fields (best score wins)
 *
 * File inputs are intentionally reported as manual: browsers forbid setting
 * them from script, and attaching the wrong CV would be worse than a prompt.
 */
export function planFill(payload: ExtensionPayload, fields: FormField[]): FillPlan {
  const actions: FillAction[] = [];
  const manual: string[] = [];
  const usedFields = new Set<string>();
  const usedAnswers = new Set<string>();

  // 1) Contact details
  for (const field of fields) {
    if (field.kind === 'file') {
      const name = payload.resumeFileName ? `“${payload.resumeFileName}”` : 'your CV';
      manual.push(`Attach ${name} to “${field.label || 'Resume upload'}” — browsers do not let extensions set file inputs.`);
      usedFields.add(field.id);
      continue;
    }
    if (field.kind !== 'text' && field.kind !== 'textarea' && field.kind !== 'select') continue;
    const key = contactFieldFor(field.label);
    if (!key) continue;
    const value = payload.contact[key];
    if (!value) continue;

    if (field.kind === 'select') {
      const pick = matchOption(value, field.options || []);
      if (!pick || pick.score < 0.5) continue;
      actions.push({
        fieldId: field.id,
        value: pick.option,
        source: 'contact',
        confidence: 0.9,
        reason: `From your ApplyMatica contact profile (${key}).`,
      });
      usedFields.add(field.id);
      continue;
    }

    actions.push({
      fieldId: field.id,
      value,
      source: 'contact',
      confidence: 1,
      reason: `From your ApplyMatica contact profile (${key}).`,
    });
    usedFields.add(field.id);
  }

  // 2) Cover letter
  if (payload.coverLetter) {
    const cover = fields.find(
      (f) => !usedFields.has(f.id) && f.kind === 'textarea' && /cover\s*letter/.test(normalize(f.label)),
    );
    if (cover) {
      actions.push({
        fieldId: cover.id,
        value: payload.coverLetter,
        source: 'cover',
        confidence: 1,
        reason: 'Tailored cover letter generated for this role.',
      });
      usedFields.add(cover.id);
    }
  }

  // 3) Stored questionnaire answers
  for (const field of fields) {
    if (usedFields.has(field.id)) continue;

    if (field.kind === 'select') {
      const best = bestAnswerFor(field, payload, usedAnswers);
      if (!best) continue;
      const pick = matchOption(best.answer.answer, field.options || []);
      if (!pick) continue;
      actions.push({
        fieldId: field.id,
        value: pick.option,
        source: 'answer',
        confidence: Math.round(best.answer.confidence),
        reason: best.answer.reasoning,
      });
      usedFields.add(field.id);
      usedAnswers.add(best.answer.id);
      continue;
    }

    if (field.kind === 'radio') {
      const best = bestAnswerFor(field, payload, usedAnswers);
      if (!best) continue;
      const polarity = yesNoPolarity(best.answer.answer);
      const option = normalize(field.option || '');
      if (!polarity || !(option === polarity || option.startsWith(polarity + ' '))) continue;
      actions.push({
        fieldId: field.id,
        value: 'checked',
        source: 'answer',
        confidence: Math.round(best.answer.confidence),
        reason: best.answer.reasoning,
      });
      usedFields.add(field.id);
      usedAnswers.add(best.answer.id);
      continue;
    }

    if (field.kind === 'text' || field.kind === 'textarea') {
      const best = bestAnswerFor(field, payload, usedAnswers);
      if (!best) continue;
      actions.push({
        fieldId: field.id,
        value: best.answer.answer,
        source: 'answer',
        confidence: Math.round(best.answer.confidence),
        reason: best.answer.reasoning,
      });
      usedFields.add(field.id);
      usedAnswers.add(best.answer.id);
    }
  }

  if (payload.workExperience.length || payload.education.length) {
    manual.push('Work experience and education: repeatable sections are left to you (the values are in the review page).');
  }

  return {
    actions,
    unmatchedQuestions: payload.answers.filter((a) => !usedAnswers.has(a.id)).map((a) => a.question),
    manual,
  };
}
