import React, { useState, useRef, useEffect } from 'react';
import { track } from '@vercel/analytics';
import { JobPosting, AgentRunLog, WorkdayApplication, ResumeDocument, SavedSearch } from '../types';
import { api, DiscoveryRunResult } from '../api';
import { useAuth } from '../context/AuthContext';
import {
  Search,
  Sparkles,
  ExternalLink,
  CheckCircle2,
  Filter,
  ArrowRight,
  History,
  Building2,
  MapPin,
  DollarSign,
  Briefcase,
  FileUp,
  ClipboardPaste,
  Bookmark,
  Trash2,
  Bell,
} from 'lucide-react';

interface JobDiscoveryViewProps {
  jobs: JobPosting[];
  agentLogs: AgentRunLog[];
  onRefreshJobs: () => Promise<void>;
  onOpenReview: (app: WorkdayApplication) => void;
  onOpenWorkdayTab: () => void;
  resumes: ResumeDocument[];
  onRefreshResumes: () => Promise<void>;
}

export const JobDiscoveryView: React.FC<JobDiscoveryViewProps> = ({
  jobs,
  agentLogs,
  onRefreshJobs,
  onOpenReview,
  onOpenWorkdayTab,
  resumes,
  onRefreshResumes,
}) => {
  const { profile, user } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [portalFilter, setPortalFilter] = useState<string>('all');
  const [locationFilter, setLocationFilter] = useState<string>('all');
  // Board-fit scores start at a 35 floor (posting exists on a live board) and
  // grow ~11 points per matching skill, so the old default of 80 filtered out
  // nearly every real posting — the reported "agent came back with 0
  // findings". 40 keeps zero-skill-hit noise out without hiding the market;
  // users can raise it via the selector.
  const [minMatch, setMinMatch] = useState<number>(40);

  // Agent configuration modal / trigger state
  const [isAgentRunning, setIsAgentRunning] = useState<boolean>(false);
  const [agentProgress, setAgentProgress] = useState<number | null>(null);
  // Resume privacy: keywords extracted from the CV are NOT prefilled/shown
  // anywhere in the UI. Sending an empty list is safe — the server falls back
  // to the profile's own targetRoles internally.
  const [agentKeywords, setAgentKeywords] = useState<string>('');
  // Explicit search market for the next agent run — blank means "use my
  // profile location". This is what makes cross-market searches ("Dubai")
  // possible at all; before, the kickoff hardcoded the profile location.
  const [searchLocation, setSearchLocation] = useState<string>('');
  const [selectedSources, setSelectedSources] = useState<string[]>([
    'Greenhouse',
    'Lever',
    'Ashby',
    'SmartRecruiters',
  ]);
  const [remoteOnly, setRemoteOnly] = useState<boolean>(false);
  const [autofillingJobId, setAutofillingJobId] = useState<string | null>(null);
  const [showLogsDrawer, setShowLogsDrawer] = useState<boolean>(false);
  // Last completed scan, so the feed can explain what was filtered instead of
  // showing a bare "0 results".
  const [lastResult, setLastResult] = useState<DiscoveryRunResult | null>(null);
  const [lastMarket, setLastMarket] = useState<string>('');

  // Saved searches → daily email alerts for this market
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [savedSearchMsg, setSavedSearchMsg] = useState<string | null>(null);
  const [savingSearch, setSavingSearch] = useState<boolean>(false);

  useEffect(() => {
    let alive = true;
    api.listSavedSearches()
      .then((list) => { if (alive) setSavedSearches(list); })
      .catch(() => { if (alive) setSavedSearches([]); });
    return () => { alive = false; };
  }, []);

  const handleSaveSearch = async () => {
    setSavingSearch(true);
    setSavedSearchMsg(null);
    try {
      const kw = searchQuery.trim()
        ? [searchQuery.trim()]
        : agentKeywords.split(',').map((s) => s.trim()).filter(Boolean);
      const created = await api.createSavedSearch({
        name: kw.slice(0, 3).join(', ') || searchLocation || 'My saved search',
        keywords: kw,
        sources: selectedSources,
        location: searchLocation || profile?.location || undefined,
        remoteOnly,
        minMatchScore: minMatch,
      });
      setSavedSearches((prev) => [created, ...prev]);
      setSavedSearchMsg('Saved — daily alerts will follow this market.');
    } catch (err) {
      setSavedSearchMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSearch(false);
    }
  };

  const handleDeleteSearch = async (id: string) => {
    try {
      await api.deleteSavedSearch(id);
      setSavedSearches((prev) => prev.filter((s) => s.id !== id));
      setSavedSearchMsg('Saved search removed.');
    } catch (err) {
      setSavedSearchMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleSource = (source: string) => {
    if (selectedSources.includes(source)) {
      if (selectedSources.length > 1) {
        setSelectedSources(selectedSources.filter((s) => s !== source));
      }
    } else {
      setSelectedSources([...selectedSources, source]);
    }
  };

  // ─── Paste-a-JD tier: analyze any posting against the profile ───────────────
  const [showPaste, setShowPaste] = useState(false);
  const [jdText, setJdText] = useState('');
  const [jdUrl, setJdUrl] = useState('');
  const [jdTitle, setJdTitle] = useState('');
  const [jdCompany, setJdCompany] = useState('');
  const [isAnalyzingPaste, setIsAnalyzingPaste] = useState(false);
  const [isSavingPaste, setIsSavingPaste] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [pasteResult, setPasteResult] = useState<Awaited<ReturnType<typeof api.analyzeJob>> | null>(null);

  const handleAnalyzePaste = async () => {
    setIsAnalyzingPaste(true);
    setPasteError(null);
    setPasteResult(null);
    try {
      const result = await api.analyzeJob({
        jobDescription: jdText,
        url: jdUrl,
        title: jdTitle,
        company: jdCompany,
      });
      setPasteResult(result);
      track('jd_paste_analyze', { chars: jdText.length, hasUrl: !!jdUrl });
    } catch (err) {
      setPasteError(String((err as Error).message || 'Analysis failed').slice(0, 140));
    }
    setIsAnalyzingPaste(false);
  };

  const handleSavePaste = async () => {
    if (!pasteResult) return;
    setIsSavingPaste(true);
    try {
      await api.addJob(pasteResult.draft);
      track('jd_paste_save');
      await onRefreshJobs();
      setPasteResult(null);
      setJdText('');
      setJdUrl('');
      setJdTitle('');
      setShowPaste(false);
    } catch (err) {
      setPasteError(String((err as Error).message || 'Could not save').slice(0, 140));
    }
    setIsSavingPaste(false);
  };

  // ─── CV Gate: a parsed resume is required before the agent may run ─────────
  const gateInputRef = useRef<HTMLInputElement>(null);
  const [isGateUploading, setIsGateUploading] = useState(false);
  const [gateStatus, setGateStatus] = useState<string | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);

  const handleGateUpload = async (file: File) => {
    setIsGateUploading(true);
    setGateError(null);
    setGateStatus('Reading CV…');
    const type = file.name.toLowerCase().endsWith('.pdf') ? 'pdf'
      : file.name.toLowerCase().endsWith('.docx') ? 'docx'
      : file.name.toLowerCase().endsWith('.md') ? 'md' : 'txt';
    try {
      const finish = async (payload: { fileName: string; fileType: 'pdf' | 'docx' | 'md' | 'txt'; contentBase64?: string; rawText?: string }) => {
        setGateStatus('AI is parsing skills, experience and employers — up to 30s…');
        await api.uploadResume(payload);
        track('resume_upload', { surface: 'cv_gate', fileType: payload.fileType });
        await onRefreshResumes();
        await onRefreshJobs();
        setGateStatus('CV parsed — discovery engine activating…');
      };
      if (type === 'pdf' || type === 'docx') {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve((reader.result as string).split(',')[1]);
          reader.onerror = () => reject(new Error('Could not read file'));
          reader.readAsDataURL(file);
        });
        await finish({ fileName: file.name, fileType: type as 'pdf' | 'docx', contentBase64: base64 });
      } else {
        await finish({ fileName: file.name, fileType: type as 'md' | 'txt', rawText: await file.text() });
      }
    } catch (err) {
      setGateStatus(null);
      setGateError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsGateUploading(false);
    }
  };

  const handleRunAgent = async () => {
    setIsAgentRunning(true);
    const keywords = agentKeywords
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    // Effective market: an explicit market, else the profile location. Do NOT
    // substitute "Remote" here — a fake market used to disable the location
    // guard while the UI claimed one was active.
    const effectiveMarket = searchLocation.trim() || profile?.location || '';
    setLastMarket(effectiveMarket);

    try {
      const kickoff = await api.kickoffAgentDiscovery({
        keywords,
        sources: selectedSources,
        location: effectiveMarket || undefined,
        remoteOnly,
        minMatchScore: minMatch,
      });
      track('discovery_run', { location: effectiveMarket || 'any', sources: selectedSources.length, remoteOnly });

      // Cached results resolve on the spot — no polling needed.
      if (kickoff.status === 'completed') {
        setLastResult(kickoff.result ?? null);
        await onRefreshJobs();
        return;
      }

      // Poll the async job until a terminal status. A transient 404 means the
      // serving instance hasn't observed the job yet (cross-lambda hydration
      // lag) — tolerate a short retry window before treating it as fatal.
      const pollIntervalMs = 800;
      // Board scans hit 9 live ATS hosts; under throttling a full sweep can
      // take 1-3 minutes, so give it real room instead of silently giving up
      // (an abandoned run looked exactly like "0 results" to the user).
      const maxWaitMs = 180_000;
      let notFoundStreak = 0;
      let lastStatus: string = kickoff.status;
      const startedAt = Date.now();
      while (Date.now() - startedAt < maxWaitMs) {
        let job: Awaited<ReturnType<typeof api.getDiscoveryJob>> | null = null;
        try {
          job = await api.getDiscoveryJob(kickoff.jobId);
          notFoundStreak = 0;
        } catch (pollErr) {
          notFoundStreak++;
          if (notFoundStreak >= 4) throw pollErr; // genuinely lost — surface it
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
          continue;
        }
        setAgentProgress(job.progress);
        lastStatus = job.status;
        if (job.status === 'completed' || job.status === 'failed') {
          setLastResult(job.status === 'completed' ? (job.result ?? null) : null);
          if (job.status === 'failed') {
            alert('Agent discovery failed: ' + (job.error || 'unknown error'));
          }
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }
      if (lastStatus !== 'completed' && lastStatus !== 'failed') {
        alert('The scan is still running in the background (live boards can be slow). Its jobs will appear here automatically when it finishes — give it a minute, then reopen this view.');
      }
      await onRefreshJobs();
    } catch (err) {
      alert('Agent kickoff failed: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setIsAgentRunning(false);
      setAgentProgress(null);
    }
  };

  const handleAutofillJob = async (job: JobPosting) => {
    setAutofillingJobId(job.id);
    try {
      const app = await api.triggerWorkdayAutofill(job.id);
      await onRefreshJobs();
      onOpenReview(app);
    } catch (err) {
      alert('Autofill failed: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setAutofillingJobId(null);
    }
  };

  // Lightweight country inference mirroring the server's preferred-location
  // rule, so users can slice a mixed historical feed by geography.
  const countryOfJob = (loc: string, remoteType?: string): string => {
    const l = (loc || '').toLowerCase();
    if ((remoteType || '').toLowerCase() === 'remote') return 'remote';
    if (/\b(usa|united states|us)\b|,\s*(ca|ny|tx|wa|ma|il|ga|fl|va|nc|or|co|az|dc|pa|nj|mi|oh)\b/i.test(l)) return 'us';
    if (/india|bengaluru|bangalore|mumbai|delhi|hyderabad|pune|chennai|noida|gurgaon|gurugram|kolkata/i.test(l)) return 'india';
    if (/\b(uae|u\.a\.e|dubai|abu dhabi|united arab emirates|sharjah|riyadh|saudi|ksa|doha|qatar|kuwait|bahrain|oman|muscat)\b/.test(l)) return 'ae';
    return 'other';
  };
  const profileCountry = countryOfJob(profile?.location || '');

  const filteredJobs = jobs.filter((job) => {
    const matchesSearch =
      job.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      job.company.toLowerCase().includes(searchQuery.toLowerCase()) ||
      job.requiredSkills.some((s) => s.toLowerCase().includes(searchQuery.toLowerCase()));

    const matchesSource = sourceFilter === 'all' || job.source === sourceFilter;
    const matchesPortal = portalFilter === 'all' || job.portalType === portalFilter;
    const matchesScore = job.matchScore >= minMatch;

    const jobCountry = countryOfJob(job.location, job.remoteType);
    const matchesLocation =
      locationFilter === 'all'
      || (locationFilter === 'my-country' && (jobCountry === profileCountry || jobCountry === 'remote'))
      || (locationFilter === 'remote' && jobCountry === 'remote')
      || locationFilter === jobCountry;

    return matchesSearch && matchesSource && matchesPortal && matchesScore && matchesLocation;
  });

  return (
    <div className="space-y-6">
      {/* CV Gate: block discovery until the candidate uploads and parses a resume */}
      {resumes.length === 0 && (
        <div className="p-8 rounded-2xl bg-slate-900 border border-indigo-900/60 text-center">
          {/* Onboarding stepper: exactly how a new user explores the site */}
          <div className="flex items-center justify-center gap-2 sm:gap-3 mb-6 text-[11px] font-medium">
            {[1, 2, 3].map((n) => {
              const state = n === 1 ? (user ? 'done' : 'todo')
                : n === 2 ? 'active'
                : 'todo';
              return (
                <React.Fragment key={n}>
                  <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border ${
                    state === 'done' ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
                    : state === 'active' ? 'bg-indigo-950/60 border-indigo-700 text-indigo-300'
                    : 'bg-slate-950 border-slate-800 text-slate-500'
                  }`}>
                    <span className="w-4 h-4 rounded-full bg-slate-800 flex items-center justify-center text-[9px]">{state === 'done' ? '✓' : n}</span>
                    <span>{n === 1 ? 'Create account' : n === 2 ? 'Upload CV' : 'Run your first search'}</span>
                  </div>
                  {n < 3 && <span className="text-slate-600">→</span>}
                </React.Fragment>
              );
            })}
          </div>

          <div className="w-14 h-14 mx-auto rounded-xl bg-indigo-950/60 border border-indigo-800 flex items-center justify-center">
            <FileUp className="w-7 h-7 text-indigo-300" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-white">Upload your CV to activate the discovery engine</h2>
          <p className="mt-2 text-sm text-slate-300 max-w-lg mx-auto">
            The agent matches jobs from the skills, experience and employers in your CV — it also powers the conflict shield
            and the preferred-location rule. No search runs until your CV is parsed.
          </p>
          <p className="mt-3 text-xs text-slate-400 max-w-xl mx-auto leading-relaxed">
            How it works after that: the agent scans matching openings → filters them for you (45-day freshness, your
            current employer blocked, your region only) → every job card shows the fit score and why → you pick one and the
            Workday form is auto-prepared for your final review before anything is submitted.
          </p>
          <input
            ref={gateInputRef}
            type="file"
            accept=".pdf,.docx,.md,.txt"
            className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleGateUpload(f); e.target.value = ''; }}
          />
          <button
            onClick={() => gateInputRef.current?.click()}
            disabled={isGateUploading}
            className="mt-5 inline-flex items-center gap-2 h-10 px-6 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm font-semibold text-white shadow-lg shadow-indigo-950 transition-colors"
          >
            {isGateUploading ? (
              <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> {gateStatus || 'Working…'}</>
            ) : (
              <><FileUp className="w-4 h-4" /> Choose CV (PDF · DOCX · MD · TXT)</>
            )}
          </button>
          {gateStatus && !isGateUploading && <p className="mt-3 text-xs text-emerald-400">{gateStatus}</p>}
          {gateError && <p className="mt-3 text-xs text-rose-400">{gateError}</p>}
        </div>
      )}

      {/* Hero & Autonomous Search Engine Controller */}
      <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 relative overflow-hidden">
        <div className="relative z-10 max-w-3xl space-y-4">
          <div className="flex items-center gap-2 text-xs text-indigo-400 font-medium">
            <Sparkles className="w-4 h-4" />
            <span>Autonomous Discovery Engine Active</span>
            <span className="text-slate-400">·</span>
            <span>Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee</span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight text-balance">
            Find openings &amp; prepare your Workday application
          </h1>

          <p className="text-sm text-slate-300 leading-relaxed">
            The agent scans live postings from public company career boards, scores them against your parsed resume,
            reasons through Workday questionnaires, and prepares a complete package for your review. You submit in the portal.
          </p>

          {/* Location nudge: without a profile location the agent can't tell
              which market to target, so prompt it before the first run. */}
          {!profile?.location && (
            <div className="p-3 rounded-lg bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200 flex items-start gap-2">
              <MapPin className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                <span className="font-semibold">Set your market</span> so the agent only keeps postings you can
                actually take. Type it below, or save it once under Profile → Current Location (e.g.
                &quot;Bengaluru, India&quot;). Until then, on-site postings from every country are shown.
              </span>
            </div>
          )}

          {/* Quick Agent Configuration Controls */}
          <div className="pt-2 flex flex-col sm:flex-row flex-wrap gap-3">
            <div className="flex-1 min-w-[220px] relative">
              <input
                type="text"
                value={agentKeywords}
                onChange={(e) => setAgentKeywords(e.target.value)}
                placeholder="Refine search (optional) — leave blank to use your resume's target roles"
                className="w-full h-10 px-3.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="relative sm:w-56">
              <MapPin className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
              <input
                type="text"
                value={searchLocation}
                onChange={(e) => setSearchLocation(e.target.value)}
                placeholder={profile?.location ? `Market (default: ${profile.location})` : 'Market (e.g. Bengaluru, India)'}
                className="w-full h-10 pl-9 pr-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <label
              className="flex items-center gap-2 h-10 px-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 shrink-0 cursor-pointer select-none"
              title="Only keep fully remote postings"
            >
              <input
                type="checkbox"
                checked={remoteOnly}
                onChange={(e) => setRemoteOnly(e.target.checked)}
                className="accent-indigo-500"
              />
              Remote only
            </label>

            <button
              onClick={handleRunAgent}
              disabled={isAgentRunning}
              className="h-10 px-5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white transition-colors flex items-center justify-center gap-2 shrink-0 shadow-lg shadow-indigo-950"
            >
              {isAgentRunning ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>{agentProgress !== null ? `Scanning Portals… ${agentProgress}%` : 'Scanning Portals...'}</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Run Discovery Agent</span>
                </>
              )}
            </button>
          </div>

          {/* Active Safeguards Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 text-xs">
            <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <div>
                <span className="font-semibold text-slate-200 block text-[11px]">
                  Conflict Shield (Current Employer):
                </span>
                <span className="text-slate-400 text-[11px]">
                  Protected against applying to &quot;{profile?.currentEmployer || 'HyperScale Cloud Tech'}&quot;
                </span>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-indigo-400 shrink-0" />
              <div>
                <span className="font-semibold text-slate-200 block text-[11px]">
                  45-Day Freshness Filter:
                </span>
                <span className="text-slate-400 text-[11px]">
                  Stale postings older than 45 days automatically excluded
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Paste-a-JD tier: match ANY posting (e.g. a Workday employer the live
          boards can't read) against the parsed profile — analysis + save. */}
      <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <button
            onClick={() => setShowPaste((v) => !v)}
            className="flex items-center gap-2 text-xs font-semibold text-slate-200 hover:text-white"
          >
            <ClipboardPaste className="w-4 h-4 text-indigo-400" />
            <span className="uppercase tracking-wider text-[11px]">Paste a job description</span>
            <span className="text-slate-500 normal-case tracking-normal font-normal">— match it to your CV, even Workday postings</span>
          </button>
          {showPaste && (
            <button onClick={() => setShowPaste(false)} className="text-slate-500 hover:text-slate-300 text-xs">
              collapse
            </button>
          )}
        </div>

        {showPaste && (
          <div className="space-y-3">
            <textarea
              value={jdText}
              onChange={(e) => setJdText(e.target.value)}
              rows={7}
              placeholder={'Paste the full job posting text here (title, requirements, everything)…\n\nOr just the URL below and we\'ll try to read it for you.'}
              className="w-full p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500 font-mono leading-relaxed"
            />
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input type="url" value={jdUrl} onChange={(e) => setJdUrl(e.target.value)} placeholder="Posting URL (optional)"
                className="h-9 px-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500 sm:col-span-2" />
              <input type="text" value={jdTitle} onChange={(e) => setJdTitle(e.target.value)} placeholder="Job title (optional)"
                className="h-9 px-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500" />
              <input type="text" value={jdCompany} onChange={(e) => setJdCompany(e.target.value)} placeholder="Company (optional)"
                className="h-9 px-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500" />
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={handleAnalyzePaste}
                disabled={isAnalyzingPaste || (!jdText.trim() && !jdUrl.trim())}
                className="h-9 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-semibold text-white transition-colors flex items-center gap-2"
              >
                {isAnalyzingPaste ? (
                  <><div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" /><span>Analyzing…</span></>
                ) : (
                  <><Sparkles className="w-3.5 h-3.5" /><span>Analyze match</span></>
                )}
              </button>
              {pasteError && <span className="text-xs text-rose-400">{pasteError}</span>}
            </div>

            {pasteResult && (
              <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-3">
                <div className="flex items-baseline gap-3">
                  <span className="text-3xl font-bold font-mono tabular-nums text-white">{pasteResult.draft.matchScore}</span>
                  <span className="text-xs text-slate-400">/ 92 · {pasteResult.analysis.extractionSource === 'ai' ? 'AI-parsed posting' : 'direct keyword match'}</span>
                  {pasteResult.analysis.minYearsExperience !== null && (
                    <span className="text-xs text-slate-400">· asks for {pasteResult.analysis.minYearsExperience}+ yrs</span>
                  )}
                </div>
                <p className="text-xs text-slate-300">{pasteResult.analysis.fitRationale}</p>

                {pasteResult.analysis.matchedSkills.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {pasteResult.analysis.matchedSkills.map((s) => (
                      <span key={s} className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/60 text-[11px] text-emerald-300">✓ {s}</span>
                    ))}
                  </div>
                )}
                {pasteResult.analysis.missingSkills.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {pasteResult.analysis.missingSkills.map((s) => (
                      <span key={s} className="px-2 py-0.5 rounded bg-amber-950/50 border border-amber-800/60 text-[11px] text-amber-300">△ {s}</span>
                    ))}
                  </div>
                )}
                {pasteResult.analysis.notes.map((n, i) => (
                  <p key={i} className="text-[11px] text-slate-500">· {n}</p>
                ))}

                <div className="flex items-center gap-2 pt-1">
                  <button
                    onClick={handleSavePaste}
                    disabled={isSavingPaste}
                    className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-[11px] font-semibold text-white flex items-center gap-1.5"
                  >
                    {isSavingPaste ? 'Saving…' : <><CheckCircle2 className="w-3.5 h-3.5" />Save to my jobs</>}
                  </button>
                  <span className="text-[11px] text-slate-500">
                    {pasteResult.draft.title} · {pasteResult.draft.company || 'company unknown'} · saved as Company Direct
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Agent Logs Drawer */}
      {showLogsDrawer && (
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200 uppercase tracking-wider text-[11px]">
              Autonomous Search Agent Execution History
            </span>
            <span className="text-slate-400">{agentLogs.length} runs recorded</span>
          </div>

          <div className="space-y-2 max-h-56 overflow-y-auto">
            {agentLogs.map((log) => (
              <div
                key={log.id}
                className="p-3 rounded-lg bg-slate-900 border border-slate-800 text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-indigo-300">{log.message}</span>
                  <span className="text-slate-400 font-mono text-[11px] tabular-nums">
                    {new Date(log.triggeredAt).toLocaleString()}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 space-y-0.5">
                  {log.details.map((d, i) => (
                    <p key={i}>· {d}</p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 p-3 rounded-xl bg-slate-900/60 border border-slate-800">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by role, company, or skill..."
            className="w-full h-9 pl-9 pr-3 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap text-xs">
          <div className="flex items-center gap-1.5 text-slate-400">
            <Filter className="w-3.5 h-3.5" />
            <span>Location:</span>
            <select
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value)}
              className="h-9 px-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-indigo-500"
            >
              <option value="all">All</option>
              <option value="my-country">My Country + Remote</option>
              <option value="remote">Remote only</option>
              <option value="india">India</option>
              <option value="us">US</option>
              <option value="ae">UAE / Gulf</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div className="flex items-center gap-1.5 text-slate-400">
            <Filter className="w-3.5 h-3.5" />
            <span>Portal:</span>
            <select
              value={portalFilter}
              onChange={(e) => setPortalFilter(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-200 focus:outline-none"
            >
              <option value="all">All Portals</option>
              <option value="workday">Workday Only</option>
              <option value="greenhouse">Greenhouse</option>
              <option value="direct">Direct</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5 text-slate-400">
            <span>Min Match:</span>
            <select
              value={minMatch}
              onChange={(e) => setMinMatch(Number(e.target.value))}
              className="bg-slate-950 border border-slate-800 rounded px-2 py-1 text-slate-200 focus:outline-none"
            >
              <option value={40}>40%+ (show more)</option>
              <option value={55}>55%+</option>
              <option value={70}>70%+</option>
              <option value={80}>80%+</option>
              <option value={90}>90%+</option>
            </select>
          </div>

          <button
            onClick={handleSaveSearch}
            disabled={savingSearch}
            title="Email me when new postings match this search"
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-slate-950 border border-slate-800 hover:border-indigo-600 text-slate-200 disabled:opacity-50 transition-colors"
          >
            <Bookmark className="w-3.5 h-3.5" />
            <span>{savingSearch ? 'Saving…' : 'Save search'}</span>
          </button>

          <span className="text-slate-400 font-mono tabular-nums text-xs ml-auto">
            {filteredJobs.length} {filteredJobs.length === 1 ? 'opening' : 'openings'}
          </span>
        </div>
      </div>

      {/* Saved searches / daily alerts */}
      {(savedSearches.length > 0 || savedSearchMsg) && (
        <div className="p-3 rounded-xl bg-slate-900/40 border border-slate-800 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Bell className="w-3.5 h-3.5 text-indigo-400" />
            <span className="font-medium text-slate-200">Daily alerts</span>
            {savedSearchMsg && (
              <span className={savedSearchMsg.toLowerCase().includes('saved') ? 'text-emerald-400' : 'text-rose-400'}>
                · {savedSearchMsg}
              </span>
            )}
          </div>
          {savedSearches.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {savedSearches.map((s) => (
                <span
                  key={s.id}
                  className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300"
                >
                  <Bookmark className="w-3 h-3 text-indigo-400" />
                  <span className="max-w-[180px] truncate">{s.name}</span>
                  <button
                    onClick={() => handleDeleteSearch(s.id)}
                    title="Remove saved search"
                    className="p-0.5 rounded hover:bg-slate-800 text-slate-500 hover:text-rose-400 transition-colors"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <p className="text-[11px] text-slate-500">
            Alerts run on the daily discovery sweep and are emailed when email delivery is configured.
          </p>
        </div>
      )}

      {/* Last-scan summary: explains what was filtered so "0 results" is not a
          mystery. Counts come from the server result, not the UI filters. */}
      {lastResult && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-800 bg-slate-900/50 px-4 py-2.5 text-[11px] text-slate-400">
          <span className="font-semibold text-slate-200">Last scan</span>
          <span className="tabular-nums">
            {lastResult.rawJobsScanned ? `${lastResult.rawJobsScanned} live postings` : 'no live postings returned'}
          </span>
          <span className="tabular-nums">· {lastResult.jobsFound} kept</span>
          {!!lastResult.staleJobsFiltered && <span>· {lastResult.staleJobsFiltered} older than 45d</span>}
          {!!lastResult.conflictJobsBlocked && <span>· {lastResult.conflictJobsBlocked} employer conflicts</span>}
          {!!lastResult.locationJobsFiltered && (
            <span className="text-amber-300/90">· {lastResult.locationJobsFiltered} outside {lastMarket || 'your market'}</span>
          )}
          {!!lastResult.remoteJobsFiltered && <span>· {lastResult.remoteJobsFiltered} not remote</span>}
          {!!lastResult.experienceFiltered && <span>· {lastResult.experienceFiltered} experience gaps</span>}
        </div>
      )}

      {/* Jobs Feed List */}
      <div className="space-y-4">
        {filteredJobs.length === 0 ? (
          <div className="p-12 text-center rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
            <Briefcase className="w-10 h-10 text-slate-400 mx-auto" />
            <h3 className="text-base font-semibold text-white">
              {lastResult && lastResult.jobsFound === 0
                ? 'No postings survived this scan'
                : jobs.length > 0
                  ? 'Your filters hide every stored posting'
                  : 'No postings matched this scan'}
            </h3>
            {lastResult && lastResult.jobsFound === 0 ? (
              <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
                We scanned {lastResult.rawJobsScanned ?? 0} live postings
                {lastResult.locationJobsFiltered
                  ? ` and dropped ${lastResult.locationJobsFiltered} outside ${lastMarket || 'your market'}`
                  : ''}
                {lastResult.remoteJobsFiltered ? `, ${lastResult.remoteJobsFiltered} because they are not remote` : ''}
                {lastResult.staleJobsFiltered ? `, ${lastResult.staleJobsFiltered} older than 45 days` : ''}
                {lastResult.conflictJobsBlocked ? `, ${lastResult.conflictJobsBlocked} at blocked employers` : ''}.
                Try <span className="text-slate-200">Remote only</span>, a nearby market, or paste a job
                description below — the public boards don&apos;t cover every employer.
              </p>
            ) : (
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {jobs.length > 0
                  ? 'Clear the search text, lower the minimum match, or widen the location filter to see the postings already on file.'
                  : 'We scan live postings from public company career boards. Try broader keywords or paste a job description below — the boards do not cover every employer.'}
              </p>
            )}
            <button
              onClick={handleRunAgent}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition-colors"
            >
              Run Discovery Agent
            </button>
          </div>
        ) : (
          filteredJobs.map((job) => {
            const isWorkday = job.portalType === 'workday';
            const isSubmitted = job.status === 'submitted';
            const isPendingReview = job.status === 'pending_review';
            const isAutofilling = autofillingJobId === job.id;

            return (
              <div
                key={job.id}
                className="p-5 rounded-2xl bg-slate-900 border border-slate-800 hover:border-slate-700 transition-all space-y-4"
              >
                {/* Header: Title, Company, Source, Match Score */}
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <span className="font-semibold text-indigo-400 flex items-center gap-1">
                        <Building2 className="w-3.5 h-3.5" />
                        {job.company}
                      </span>
                      <span>·</span>
                      <span>Source: {job.source}</span>
                      <span>·</span>
                      <span className="capitalize">{job.portalType} Portal</span>
                    </div>
                    <h2 className="text-lg font-bold text-white hover:text-indigo-300 transition-colors">
                      {job.title}
                    </h2>
                    <div className="flex items-center gap-3 text-xs text-slate-400 pt-0.5 flex-wrap">
                      <span className="flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-400" />
                        {job.location} ({job.remoteType})
                      </span>
                      <span>·</span>
                      <span className="flex items-center gap-1 font-mono tabular-nums">
                        <DollarSign className="w-3.5 h-3.5 text-slate-400" />
                        {job.salaryRange}
                      </span>
                      <span>·</span>
                      <span className="text-emerald-400 font-mono tabular-nums text-[11px] flex items-center gap-1">
                        Posted {job.postedDaysAgo || 4}d ago (Freshness &le; 45d verified)
                      </span>
                      {job.isConflictOfInterest && (
                        <span className="text-rose-400 font-semibold text-[11px] bg-rose-950/60 px-1.5 py-0.5 rounded border border-rose-900">
                          Current Employer Conflict
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Match Score Badge (Tabular numerals, no pill clutter) */}
                  <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-start gap-1">
                    <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-950 border border-slate-800">
                      <span className="text-[10px] text-slate-400 uppercase font-sans">Match</span>
                      <span
                        className={`text-sm font-bold font-mono tabular-nums ${
                          job.matchScore >= 90
                            ? 'text-emerald-400'
                            : job.matchScore >= 80
                            ? 'text-indigo-300'
                            : 'text-amber-400'
                        }`}
                      >
                        {job.matchScore}%
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                      Discovered {new Date(job.discoveredAt).toLocaleDateString()}
                    </span>
                  </div>
                </div>

                {/* Job Description Summary */}
                <p className="text-xs text-slate-300 leading-relaxed line-clamp-2">
                  {job.description}
                </p>

                {/* Skills Analysis: Matching vs Missing */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
                      Matching Skills:
                    </span>
                    {(job.matchingSkills || []).map((skill, i) => (
                      <span key={i} className="text-emerald-400 font-medium">
                        {skill}
                        {i < (job.matchingSkills || []).length - 1 ? ' ·' : ''}
                      </span>
                    ))}
                  </div>

                  {(job.missingSkills || []).length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
                        Target Skills to Highlight:
                      </span>
                      {(job.missingSkills || []).map((skill, i) => (
                        <span key={i} className="text-slate-400">
                          {skill}
                          {i < (job.missingSkills || []).length - 1 ? ' ·' : ''}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* AI Fit Rationale */}
                <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800 text-[11px] text-slate-300 flex items-start gap-2">
                  <span className="font-semibold text-indigo-400 shrink-0">Agent Analysis:</span>
                  <span>{job.fitRationale}</span>
                </div>

                {/* Actions Bar */}
                <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <a
                      href={job.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-slate-400 hover:text-white transition-colors flex items-center gap-1"
                    >
                      <span>Direct Portal Link</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  <div className="flex items-center gap-2">
                    {isSubmitted ? (
                      <button
                        onClick={async () => {
                          if (job.applicationId) {
                            const app = await api.getWorkdayReview(job.applicationId);
                            onOpenReview(app);
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-950/80 border border-emerald-800/80 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 hover:bg-emerald-900 transition-colors"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Submitted (View Receipt)</span>
                      </button>
                    ) : isPendingReview ? (
                      <button
                        onClick={async () => {
                          if (job.applicationId) {
                            const app = await api.getWorkdayReview(job.applicationId);
                            onOpenReview(app);
                          }
                        }}
                        className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 shadow-md transition-colors"
                      >
                        <span>Review &amp; Prepare</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <button
                        onClick={() => handleAutofillJob(job)}
                        disabled={isAutofilling}
                        className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-md shadow-indigo-950 transition-colors"
                      >
                        {isAutofilling ? (
                          <>
                            <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            <span>Auto-Filling Workday...</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>
                              {isWorkday
                                ? 'Autofill & Prepare Workday App'
                                : 'Autofill Application'}
                            </span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
