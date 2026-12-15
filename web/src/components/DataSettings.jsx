import { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api.js';
import { Button } from './ui.jsx';

// Browser-side preferences (theme, view choices) travel in the backup too. Keys that only make sense for
// the day or the tab they were written in stay behind.
const PREF_PREFIX = 'sd:';
const SKIP_PREF = /^sd:(worthDismissed:|settingsTab$|pushesSeen$)/;

function readPrefs() {
  const out = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(PREF_PREFIX) && !SKIP_PREF.test(k)) out[k] = localStorage.getItem(k);
    }
  } catch {}
  return out;
}

function writePrefs(prefs) {
  try {
    for (const [k, v] of Object.entries(prefs)) if (k.startsWith(PREF_PREFIX) && typeof v === 'string') localStorage.setItem(k, v);
  } catch {}
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'an unknown date');

/** Settings > Your data: download everything Sprint Desk keeps, or bring a backup back. */
export function DataSettings() {
  const file = useRef(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [parts, setParts] = useState({});

  const exportAll = async () => {
    setBusy(true);
    try {
      const data = { ...(await api('/api/backup')), prefs: readPrefs() };
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `sprint-desk-backup-${new Date().toISOString().slice(0, 10)}.json` });
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error("Couldn't export", { description: e.message });
    } finally {
      setBusy(false);
    }
  };

  const choose = async (f) => {
    if (!f) return;
    try {
      const backup = JSON.parse(await f.text());
      const summary = await api('/api/backup/inspect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(backup) });
      const prefs = backup.prefs && typeof backup.prefs === 'object' ? Object.keys(backup.prefs).length : 0;
      const options = [
        summary.timesheet && { id: 'timesheet', label: 'Hours', detail: `${plural(summary.timesheet.weeks, 'week')}, ${plural(summary.timesheet.entries, 'log entry', 'log entries')}` },
        summary.notes && { id: 'notes', label: 'Release notes', detail: plural(summary.notes.count, 'note') },
        summary.focus && { id: 'focus', label: 'Desk', detail: `${plural(summary.focus.pinned, 'pinned item')} in Now and Up next` },
        summary.worklog && { id: 'worklog', label: 'Work log', detail: `${plural(summary.worklog.entries, 'entry', 'entries')}, ${plural(summary.worklog.branches, 'saved branch', 'saved branches')}` },
        summary.settings && { id: 'settings', label: 'Settings', detail: 'Team, workflow, branch names, time tracking and notifications' },
        prefs > 0 && { id: 'prefs', label: 'Preferences in this browser', detail: 'Theme, texture and view choices' },
      ].filter(Boolean);
      setPending({ backup, summary, options, name: f.name });
      setParts(Object.fromEntries(options.map((o) => [o.id, true])));
    } catch (e) {
      toast.error("Couldn't read that file", { description: e instanceof SyntaxError ? "It isn't valid JSON." : e.message });
    } finally {
      if (file.current) file.current.value = '';
    }
  };

  const restore = async () => {
    const chosen = Object.keys(parts).filter((k) => parts[k]);
    const server = chosen.filter((k) => k !== 'prefs');
    setBusy(true);
    try {
      if (server.length) await api('/api/backup/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backup: pending.backup, parts: server }) });
      if (parts.prefs) writePrefs(pending.backup.prefs);
      location.reload();
    } catch (e) {
      toast.error("Couldn't import", { description: e.message });
      setBusy(false);
    }
  };

  const any = Object.values(parts).some(Boolean);
  return (
    <div className="space-y-4 text-[13px]">
      <section className="rounded-xl border border-line px-4 py-3.5">
        <div className="font-medium text-ink">Export</div>
        <p className="mt-0.5 text-ink-3">
          Your hours, release notes, Desk, work log and settings in one file. Your token isn't included.
        </p>
        <Button size="sm" className="mt-3" onClick={exportAll} disabled={busy}>
          <Download size={14} /> Export backup
        </Button>
      </section>

      <section className="rounded-xl border border-line px-4 py-3.5">
        <div className="font-medium text-ink">Import</div>
        <p className="mt-0.5 text-ink-3">Replaces what's here. What you have now is saved first.</p>
        <input ref={file} type="file" accept="application/json,.json" className="hidden" onChange={(e) => choose(e.target.files?.[0])} />
        {!pending ? (
          <Button size="sm" className="mt-3" onClick={() => file.current?.click()}>
            <Upload size={14} /> Choose a backup...
          </Button>
        ) : (
          <div className="mt-3 rounded-lg border border-line bg-panel p-3">
            <div className="text-[12.5px] text-ink-2">
              <span className="font-medium text-ink">{pending.name}</span>, exported {day(pending.summary.exportedAt)}
            </div>
            <div className="mt-2.5 space-y-2">
              {pending.options.map((o) => (
                <label key={o.id} className="flex cursor-pointer items-start gap-3">
                  <input type="checkbox" checked={!!parts[o.id]} onChange={(e) => setParts({ ...parts, [o.id]: e.target.checked })} className="mt-1 accent-[var(--accent)]" />
                  <span>
                    <span className="font-medium text-ink">{o.label}</span>
                    <span className="block text-[12px] text-ink-3">{o.detail}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2 border-t border-line pt-3">
              <span className="text-[12px] text-ink-3">The page reloads afterwards.</span>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPending(null)} disabled={busy}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" onClick={restore} disabled={busy || !any}>
                {busy ? 'Importing...' : 'Replace with backup'}
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
