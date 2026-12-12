/**
 * Dev harness for the extension content script. Loaded by workday-mock.html
 * before ../js/content.js so the bundled script finds a chrome.runtime stub.
 *
 * Manual QA:
 *   1. npm run extension:build
 *   2. python -m http.server 8000   (from the repo root)
 *   3. open http://localhost:8000/extension/dev/workday-mock.html
 *   4. window.runAutofill()         (or click the "Run autofill" console call)
 *
 * Automated QA uses the same page through the in-app browser:
 *   window.runAutofill({ overwrite: false }) then inspect fields + panel.
 */
window.__sent = [];
window.__submitClicks = 0;
window.__fillResponse = null;

document.getElementById('submit').addEventListener('click', () => {
  window.__submitClicks += 1;
});

const listeners = [];

window.chrome = window.chrome || {};
window.chrome.runtime = {
  onMessage: {
    addListener(fn) { listeners.push(fn); },
  },
  sendMessage(message) {
    window.__sent.push(message);
    return Promise.resolve({ ok: true });
  },
  getManifest() { return { version: '0.1.0-dev' }; },
};

function samplePayload() {
  return {
    applicationId: 'app_harness',
    jobTitle: 'Senior Full Stack Engineer',
    company: 'Acme',
    portalUrl: 'https://acme.wd1.myworkdayjobs.com/en-US/job/123',
    status: 'pending_review',
    contact: {
      firstName: 'Jordan',
      lastName: 'Rivera',
      email: 'jordan.rivera@example.com',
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
        reasoning: 'Profile says authorized to work.',
        confidence: 95,
        isUserReviewed: false,
      },
      {
        id: 'q2',
        question: 'Will you now or in the future require sponsorship for employment visa status?',
        category: 'legal',
        answer: 'No',
        reasoning: 'Profile says no sponsorship is required.',
        confidence: 95,
        isUserReviewed: false,
      },
      {
        id: 'q3',
        question: 'What is your notice period?',
        category: 'technical',
        answer: '2 weeks',
        reasoning: 'Profile notice period is 14 days.',
        confidence: 90,
        isUserReviewed: false,
      },
      {
        id: 'q4',
        question: 'Why are you interested in Acme?',
        category: 'behavioral',
        answer: 'I have spent six years building developer tooling, and Acme’s platform is the natural next step.',
        reasoning: 'Connects current work to the role.',
        confidence: 88,
        isUserReviewed: false,
      },
      {
        id: 'q5',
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
  };
}

window.runAutofill = function runAutofill(options = {}) {
  const payload = options.payload || samplePayload();
  return new Promise((resolve) => {
    const listener = listeners[0];
    if (!listener) {
      resolve({ ok: false, error: 'content script not loaded' });
      return;
    }
    const done = (response) => {
      window.__fillResponse = response;
      resolve(response);
    };
    listener(
      { type: 'FILL_WORKDAY', payload, overwrite: Boolean(options.overwrite) },
      {},
      done,
    );
  });
};
