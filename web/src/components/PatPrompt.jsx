import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, KeyRound, Loader2, Moon, Sun, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api.js';
import { displayName } from '../lib/util.js';
import { Button, IconButton } from './ui.jsx';

const SCOPES = ['Work Items: Read & Write', 'Code: Read', 'Project and Team: Read'];
const tokensUrl = (org) => (org ? `https://dev.azure.com/${encodeURIComponent(org)}/_usersSettings/tokens` : 'https://aex.dev.azure.com/');
const INPUT = 'mt-1.5 h-10 w-full rounded-lg border border-line-strong bg-panel px-3 text-[13px] outline-none focus:border-accent-text';

/** Organization and project from a pasted Azure DevOps link (dev.azure.com/org/project or org.visualstudio.com/project). */
export function parsePlace(text) {
  const t = text.trim();
  let m = t.match(/dev\.azure\.com\/([^/?#\s]+)(?:\/([^/?#\s]+))?/i);
  if (m) return { org: decodeURIComponent(m[1]), project: m[2] && !m[2].startsWith('_') ? decodeURIComponent(m[2]) : '' };
  m = t.match(/([\w-]+)\.visualstudio\.com(?:\/([^/?#\s]+))?/i);
  if (m) return { org: m[1], project: m[2] && !m[2].startsWith('_') ? decodeURIComponent(m[2]) : '' };
  return null;
}

/** Organization and project inputs; pasting a link into either fills both. */
function PlaceFields({ place, onChange }) {
  const set = (key) => (e) => {
    const parsed = parsePlace(e.target.value);
    onChange(parsed ? { org: parsed.org, project: parsed.project || place.project } : { ...place, [key]: e.target.value });
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block text-[12.5px] font-medium">
        Organization
        <input value={place.org} onChange={set('org')} spellCheck={false} placeholder="your-org, or paste a link" className={INPUT} />
      </label>
      <label className="block text-[12.5px] font-medium">
        Project
        <input value={place.project} onChange={set('project')} spellCheck={false} placeholder="Project name" className={INPUT} />
      </label>
    </div>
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

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = askPlace ? { pat, ...place } : { pat };
      const res = await api('/api/pat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
            ? 'Tell Sprint Desk where your work lives and paste a personal access token. Both are checked against Azure DevOps; the token is saved to this app\'s .env file on your machine.'
            : 'Paste a personal access token. It is checked against Azure DevOps, then saved to this app\'s .env file on your machine.'}
      </p>
      {askPlace && (
        <div className="mt-4">
          <PlaceFields place={place} onChange={setPlace} />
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
          2. Give it these scopes:
          <span className="mt-1.5 flex flex-wrap gap-1.5">
            {SCOPES.map((s) => (
              <span key={s} className="rounded-md bg-sunken px-2 py-0.5 text-[12px] text-ink-2">{s}</span>
            ))}
          </span>
        </li>
      </ol>
      <label htmlFor="pat" className="mt-5 block text-[12.5px] font-medium">Personal access token</label>
      <input
        id="pat"
        type="password"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        value={pat}
        onChange={(e) => setPat(e.target.value)}
        placeholder="Paste token"
        className="mt-1.5 h-10 w-full rounded-lg border border-line-strong bg-panel px-3 font-mono text-[13px] outline-none focus:border-accent-text"
      />
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}
      <div className="mt-5 flex justify-end">
        <Button variant="primary" type="submit" disabled={!pat.trim() || (askPlace && (!place.org.trim() || !place.project.trim())) || busy}>
          {busy && <Loader2 size={14} className="animate-spin" />}
          {busy ? 'Checking...' : 'Save and connect'}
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
        <Dialog.Overlay className="fixed inset-0 z-[75] bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-[76] w-[min(500px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-7 shadow-2xl data-[state=open]:animate-rise"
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
              try {
                await api('/api/pat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) });
                toast.success(`Switched to ${next.org} / ${next.project}`, { description: 'Reloading...' });
                setTimeout(() => window.location.reload(), 600);
              } catch (e) {
                toast.error("Couldn't switch", { description: e.message });
              }
            },
            discard: () => setPlace(saved),
          }
        : null,
    );
  }, [dirty, place.org, place.project]);
  useEffect(() => () => onDirty?.(null), []);
  return (
    <div>
      <PlaceFields place={place} onChange={setPlace} />
      <p className="mt-2 text-[12px] text-ink-3">Your token must have access to the organization. Choosing a different project clears your team.</p>
    </div>
  );
}
