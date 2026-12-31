import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, ExternalLink, KeyRound, Loader2, Moon, RefreshCw, Sun, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api.js';
import { cx, displayName } from '../lib/util.js';
import { Picker } from './Picker.jsx';
import { Button, IconButton } from './ui.jsx';

// Keep in step with tokenScopes() in lib/ado.js (ids are its check ids) and the README.
// Optional ones only turn on extra features (hides: what's hidden without them), so a token without them still works.
const SCOPES = [
  { label: 'Work Items: Read & Write', ids: ['work-read', 'work-write'] },
  { label: 'Project and Team: Read', ids: ['project'] },
  { label: 'Code: Read', ids: ['code'], optional: true, hides: 'pushes and repositories' },
  { label: 'Release: Read', ids: ['release'], optional: true, hides: 'release links' },
  { label: 'Wiki: Read', ids: ['wiki'], optional: true, hides: 'wiki guidelines' },
];

/** "a", "a and b", "a, b and c". */
const listOf = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** One scope as a chip: a check once the token has it, a warning when a needed one is missing, muted when optional. */
function ScopeChip({ scope, results }) {
  const state = scopeState(scope, results);
  const off = state === 'missing';
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px]',
        off && !scope.optional ? 'bg-warn-soft text-ink' : 'bg-sunken text-ink-2',
        off && scope.optional && 'text-ink-3 line-through decoration-ink-3/50',
      )}
    >
      {state === 'ok' && <CircleCheck size={12} className="text-ok" />}
      {off && !scope.optional && <CircleAlert size={12} className="text-warn" />}
      {scope.label}
    </span>
  );
}

/** ok, missing, or unknown (not checked yet) for one scope, from the server's check results. */
function scopeState(scope, results) {
  const found = scope.ids.map((id) => results.find((r) => r.id === id));
  if (!found.length || found.some((r) => !r)) return 'unknown';
  return found.every((r) => r.ok) ? 'ok' : 'missing';
}
const tokensUrl = (org) => (org ? `https://dev.azure.com/${encodeURIComponent(org)}/_usersSettings/tokens` : 'https://aex.dev.azure.com/');
const INPUT = 'mt-1.5 h-10 w-full rounded-lg border border-line-strong bg-panel px-3 text-[13px] outline-none focus:border-accent-text';
const BOX = cx(INPUT, 'flex items-center gap-2');

/** Organization and project from a pasted Azure DevOps link (dev.azure.com/org/project or org.visualstudio.com/project). */
export function parsePlace(text) {
  const t = text.trim();
  let m = t.match(/dev\.azure\.com\/([^/?#\s]+)(?:\/([^/?#\s]+))?/i);
  if (m) return { org: decodeURIComponent(m[1]), project: m[2] && !m[2].startsWith('_') ? decodeURIComponent(m[2]) : '' };
  m = t.match(/([\w-]+)\.visualstudio\.com(?:\/([^/?#\s]+))?/i);
  if (m) return { org: m[1], project: m[2] && !m[2].startsWith('_') ? decodeURIComponent(m[2]) : '' };
  return null;
}

/** Typing into the organization or project field; a pasted Azure DevOps link fills both. */
function typed(place, key, text) {
  const parsed = parsePlace(text);
  return parsed ? { org: parsed.org, project: parsed.project || place.project } : { ...place, [key]: text };
}

function OrgField({ place, onChange, autoFocus }) {
  return (
    <label className="block text-[12.5px] font-medium">
      Organization
      <input
        value={place.org}
        onChange={(e) => onChange(typed(place, 'org', e.target.value))}
        autoFocus={autoFocus}
        spellCheck={false}
        placeholder="your-org, or paste any link from your project"
        className={INPUT}
      />
    </label>
  );
}

/**
 * The organization's projects from Azure DevOps, using the pasted token (or the saved one when token is null).
 * Waits for typing to settle. status: idle (nothing to ask yet), loading, ready or error.
 */
function useProjects(org, token) {
  const [state, setState] = useState({ status: 'idle', projects: [], error: '' });
  useEffect(() => {
    const o = org.trim();
    const pat = token?.trim() ?? '';
    if (!o || (token !== null && !pat)) {
      setState({ status: 'idle', projects: [], error: '' });
      return;
    }
    const ctl = new AbortController();
    setState((s) => ({ ...s, status: 'loading', error: '' }));
    const t = setTimeout(() => {
      api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ org: o, pat }), signal: ctl.signal })
        .then((r) => setState({ status: 'ready', projects: r.projects || [], error: '' }))
        .catch((e) => !ctl.signal.aborted && setState({ status: 'error', projects: [], error: e.message }));
    }, 400);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [org, token]);
  return state;
}

/**
 * Which scopes a pasted token has, checked against Azure DevOps before it's saved. Empty org/project mean the saved ones.
 * status: idle, checking (keeps the last results), done or error. recheck() runs it again, e.g. after editing the token.
 */
function useScopeCheck(pat, org, project, enabled) {
  const [state, setState] = useState({ status: 'idle', scopes: [], error: '' });
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (!enabled) {
      setState({ status: 'idle', scopes: [], error: '' });
      return;
    }
    const ctl = new AbortController();
    setState((s) => ({ ...s, status: 'checking', error: '' }));
    const t = setTimeout(() => {
      api('/api/token/scopes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pat: pat.trim(), org, project }), signal: ctl.signal })
        .then((r) => setState({ status: 'done', scopes: r.scopes || [], error: '' }))
        .catch((e) => !ctl.signal.aborted && setState({ status: 'error', scopes: [], error: e.message }));
    }, 400);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [pat, org, project, enabled, run]);
  return { ...state, recheck: () => setRun((n) => n + 1) };
}

/**
 * Project, picked from what the token can see: a fixed value when there's only one, a list when there are several.
 * Falls back to typing the name if the list can't be loaded, so setup never gets stuck.
 */
function ProjectField({ place, onChange, list, idleText }) {
  const names = list.projects.map((p) => p.name);
  // Once the list arrives, settle on a name from it: the only one, or the typed/linked one in its real casing.
  useEffect(() => {
    if (list.status !== 'ready' || !names.length) return;
    const want = place.project.trim().toLowerCase();
    const next = names.length === 1 ? names[0] : names.find((n) => n.toLowerCase() === want) || '';
    if (next !== place.project) onChange({ ...place, project: next });
  }, [list]);

  const label = <span className="block text-[12.5px] font-medium">Project</span>;
  if (list.status === 'idle' || list.status === 'loading') {
    return (
      <div>
        {label}
        <div className={cx(BOX, 'text-ink-3')}>
          {list.status === 'loading' ? (
            <>
              <Loader2 size={14} className="animate-spin" /> Loading projects...
            </>
          ) : (
            idleText
          )}
        </div>
      </div>
    );
  }
  if (list.status === 'ready' && names.length === 1) {
    return (
      <div>
        {label}
        <div className={BOX}>
          <span className="min-w-0 flex-1 truncate">{names[0]}</span>
          <span className="shrink-0 text-[11.5px] text-ink-3">The only project you can see</span>
        </div>
      </div>
    );
  }
  if (list.status === 'ready' && names.length > 1) {
    return (
      <div>
        {label}
        <Picker
          value={place.project}
          onSelect={(name) => onChange({ ...place, project: name })}
          width="max(var(--radix-popover-trigger-width), 280px)"
          placeholder="Search projects..."
          triggerClassName="mt-1.5 w-full !h-10 !border-line-strong !bg-panel"
          trigger={place.project ? <span className="text-ink">{place.project}</span> : <span className="text-ink-3">Choose a project ({names.length})</span>}
          groups={[{ heading: `Projects in ${place.org.trim()}`, items: list.projects.map((p) => ({ value: p.name, label: p.name, hint: p.description || null })) }]}
        />
      </div>
    );
  }
  return (
    <label className="block text-[12.5px] font-medium">
      Project
      <input value={place.project} onChange={(e) => onChange(typed(place, 'project', e.target.value))} spellCheck={false} placeholder="Project name" className={INPUT} />
      <span className="mt-1.5 block text-[12px] font-normal text-danger">{list.error || `No projects in ${place.org.trim()} that this token can see.`}</span>
    </label>
  );
}

export function PatForm({ reason, onDone }) {
  const qc = useQueryClient();
  const [pat, setPat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const askPlace = reason === 'setup_needed';
  const [place, setPlace] = useState({ org: '', project: '' });
  useEffect(() => {
    api('/api/connection')
      .then((c) => setPlace((p) => ({ org: p.org || c.org || '', project: p.project || c.project || '' })))
      .catch(() => {});
  }, []);
  // Projects come from the pasted token, so the project field fills in once org and token are there.
  const projects = useProjects(askPlace ? place.org : '', pat);
  // Then the token's scopes, so a missing one shows up here rather than as failures after connecting.
  const canCheck = !!pat.trim() && (!askPlace || (projects.status === 'ready' && !!place.project.trim()));
  const check = useScopeCheck(pat, askPlace ? place.org : '', askPlace ? place.project : '', canCheck);
  const missing = SCOPES.filter((s) => scopeState(s, check.scopes) === 'missing');
  const needed = missing.filter((s) => !s.optional);
  const extras = missing.filter((s) => s.optional);
  // Work items readable but not writable: everything shows, editing is hidden. Works, so it doesn't block connecting.
  const readOnly = check.scopes.some((r) => r.id === 'work-read' && r.ok) && check.scopes.some((r) => r.id === 'work-write' && !r.ok);
  const blocking = readOnly ? needed.filter((s) => !s.ids.includes('work-write')) : needed;
  const turnOn = extras.length + (readOnly ? 1 : 0);
  // First setup asks whether you write code (Settings > Developer); it follows the Code scope until you choose.
  const [devChoice, setDev] = useState(null);
  const devOn = devChoice ?? check.scopes.some((r) => r.id === 'code' && r.ok);
  // And whether you track your time (Settings > Time tracking): on unless you say otherwise.
  const [timeOn, setTime] = useState(true);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = askPlace ? { pat, ...place } : { pat };
      const res = await api('/api/pat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (askPlace) await api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ devFeatures: devOn, timeTracking: timeOn }) }).catch(() => {});
      toast.success(`Connected as ${displayName(res.me.displayName)}`);
      setPat('');
      onDone?.();
      await qc.resetQueries();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <span className="flex size-11 items-center justify-center rounded-xl bg-warn-soft text-warn">
        <KeyRound size={20} />
      </span>
      <h1 className="mt-4 font-display text-[26px] font-medium leading-tight">
        {reason === 'pat_rejected' ? 'Your access token stopped working' : 'Connect to Azure DevOps'}
      </h1>
      <p className="mt-2 text-[13.5px] text-ink-2">
        {reason === 'pat_rejected'
          ? 'Azure DevOps rejected the saved personal access token. It may have expired or been revoked. Paste a new one to keep going.'
          : askPlace
            ? 'Enter your organization and paste a personal access token, then pick the project. The token is checked against Azure DevOps and saved to this app\'s .env file on your machine.'
            : 'Paste a personal access token. It is checked against Azure DevOps, then saved to this app\'s .env file on your machine.'}
      </p>
      {askPlace && (
        <div className="mt-4">
          <OrgField place={place} onChange={setPlace} autoFocus />
        </div>
      )}
      <ol className="mt-4 space-y-1.5 text-[13px] text-ink-2">
        <li>
          1.{' '}
          <a href={tokensUrl(place.org)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent-text hover:underline">
            Create a token in Azure DevOps <ExternalLink size={12} />
          </a>
        </li>
        <li>
          2. Under Scopes, choose <strong className="font-medium text-ink">Custom defined</strong> and <strong className="font-medium text-ink">Show all scopes</strong>, then select:
          <span className="mt-1.5 flex flex-wrap gap-1.5">
            {SCOPES.filter((s) => !s.optional).map((s) => (
              <ScopeChip key={s.label} scope={s} results={check.scopes} />
            ))}
          </span>
          <span className="mt-2 block text-[12px] text-ink-3">Optional, for developer features:</span>
          <span className="mt-1 flex flex-wrap gap-1.5">
            {SCOPES.filter((s) => s.optional).map((s) => (
              <ScopeChip key={s.label} scope={s} results={check.scopes} />
            ))}
          </span>
        </li>
      </ol>
      <label htmlFor="pat" className="mt-5 block text-[12.5px] font-medium">Personal access token</label>
      <input
        id="pat"
        type="password"
        autoFocus={!askPlace}
        autoComplete="off"
        spellCheck={false}
        value={pat}
        onChange={(e) => setPat(e.target.value)}
        placeholder="Paste token"
        className="mt-1.5 h-10 w-full rounded-lg border border-line-strong bg-panel px-3 font-mono text-[13px] outline-none focus:border-accent-text"
      />
      {askPlace && (
        <div className="mt-4">
          <ProjectField place={place} onChange={setPlace} list={projects} idleText={place.org.trim() ? 'Fills in once you paste your token' : 'Fills in once you enter your organization and token'} />
        </div>
      )}
      {check.status === 'checking' && (
        <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-ink-3">
          <Loader2 size={13} className="animate-spin" /> Checking what this token can do...
        </p>
      )}
      {check.status === 'error' && <p className="mt-3 text-[12.5px] text-danger">{check.error}</p>}
      {check.status === 'done' && missing.length === 0 && (
        <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-ok">
          <CircleCheck size={13} /> This token has every scope Sprint Desk uses.
        </p>
      )}
      {check.status === 'done' && missing.length > 0 && (
        <div className={cx('mt-3 rounded-lg border px-3 py-2.5 text-[12.5px] text-ink', blocking.length ? 'border-warn/30 bg-warn-soft' : 'border-line bg-sunken/60')}>
          {blocking.length > 0 ? (
            <p>
              <strong className="font-medium">Sprint Desk needs {listOf(needed.map((s) => s.label))}.</strong> Add {needed.length === 1 ? 'it' : 'them'} to the token in Azure DevOps, then
              check again.
            </p>
          ) : readOnly ? (
            <p>
              <strong className="font-medium">Ready to connect, read only.</strong> This token can see work items but not change them, so Sprint Desk hides editing
              {extras.length ? `, and ${listOf(extras.map((s) => s.hides))}` : ''}.
            </p>
          ) : (
            <p>
              <strong className="font-medium">Ready to connect.</strong> Without {listOf(extras.map((s) => s.label.split(':')[0]))}, Sprint Desk hides{' '}
              {listOf(extras.map((s) => s.hides))}.
            </p>
          )}
          {blocking.length > 0 && extras.length > 0 && (
            <p className="mt-1 text-ink-2">
              {listOf(extras.map((s) => s.label.split(':')[0]))} {extras.length === 1 ? 'is' : 'are'} optional: without {extras.length === 1 ? 'it' : 'them'}, Sprint Desk hides {listOf(extras.map((s) => s.hides))}.
            </p>
          )}
          <p className="mt-1 text-ink-2">
            {blocking.length
              ? "The token itself stays the same, so there's nothing to paste again."
              : `To turn ${turnOn === 1 ? 'it' : 'them'} on, add the ${turnOn === 1 ? 'scope' : 'scopes'} to this token (if your access allows), then check again. Or connect now and add ${turnOn === 1 ? 'it' : 'them'} any time.`}
          </p>
          <span className="mt-2 flex items-center gap-3">
            <a href={tokensUrl(place.org)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
              Open your tokens <ExternalLink size={11} />
            </a>
            <Button type="button" size="sm" variant="ghost" onClick={check.recheck}>
              <RefreshCw size={13} /> Check again
            </Button>
          </span>
        </div>
      )}
      {askPlace && (
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-line px-3 py-2.5 text-[12.5px]">
          <input type="checkbox" checked={devOn} onChange={(e) => setDev(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
          <span>
            <span className="font-medium text-ink">I write code</span>
            <span className="block text-ink-3">Adds branches and a work log to cards, and pushes from your repositories.</span>
          </span>
        </label>
      )}
      {askPlace && (
        <label className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-lg border border-line px-3 py-2.5 text-[12.5px]">
          <input type="checkbox" checked={timeOn} onChange={(e) => setTime(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
          <span>
            <span className="font-medium text-ink">I track my time</span>
            <span className="block text-ink-3">Adds timers, logged hours and a Week page.</span>
          </span>
        </label>
      )}
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}
      <div className="mt-5 flex justify-end">
        <Button variant="primary" type="submit" disabled={!pat.trim() || (askPlace && (!place.org.trim() || !place.project.trim())) || busy}>
          {busy && <Loader2 size={14} className="animate-spin" />}
          {busy ? 'Checking...' : check.status !== 'done' || !missing.length ? 'Save and connect' : blocking.length ? 'Connect anyway' : readOnly && !extras.length ? 'Connect read only' : 'Connect without them'}
        </Button>
      </div>
    </form>
  );
}

/** Full-page prompt when there is no working token at startup. The top bar isn't there yet, so it carries its own light/dark switch. */
export function PatSetup({ reason, dark, onTheme }) {
  return (
    <div className="relative z-[1] flex h-full items-center justify-center p-6">
      <div className="relative w-full max-w-lg animate-rise rounded-2xl border border-line-strong bg-panel p-8 shadow-2xl">
        {onTheme && (
          <IconButton label={dark ? 'Light mode' : 'Dark mode'} onClick={onTheme} className="absolute top-4 right-4">
            {dark ? <Sun size={17} /> : <Moon size={17} />}
          </IconButton>
        )}
        <PatForm reason={reason} />
      </div>
    </div>
  );
}

/** Dialog for replacing the token mid-session (rejected token, or "Change token" in Settings). */
export function PatDialog({ open, onOpenChange, reason }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-[76] w-[min(500px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-7 shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <Dialog.Title className="sr-only">Azure DevOps access token</Dialog.Title>
          <Dialog.Close asChild>
            <IconButton label="Close" className="absolute top-4 right-4">
              <X size={17} />
            </IconButton>
          </Dialog.Close>
          <PatForm reason={reason} onDone={() => onOpenChange(false)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Settings: which organization and project Sprint Desk reads. A draft until Save; changing it reloads the app. */
export function ConnectionSettings({ config, onDirty }) {
  const saved = { org: config.org || '', project: config.project || '' };
  const [place, setPlace] = useState(saved);
  const latest = useRef(place);
  latest.current = place;
  const dirty = place.org.trim() !== saved.org || place.project.trim() !== saved.project;
  useEffect(() => {
    onDirty?.(
      dirty
        ? {
            save: async () => {
              const next = { org: latest.current.org.trim(), project: latest.current.project.trim() };
              // Throws on failure, so Settings stays open and shows why.
              await api('/api/pat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) });
              toast.success(`Switched to ${next.org} / ${next.project}`, { description: 'Reloading...' });
              setTimeout(() => window.location.reload(), 600);
            },
            discard: () => setPlace(saved),
          }
        : null,
    );
  }, [dirty, place.org, place.project]);
  useEffect(() => () => onDirty?.(null), []);
  // Settings already has a working token, so the list comes from the saved one.
  const projects = useProjects(place.org, null);
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2">
        <OrgField place={place} onChange={setPlace} />
        <ProjectField place={place} onChange={setPlace} list={projects} idleText="Enter the organization first" />
      </div>
      <p className="mt-2 text-[12px] text-ink-3">Your token must have access to the organization. Choosing a different project clears your team.</p>
    </div>
  );
}
