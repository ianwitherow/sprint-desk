import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, KeyRound, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api.js';
import { displayName } from '../lib/util.js';
import { Button, IconButton } from './ui.jsx';

const TOKENS_URL = 'https://dev.azure.com/your-org/_usersSettings/tokens';
const SCOPES = ['Work Items: Read & Write', 'Code: Read', 'Project and Team: Read'];

export function PatForm({ reason, onDone }) {
  const qc = useQueryClient();
  const [pat, setPat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api('/api/pat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pat }) });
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
          : 'Paste a personal access token. It is checked against Azure DevOps, then saved to this app\'s .env file on your machine.'}
      </p>
      <ol className="mt-4 space-y-1.5 text-[13px] text-ink-2">
        <li>
          1.{' '}
          <a href={TOKENS_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent-text hover:underline">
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
        <Button variant="primary" type="submit" disabled={!pat.trim() || busy}>
          {busy && <Loader2 size={14} className="animate-spin" />}
          {busy ? 'Checking...' : 'Save and connect'}
        </Button>
      </div>
    </form>
  );
}

/** Full-page prompt when there is no working token at startup. */
export function PatSetup({ reason }) {
  return (
    <div className="relative z-[1] flex h-full items-center justify-center p-6">
      <div className="w-full max-w-lg animate-rise rounded-2xl border border-line-strong bg-panel p-8 shadow-2xl">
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
