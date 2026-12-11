/**
 * Shared types for the ApplyMatica Chrome extension. The extension is a
 * *filling assistant*: it types your prepared answers into Workday fields and
 * highlights them. It never clicks Submit, never bypasses a password wall and
 * never attaches files on your behalf.
 */

export const DEFAULT_BASE_URL = 'https://www.applymatica.com';

/** Answers below this confidence stay in the review list, not on the form. */
export const MIN_ANSWER_CONFIDENCE = 50;

export interface ExtensionAnswer {
  id: string;
  question: string;
  category: 'legal' | 'technical' | 'behavioral' | 'compensation' | 'diversity' | string;
  answer: string;
  reasoning: string;
  confidence: number;
  isUserReviewed: boolean;
}

export interface ExtensionContact {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface ExtensionPayload {
  applicationId: string;
  jobTitle: string;
  company: string;
  portalUrl: string;
  status: string;
  contact: ExtensionContact;
  workExperience: Array<{
    company: string;
    title: string;
    location: string;
    startDate: string;
    endDate: string;
    isCurrent: boolean;
    bulletPoints: string[];
  }>;
  education: Array<{
    institution: string;
    degree: string;
    fieldOfStudy: string;
    graduationYear: string;
  }>;
  answers: ExtensionAnswer[];
  coverLetter: string;
  resumeFileName?: string;
  /** Always true — a server-side promise, mirrored in the UI. */
  neverSubmits: true;
}

/** A form control discovered by the content script. */
export interface FormField {
  id: string;
  /** Visible label / question text. */
  label: string;
  kind: 'text' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'file';
  /** For <select> and radio groups. */
  options?: string[];
  /** Radio inputs: the group/question label (the label excludes the option). */
  group?: string;
  /** Radio inputs: the option text ("Yes" / "No"). */
  option?: string;
  /** The control already has a value the user typed. */
  hasValue?: boolean;
}

export interface FillAction {
  fieldId: string;
  value: string;
  source: 'contact' | 'answer' | 'cover';
  confidence: number;
  reason: string;
}

export interface FillPlan {
  actions: FillAction[];
  unmatchedQuestions: string[];
  manual: string[];
}

export interface ApplicationSummary {
  id: string;
  jobTitle: string;
  company: string;
  status: string;
  updatedAt: string;
  portalUrl: string;
}
