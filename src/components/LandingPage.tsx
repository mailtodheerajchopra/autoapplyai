import React from 'react';
import {
  ArrowRight,
  Briefcase,
  CheckCircle2,
  Chrome,
  Download,
  FileText,
  Lock,
  Puzzle,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  XCircle,
} from 'lucide-react';

interface LandingPageProps {
  onOpenAuth: () => void;
  onTryDemo: () => void;
  demoAvailable: boolean;
}

const steps = [
  {
    icon: FileText,
    title: '1. Add your CV',
    body: 'Upload a PDF, DOCX, MD or TXT file. We extract your skills, experience and current employer — and keep the keywords private in the UI.',
  },
  {
    icon: Search,
    title: '2. Discover real openings',
    body: 'We scan public company career boards (Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee). Real postings, no invented links.',
  },
  {
    icon: Briefcase,
    title: '3. Prepare, review, apply',
    body: 'Get a scored shortlist, a prepared Workday application package and AI-drafted answers. You review everything and submit yourself.',
  },
];

const features = [
  {
    icon: ShieldCheck,
    title: 'Conflict shield',
    body: 'Your current or last employer is automatically excluded. Add competitors and past employers to the blocklist.',
  },
  {
    icon: Sparkles,
    title: 'Explainable matching',
    body: 'Every posting shows a 0–100 fit score, matching and missing skills, and a plain-English rationale.',
  },
  {
    icon: Users,
    title: 'Verified referrals',
    body: 'Employees verify their work email, then share real openings and refer candidates from inside their company.',
  },
  {
    icon: Lock,
    title: 'Fresher by design',
    body: 'Postings older than 45 days are dropped. Country and experience rules stop cross-region or seniority-mismatched roles.',
  },
  {
    icon: Chrome,
    title: 'Workday autofill (beta)',
    body: 'A Chrome extension fills the fields you prepared, highlights every one, and leaves the Submit button to you.',
  },
  {
    icon: Briefcase,
    title: 'Application tracker',
    body: 'One place for every opening, prepared package and self-reported status — with a full audit trail.',
  },
  {
    icon: CheckCircle2,
    title: 'Free and open source',
    body: 'No paywalls, no credits, no card. The code is Apache-2.0 and runs on free tiers.',
  },
  {
    icon: Lock,
    title: 'Yours to self-host',
    body: 'Bring your own Supabase and AI keys. Deploy on Vercel’s free tier; your data stays in your project.',
  },
];

export const LandingPage: React.FC<LandingPageProps> = ({ onOpenAuth, onTryDemo, demoAvailable }) => {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-indigo-500/20 selection:text-indigo-200">
      {/* Nav */}
      <header className="border-b border-slate-900 bg-slate-950/80 backdrop-blur sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-white" />
            </div>
            <span className="font-bold text-white tracking-tight">ApplyMatica</span>
            <span className="hidden sm:inline text-[10px] uppercase tracking-wider text-emerald-400 border border-emerald-800 bg-emerald-950/50 rounded-full px-2 py-0.5">
              Free · Open source
            </span>
          </div>
          <div className="flex items-center gap-2">
            <a
              href="#extension"
              className="hidden md:inline px-3 py-2 text-xs font-medium text-slate-300 hover:text-white transition-colors"
            >
              Chrome extension
            </a>
            {demoAvailable && (
              <button
                onClick={onTryDemo}
                className="hidden sm:inline px-3 py-2 text-xs font-medium text-slate-300 hover:text-white transition-colors"
              >
                Explore the demo
              </button>
            )}
            <button
              onClick={onOpenAuth}
              className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-500 transition-colors"
            >
              Sign in / Get started
            </button>
          </div>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-16 pb-14 sm:pt-24 sm:pb-20">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold text-indigo-400 uppercase tracking-widest">
              Job discovery · Application prep · Referrals
            </p>
            <h1 className="mt-4 text-4xl sm:text-5xl font-extrabold tracking-tight text-white leading-tight">
              Job search, minus the busywork.
            </h1>
            <p className="mt-5 text-base sm:text-lg text-slate-300 leading-relaxed">
              ApplyMatica finds real openings on company career boards, scores them against your CV, and prepares
              Workday applications with AI-drafted answers — so you spend your time applying, not retyping.
              You stay in control of every submit.
            </p>
            <div className="mt-8 flex flex-col sm:flex-row gap-3">
              <button
                onClick={onOpenAuth}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white transition-colors"
              >
                Create a free account
                <ArrowRight className="w-4 h-4" />
              </button>
              {demoAvailable && (
                <button
                  onClick={onTryDemo}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-sm font-semibold text-slate-200 transition-colors"
                >
                  Explore the demo
                  <span className="text-[10px] uppercase tracking-wide text-slate-500 border border-slate-700 rounded px-1.5 py-0.5">
                    Demo data
                  </span>
                </button>
              )}
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> No card, no credits
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> You approve everything
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> No fake applications
              </span>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section className="border-y border-slate-900 bg-slate-900/30">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-16">
            <h2 className="text-2xl font-bold text-white">How it works</h2>
            <div className="mt-8 grid gap-5 md:grid-cols-3">
              {steps.map((s) => (
                <div key={s.title} className="rounded-2xl border border-slate-800 bg-slate-950/60 p-6">
                  <div className="w-10 h-10 rounded-xl bg-indigo-950/70 border border-indigo-900 flex items-center justify-center">
                    <s.icon className="w-5 h-5 text-indigo-400" />
                  </div>
                  <h3 className="mt-4 font-semibold text-white">{s.title}</h3>
                  <p className="mt-2 text-sm text-slate-400 leading-relaxed">{s.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Features */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-16">
          <h2 className="text-2xl font-bold text-white">Built for a sane job search</h2>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <div key={f.title} className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
                <f.icon className="w-5 h-5 text-indigo-400" />
                <h3 className="mt-3 font-semibold text-white text-sm">{f.title}</h3>
                <p className="mt-1.5 text-sm text-slate-400 leading-relaxed">{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Browser extension */}
        <section id="extension" className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pb-16 scroll-mt-20">
          <div className="rounded-2xl border border-indigo-900/60 bg-indigo-950/20 p-6 sm:p-8 grid gap-8 lg:grid-cols-[1.15fr_1fr]">
            <div>
              <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-indigo-300">
                <Puzzle className="w-3.5 h-3.5" />
                Browser extension · beta
              </p>
              <h2 className="mt-2 text-xl sm:text-2xl font-bold text-white">
                Stop retyping Workday forms
              </h2>
              <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                The extension takes the application package you prepared and types it into the
                employer’s Workday form — contact details, screening answers and your cover letter.
                Every filled field is highlighted, unmatched answers are listed, and file uploads
                stay in your hands.
              </p>
              <p className="mt-2 text-sm text-emerald-300/90">
                It never clicks Submit. That decision stays yours.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <a
                  href="/applymatica-extension.zip"
                  download
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Download for Chrome
                </a>
                <a
                  href="https://github.com/mailtodheerajchopra/autoapplyai/blob/main/docs/extension.md"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-700 hover:border-slate-500 text-sm font-medium text-slate-200 transition-colors"
                >
                  Install guide
                </a>
              </div>
              <p className="mt-2 text-[11px] text-slate-500">
                Chrome, Edge, Brave · Manifest V3 · ~26 KB · v0.1.0 · Web Store listing coming soon
              </p>
            </div>

            <ol className="space-y-3 text-sm text-slate-300">
              {[
                ['Unzip the download', 'Keep the folder somewhere permanent — Chrome loads it from disk.'],
                ['Open chrome://extensions', 'Turn on Developer mode, then choose “Load unpacked” and select the unzipped folder.'],
                ['Sign in to ApplyMatica', 'Open the app, click the toolbar icon, and the extension connects to your existing session.'],
              ].map(([title, body], index) => (
                <li key={title} className="flex gap-3">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600/20 text-[11px] font-bold text-indigo-300">
                    {index + 1}
                  </span>
                  <span>
                    <span className="font-medium text-white">{title}</span>
                    <span className="block text-slate-400 mt-0.5">{body}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Honesty block */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pb-16">
          <div className="rounded-2xl border border-amber-900/60 bg-amber-950/20 p-6 sm:p-8">
            <h2 className="text-lg font-bold text-amber-100">What ApplyMatica does not do (yet)</h2>
            <p className="mt-2 text-sm text-amber-200/80">
              We would rather tell you this now than after you sign up.
            </p>
            <ul className="mt-4 grid gap-2 sm:grid-cols-2 text-sm text-amber-100/90">
              <li className="flex items-start gap-2">
                <XCircle className="w-4 h-4 mt-0.5 text-amber-400 shrink-0" />
                It does not submit applications for you. It prepares the package; you press submit in the portal.
              </li>
              <li className="flex items-start gap-2">
                <XCircle className="w-4 h-4 mt-0.5 text-amber-400 shrink-0" />
                It does not log into LinkedIn or Workday behind a password wall.
              </li>
              <li className="flex items-start gap-2">
                <XCircle className="w-4 h-4 mt-0.5 text-amber-400 shrink-0" />
                AI-suggested roles are labelled and never given a fabricated link.
              </li>
              <li className="flex items-start gap-2">
                <XCircle className="w-4 h-4 mt-0.5 text-amber-400 shrink-0" />
                Status changes are self-reported, not read from the employer portal.
              </li>
            </ul>
          </div>
        </section>

        {/* CTA */}
        <section className="border-t border-slate-900 bg-slate-900/30">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-14 text-center">
            <h2 className="text-2xl font-bold text-white">Stop retyping the same application.</h2>
            <p className="mt-2 text-sm text-slate-400">
              Free, open source, and honest about what it does.
            </p>
            <button
              onClick={onOpenAuth}
              className="mt-6 inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white transition-colors"
            >
              Get started
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-900 py-6">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <span>© {new Date().getFullYear()} ApplyMatica · Apache-2.0</span>
          <div className="flex items-center gap-4">
            <a href="/privacy" className="hover:text-slate-300 transition-colors">Privacy Policy</a>
            <a href="/terms" className="hover:text-slate-300 transition-colors">Terms of Service</a>
            <a href="/blog/scanning-ats" className="hover:text-slate-300 transition-colors">Engineering blog</a>
            <a
              href="https://github.com/mailtodheerajchopra/autoapplyai/tree/main/extension"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-slate-300 transition-colors"
            >
              Chrome extension (beta)
            </a>
            <a
              href="https://github.com/mailtodheerajchopra/autoapplyai"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-slate-300 transition-colors"
            >
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default LandingPage;
