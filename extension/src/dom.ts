/**
 * DOM glue: discover Workday controls, apply the matcher's plan, highlight
 * what changed and keep an undo stack. Separated from `matcher.ts` so the
 * decision logic stays unit-testable.
 */
import { ExtensionPayload, FillAction, FillPlan, FormField } from './shared.js';
import { normalize, planFill } from './matcher.js';

export interface CollectedResult {
  applied: Array<{ label: string; value: string; reason: string }>;
  skipped: Array<{ label: string; reason: string }>;
  manual: string[];
  unmatchedQuestions: string[];
  summary: { filled: number; skipped: number; manual: number };
  undo: () => void;
}

interface Discovered {
  field: FormField;
  el: HTMLElement;
}

interface ApplyOptions {
  overwrite: boolean;
}

const CONTROL_SELECTOR = 'input, textarea, select';

function textOf(el: Element | null | undefined): string {
  return (el?.textContent || '').replace(/\s+/g, ' ').trim();
}

function isVisible(el: HTMLElement): boolean {
  if ((el as HTMLInputElement).hidden) return false;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function labelText(el: HTMLElement): string {
  const aria = el.getAttribute('aria-label');
  if (aria && aria.trim()) return cleanLabel(aria);

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const parts = labelledBy.split(/\s+/)
      .map((id) => textOf(document.getElementById(id)))
      .filter(Boolean);
    if (parts.length) return cleanLabel(parts.join(' '));
  }

  if (el.id) {
    const explicit = document.querySelector(`label[for="${cssEscape(el.id)}"]`);
    if (explicit) return cleanLabel(textOf(explicit));
  }

  const wrapping = el.closest('label');
  if (wrapping) return cleanLabel(textOf(wrapping));

  const container = el.closest(
    'fieldset, [role="group"], [data-automation-id*="formField"], [data-automation-id*="FormField"]',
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

  const placeholder = el.getAttribute('placeholder');
  if (placeholder) return cleanLabel(placeholder);
  return cleanLabel(el.getAttribute('name') || '');
}

function cleanLabel(raw: string): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/\s*\*+\s*$/, '')
    .replace(/\s*:\s*$/, '')
    .trim()
    .slice(0, 300);
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

function isSearchBox(el: HTMLElement, label: string): boolean {
  const n = normalize(label);
  if (n === 'search' || n === 'search jobs' || n === 'search by keyword') return true;
  const type = (el as HTMLInputElement).type?.toLowerCase();
  if (type === 'search') return true;
  const name = normalize(el.getAttribute('name') || '');
  const id = normalize(el.id || '');
  return /(^| )search( |$)/.test(name) || /(^| )search( |$)/.test(id);
}

function groupLabelFor(el: HTMLElement, option: string): string {
  const container = el.closest(
    'fieldset, [role="radiogroup"], [role="group"], [data-automation-id*="formField"], [data-automation-id*="FormField"]',
  );
  if (!container) return '';
  const legend = container.querySelector('legend');
  if (legend) return cleanLabel(textOf(legend));
  const candidate = Array.from(container.querySelectorAll('label, [data-automation-id*="label"]'))
    .map((n) => cleanLabel(textOf(n)))
    .find((t) => t && t !== option && !/^(yes|no)$/i.test(t));
  return candidate || '';
}

export function discoverFields(): Discovered[] {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(CONTROL_SELECTOR));
  const out: Discovered[] = [];
  let index = 0;

  for (const el of nodes) {
    const tag = el.tagName.toLowerCase();
    const input = el as HTMLInputElement;
    const type = (input.type || '').toLowerCase();

    if (['hidden', 'password', 'submit', 'button', 'image', 'reset', 'search'].includes(type)) continue;
    if (input.disabled) continue;
    if (tag !== 'select' && type !== 'file' && !isVisible(el)) continue;
    if (type !== 'radio' && type !== 'file' && input.readOnly) continue;
    if (type === 'checkbox') continue; // consent/acknowledgement boxes stay the candidate's call

    const label = labelText(el);
    if (isSearchBox(el, label)) continue;

    if (type === 'file') {
      out.push({
        field: { id: `amf_${index++}`, label: label || 'Resume upload', kind: 'file' },
        el,
      });
      continue;
    }

    if (type === 'radio') {
      const option = label || cleanLabel(input.value || '');
      const group = groupLabelFor(el, option);
      out.push({
        field: {
          id: `amf_${index++}`,
          label: group ? `${group} — ${option}` : option,
          kind: 'radio',
          group: group || label,
          option,
          hasValue: !el.closest('[role="radiogroup"], fieldset') ? input.checked : undefined,
        },
        el,
      });
      continue;
    }

    if (tag === 'select') {
      const select = el as HTMLSelectElement;
      out.push({
        field: {
          id: `amf_${index++}`,
          label,
          kind: 'select',
          options: Array.from(select.options).map((o) => cleanLabel(o.text)).filter(Boolean),
          hasValue: select.value !== '' && select.selectedIndex > 0,
        },
        el,
      });
      continue;
    }

    const kind: 'text' | 'textarea' = tag === 'textarea' ? 'textarea' : 'text';
    out.push({
      field: {
        id: `amf_${index++}`,
        label,
        kind,
        hasValue: Boolean((el as HTMLInputElement | HTMLTextAreaElement).value?.trim()),
      },
      el,
    });
  }

  return out;
}

function nativeSetValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
}

function setSelectValue(select: HTMLSelectElement, wanted: string): string | null {
  const target = normalize(wanted);
  const options = Array.from(select.options);
  const found =
    options.find((o) => normalize(o.text) === target) ||
    options.find((o) => normalize(o.text).includes(target)) ||
    options.find((o) => normalize(o.value) === target);
  if (!found) return null;

  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  if (setter) setter.call(select, found.value);
  else select.value = found.value;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return cleanLabel(found.text);
}

function highlight(el: HTMLElement, reason: string): void {
  el.style.outline = '2px solid #22c55e';
  el.style.outlineOffset = '1px';
  el.setAttribute('data-applymatica-filled', reason);
  el.setAttribute('title', `ApplyMatica: ${reason}`);
}

export function collectPlanActions(payload: ExtensionPayload, options: ApplyOptions): CollectedResult {
  const discovered = discoverFields();
  const plan: FillPlan = planFill(payload, discovered.map((d) => d.field));

  const byId = new Map(discovered.map((d) => [d.field.id, d]));
  const applied: CollectedResult['applied'] = [];
  const skipped: CollectedResult['skipped'] = [];
  const undoStack: Array<() => void> = [];

  for (const action of plan.actions) {
    const target = byId.get(action.fieldId);
    if (!target) continue;
    const { field, el } = target;

    if (field.kind === 'text' || field.kind === 'textarea') {
      const current = (el as HTMLInputElement | HTMLTextAreaElement).value;
      if (current && !options.overwrite && current !== action.value) {
        skipped.push({ label: field.label, reason: 'already has a value — left untouched' });
        continue;
      }
      nativeSetValue(el as HTMLInputElement | HTMLTextAreaElement, action.value);
      highlight(el, action.reason);
      undoStack.push(() => {
        nativeSetValue(el as HTMLInputElement | HTMLTextAreaElement, current);
        el.style.outline = '';
        el.removeAttribute('data-applymatica-filled');
      });
      applied.push({ label: field.label, value: action.value, reason: action.reason });
      continue;
    }

    if (field.kind === 'select') {
      const select = el as HTMLSelectElement;
      const previous = select.value;
      if (previous && !options.overwrite) {
        skipped.push({ label: field.label, reason: 'already selected — left untouched' });
        continue;
      }
      const selected = setSelectValue(select, action.value);
      if (!selected) {
        skipped.push({ label: field.label, reason: `could not find option “${action.value}”` });
        continue;
      }
      highlight(el, action.reason);
      undoStack.push(() => {
        select.value = previous;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        el.style.outline = '';
      });
      applied.push({ label: field.label, value: selected, reason: action.reason });
      continue;
    }

    if (field.kind === 'radio') {
      const radio = el as HTMLInputElement;
      if (radio.checked) {
        skipped.push({ label: field.label, reason: 'already selected — left untouched' });
        continue;
      }
      radio.click();
      highlight(el, action.reason);
      undoStack.push(() => {
        radio.checked = false;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
        el.style.outline = '';
      });
      applied.push({ label: field.label, value: field.option || 'Yes/No', reason: action.reason });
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
        try { fn(); } catch { /* best effort */ }
      }
    },
  };
}

export type { FillAction };
