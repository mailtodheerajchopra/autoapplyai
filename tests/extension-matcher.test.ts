import { describe, it, expect } from 'vitest';
import {
  contactFieldFor,
  matchOption,
  normalize,
  planFill,
  scoreLabel,
  yesNoPolarity,
} from '../extension/src/matcher.js';
import { ExtensionPayload, FormField } from '../extension/src/shared.js';

function payload(overrides: Partial<ExtensionPayload> = {}): ExtensionPayload {
  return {
    applicationId: 'app_1',
    jobTitle: 'Senior Full Stack Engineer',
    company: 'Acme',
    portalUrl: 'https://acme.wd1.myworkdayjobs.com/en-US/job/123',
    status: 'pending_review',
    contact: {
      firstName: 'Jordan',
      lastName: 'Rivera',
      email: 'jordan@example.com',
      phone: '+1 (555) 010-2030',
      addressLine1: '1 Main Street',
      city: 'Austin',
      state: 'TX',
      postalCode: '78701',
      country: 'United States',
    },
    workExperience: [],
    education: [],
    answers: [
      {
        id: 'q1',
        question: 'Are you legally authorized to work in the United States?',
        category: 'legal',
        answer: 'Yes — I am authorized to work without sponsorship.',
        reasoning: 'Profile says authorized.',
        confidence: 95,
        isUserReviewed: false,
      },
      {
        id: 'q2',
        question: 'Will you now or in the future require sponsorship for employment visa status?',
        category: 'legal',
        answer: 'No',
        reasoning: 'Profile says no sponsorship required.',
        confidence: 95,
        isUserReviewed: false,
      },
      {
        id: 'q3',
        question: 'Why are you interested in Acme?',
        category: 'behavioral',
        answer: 'I have spent six years building developer tooling and Acme’s platform is the natural next step.',
        reasoning: 'Ties current work to the role.',
        confidence: 88,
        isUserReviewed: false,
      },
      {
        id: 'q4',
        question: 'What are your salary expectations?',
        category: 'compensation',
        answer: '$165,000',
        reasoning: 'Profile expectation.',
        confidence: 80,
        isUserReviewed: false,
      },
    ],
    coverLetter: 'Dear Acme team, I would love to build with you.',
    resumeFileName: 'jordan-rivera-cv.pdf',
    neverSubmits: true,
    ...overrides,
  };
}

describe('label matching', () => {
  it('normalises punctuation and casing', () => {
    expect(normalize('  First   Name: * ')).toBe('first name');
  });

  it('scores exact and contained labels highly', () => {
    expect(scoreLabel('First Name', 'First Name')).toBe(1);
    expect(scoreLabel('Email Address', 'Email Address (required)')).toBeGreaterThan(0.9);
    expect(scoreLabel('Why are you interested in Acme?', 'Tell us why Acme interests you')).toBeGreaterThan(0.3);
    expect(scoreLabel('Phone Number', 'Why are you interested in Acme?')).toBe(0);
  });

  it('maps contact labels without confusing questions', () => {
    expect(contactFieldFor('First Name')).toBe('firstName');
    expect(contactFieldFor('Legal Last Name')).toBe('lastName');
    expect(contactFieldFor('Email Address')).toBe('email');
    expect(contactFieldFor('Mobile Phone')).toBe('phone');
    expect(contactFieldFor('Address Line 1')).toBe('addressLine1');
    expect(contactFieldFor('City')).toBe('city');
    expect(contactFieldFor('State / Province')).toBe('state');
    expect(contactFieldFor('Postal Code')).toBe('postalCode');
    expect(contactFieldFor('Country')).toBe('country');
    // Phone fields mention "country code" — must never be filled as the phone.
    expect(contactFieldFor('Phone Country Code')).toBeNull();
    // Questions are never treated as contact fields.
    expect(contactFieldFor('Do you require sponsorship to work in this country?')).toBeNull();
  });

  it('detects yes/no polarity and matching options', () => {
    expect(yesNoPolarity('Yes — authorized')).toBe('yes');
    expect(yesNoPolarity('No')).toBe('no');
    expect(yesNoPolarity('I am authorized')).toBeNull();
    expect(matchOption('Yes, I am authorized', ['Please select', 'Yes', 'No'])?.option).toBe('Yes');
    expect(matchOption('No', ['Yes', 'No'])?.option).toBe('No');
  });
});

describe('planFill', () => {
  const fields: FormField[] = [
    { id: 'f1', label: 'First Name', kind: 'text' },
    { id: 'f2', label: 'Last Name', kind: 'text' },
    { id: 'f3', label: 'Email Address', kind: 'text' },
    { id: 'f4', label: 'Phone Number', kind: 'text' },
    { id: 'f5', label: 'Address Line 1', kind: 'text' },
    { id: 'f6', label: 'City', kind: 'text' },
    { id: 'f7', label: 'State', kind: 'select', options: ['Select One', 'TX', 'CA'] },
    { id: 'f8', label: 'Postal Code', kind: 'text' },
    { id: 'f9', label: 'Country', kind: 'text' },
    {
      id: 'f10',
      label: 'Are you legally authorized to work in the United States?',
      kind: 'select',
      options: ['Select One', 'Yes', 'No'],
    },
    {
      id: 'f11',
      label: 'Will you now or in the future require sponsorship for employment visa status? — Yes',
      kind: 'radio',
      group: 'Will you now or in the future require sponsorship for employment visa status?',
      option: 'Yes',
    },
    {
      id: 'f12',
      label: 'Will you now or in the future require sponsorship for employment visa status? — No',
      kind: 'radio',
      group: 'Will you now or in the future require sponsorship for employment visa status?',
      option: 'No',
    },
    { id: 'f13', label: 'Why are you interested in Acme?', kind: 'textarea' },
    { id: 'f14', label: 'Cover Letter', kind: 'textarea' },
    { id: 'f15', label: 'Resume/CV', kind: 'file' },
  ];

  it('fills contact fields, yes/no answers, radio choices, cover letter — and never file inputs', () => {
    const plan = planFill(payload(), fields);
    const byField = new Map(plan.actions.map((a) => [a.fieldId, a]));

    expect(byField.get('f1')?.value).toBe('Jordan');
    expect(byField.get('f2')?.value).toBe('Rivera');
    expect(byField.get('f3')?.value).toBe('jordan@example.com');
    expect(byField.get('f4')?.value).toBe('+1 (555) 010-2030');
    expect(byField.get('f5')?.value).toBe('1 Main Street');
    expect(byField.get('f6')?.value).toBe('Austin');
    expect(byField.get('f7')?.value).toBe('TX');
    expect(byField.get('f8')?.value).toBe('78701');
    expect(byField.get('f9')?.value).toBe('United States');

    // Select: Yes/No answer lands on the right option.
    expect(byField.get('f10')?.value).toBe('Yes');

    // Radio: only the "No" option is selected (answer starts with "No").
    expect(byField.get('f12')?.value).toBe('checked');
    expect(byField.get('f11')).toBeUndefined();

    // Behavioural answer and the cover letter both land.
    expect(byField.get('f13')?.value).toContain('developer tooling');
    expect(byField.get('f14')?.value).toBe('Dear Acme team, I would love to build with you.');

    // File input is never in actions; it is a manual step instead.
    expect(byField.get('f15')).toBeUndefined();
    expect(plan.manual.join(' ')).toContain('jordan-rivera-cv.pdf');
  });

  it('reports answers that have no matching field', () => {
    const plan = planFill(payload(), fields);
    expect(plan.unmatchedQuestions).toContain('What are your salary expectations?');
  });

  it('skips low-confidence answers entirely', () => {
    const data = payload({
      answers: [
        {
          id: 'low',
          question: 'Are you legally authorized to work in the United States?',
          category: 'legal',
          answer: 'Yes',
          reasoning: 'Guess.',
          confidence: 20,
          isUserReviewed: false,
        },
      ],
    });
    const plan = planFill(data, [fields[9]]);
    expect(plan.actions).toHaveLength(0);
  });

  it('does not fill anything when the page has no matching labels', () => {
    const plan = planFill(payload(), [
      { id: 'x1', label: 'Search jobs', kind: 'text' },
      { id: 'x2', label: 'Enter promo code', kind: 'text' },
    ]);
    expect(plan.actions).toHaveLength(0);
    expect(plan.unmatchedQuestions.length).toBe(4);
  });
});
