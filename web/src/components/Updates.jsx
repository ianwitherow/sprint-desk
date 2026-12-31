import { Fragment, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleArrowUp, CircleCheck, Download, ExternalLink, Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { api, useSaveConfig } from '../lib/api.js';
import { permission } from '../lib/notify.js';
import { cx, load, save, timeAgo } from '../lib/util.js';
import { Button } from './ui.jsx';

// Updates (lib/updates.js on the server): the notice when a release is out, the one after an update landed, and
// Settings > Updates. Windows installs update by running the new Setup; macOS and Linux installs (install.sh) update
// in place; a source checkout updates with git.

const MIN = 60 * 1000;

export const useUpdates = (poll) =>
  useQuery({ queryKey: ['updates'], queryFn: () => api('/api/updates'), staleTime: 10 * MIN, refetchInterval: poll || 60 * MIN, retry: poll ? true : 1 });

/** How this copy runs, in a few words. */
function howItRuns(install) {
  if (!install) return null;
  return (
    {
      iis: 'Runs in IIS',
      service: 'Runs as a Windows service',
      signin: 'Starts when you sign in',
      login: 'Starts when you log in',
      console: 'Runs when you start it',
    }[install.mode] || 'Installed'
  );
}

/**
 * Says once per version (per browser) that a new release is out, and once that an update landed. A browser
 * notification too when the page is in the background and notifications are allowed.
 */
export function UpdateNotice({ onOpen }) {
  const { data } = useUpdates();
  const current = data?.current;
  const latest = data?.newer && data.checks ? data.latest.version : null;
  useEffect(() => {
    if (!current) return;
    const last = load('lastVersion', null);
    if (last && last !== current) toast(`Updated to Sprint Desk ${current}`, { id: 'updated', duration: 12000, action: { label: "What's new", onClick: onOpen } });
    if (last !== current) save('lastVersion', current);
  }, [current, onOpen]);
  useEffect(() => {
    if (!latest || load('updateAnnounced', null) === latest) return;
    save('updateAnnounced', latest);
    toast(`Sprint Desk ${latest} is available`, { id: 'update-available', duration: 20000, action: { label: "What's new", onClick: onOpen } });
    if (document.hidden && permission() === 'granted') {
      const n = new Notification(`Sprint Desk ${latest} is available`, { body: 'Click to see what changed.', tag: 'sprint-desk-update' });
      n.onclick = () => (window.focus(), onOpen(), n.close());
    }
  }, [latest, onOpen]);
  return null;
}

/** Whether to mark Settings: a newer release is out. */
export function useUpdateDot() {
  const { data } = useUpdates();
  return !!(data?.newer && data.checks);
}

// Release notes are Markdown from GitHub: shown as text, with headings, bullets and **bold**, never as HTML.
function inline(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .split(/(\*\*[^*]+\*\*|`[^`]+`)/)
    .map((part, i) =>
      part.startsWith('**') ? (
        <strong key={i} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      ) : part.startsWith('`') ? (
        <code key={i} className="font-mono text-[12px]">
          {part.slice(1, -1)}
        </code>
      ) : (
        <Fragment key={i}>{part}</Fragment>
      ),
    );
}

function Notes({ text }) {
  const [all, setAll] = useState(false);
  // The notes open with "## What's new", which the heading above them already says.
  const lines = text.replace(/\r/g, '').replace(/^\s*#{1,6}\s*what's new\s*\n/i, '').split('\n');
  const long = lines.length > 14;
  return (
    <div>
      <div className={cx('space-y-1 text-[12.5px] leading-relaxed text-ink-2', long && !all && 'max-h-[16.5em] overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]')}>
        {lines.map((l, i) => {
          const h = /^#{1,6}\s+(.*)$/.exec(l);
          if (h)
            return (
              <p key={i} className="pt-1.5 text-[12px] font-semibold tracking-wide text-ink">
                {inline(h[1])}
              </p>
            );
          const b = /^\s*[-*]\s+(.*)$/.exec(l);
          if (b)
            return (
              <p key={i} className="flex gap-2 pl-1">
                <span className="text-ink-3">•</span>
                <span className="min-w-0">{inline(b[1])}</span>
              </p>
            );
          return l.trim() ? <p key={i}>{inline(l)}</p> : null;
        })}
      </div>
      {long && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-1 text-[12px] text-ink-3 hover:text-ink hover:underline">
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

const pct = (i) => (i?.total ? ` ${Math.round((100 * i.got) / i.total)}%` : '');
const PHASES = { download: 'Downloading', unpack: 'Unpacking', node: 'Getting Node.js', restart: 'Restarting', setup: 'Setup is updating' };

/** Settings > Updates. */
export function UpdateSettings({ config }) {
  const saveConfig = useSaveConfig();
  const qc = useQueryClient();
  const [target, setTarget] = useState(null);
  const q = useUpdates(target ? 1500 : null);
  const d = q.data;
  const check = useMutation({ mutationFn: () => api('/api/updates/check', { method: 'POST' }), onSuccess: (r) => qc.setQueryData(['updates'], r) });
  const install = useMutation({
    mutationFn: () => api('/api/updates/install', { method: 'POST' }),
    onMutate: () => setTarget(d?.latest?.version),
    onError: () => setTarget(null),
  });
  // An in-place update restarts the server: once the new release answers, load it.
  const reloaded = useRef(false);
  useEffect(() => {
    if (target && d?.current === target && !reloaded.current) {
      reloaded.current = true;
      location.reload();
    }
  }, [target, d?.current]);
  const checks = config.updateChecks !== false;
  const latest = d?.latest;
  // What's new in this version (when no newer one is out to show instead), for the notice's What's new after an update.
  const notes = useQuery({ queryKey: ['update-notes', d?.current], queryFn: () => api('/api/updates/notes'), enabled: !!d && !d.newer && checks, staleTime: Infinity, retry: 1 }).data;
  const busy = check.isPending || q.isFetching;

  return (
    <div className="space-y-5 text-[13px]">
      <div>
        <div className="flex items-baseline gap-3">
          <span className="font-display text-[20px] font-medium text-ink">Sprint Desk {d?.current || ''}</span>
          {d && (
            <span className="text-[12.5px] text-ink-3">
              {d.install ? `${howItRuns(d.install)}, at ${d.install.url}` : 'Running from a source folder'}
            </span>
          )}
        </div>
        {d?.repoPage && (
          <a href={d.repoPage} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-[12.5px] text-accent-text underline-offset-2 hover:underline">
            {d.repoPage.replace(/^https:\/\//, '')} <ExternalLink size={11} />
          </a>
        )}
      </div>

      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" checked={checks} onChange={(e) => saveConfig.mutate({ updateChecks: e.target.checked })} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          <span className="text-ink-2">Check for updates</span>
          <span className="block text-[12px] text-ink-3">Asks GitHub every few hours, and says when a new version is out.</span>
        </span>
      </label>

      <div className="rounded-xl border border-line bg-panel p-4">
        {!d ? (
          <p className="flex items-center gap-2 text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Loading…
          </p>
        ) : d.newer ? (
          <div className="space-y-3">
            <div className="flex items-baseline gap-2">
              <span className="flex h-[1lh] items-center self-start">
                <CircleArrowUp size={16} className="text-accent-text" />
              </span>
              <span className="font-medium text-ink">Sprint Desk {latest.version} is available</span>
              {latest.publishedAt && <span className="text-[12px] text-ink-3">{timeAgo(latest.publishedAt)}</span>}
            </div>
            {latest.notes && <Notes text={latest.notes} />}
            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
              {d.inPlace ? (
                <>
                  <Button variant="primary" onClick={() => install.mutate()} disabled={!!target}>
                    {target ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                    {target ? `${PHASES[d.installing?.phase] || 'Updating'}${d.installing?.phase === 'download' ? pct(d.installing) : ''}…` : 'Update now'}
                  </Button>
                  {!target && <span className="text-[12px] text-ink-3">Restarts Sprint Desk; open pages reload.</span>}
                </>
              ) : d.install && d.platform === 'win32' ? (
                <>
                  <Button variant="primary" href={latest.setup?.url || d.releasesPage} target={latest.setup ? '_self' : '_blank'}>
                    <Download size={14} /> Download Setup
                  </Button>
                  <span className="text-[12px] text-ink-3">Run it and press Update.</span>
                </>
              ) : (
                <span className="text-[12.5px] text-ink-3">
                  Update this copy with <code className="font-mono text-[12px] text-ink-2">git pull</code> and <code className="font-mono text-[12px] text-ink-2">npm run build</code>.
                </span>
              )}
              <a href={latest.url || d.releasesPage} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink hover:underline">
                Release page <ExternalLink size={11} />
              </a>
            </div>
            {(install.error || d.installing?.error) && <p className="text-[12.5px] text-danger">{install.error?.message || d.installing.error}</p>}
          </div>
        ) : (
          <div className="flex items-baseline gap-2">
            <span className="flex h-[1lh] items-center self-start">
              {d.error ? <TriangleAlert size={15} className="text-warn" /> : <CircleCheck size={15} className="text-ok" />}
            </span>
            <span className="min-w-0 flex-1 text-ink-2">{d.error || (d.checkedAt ? "You have the latest version." : 'Not checked yet.')}</span>
          </div>
        )}
        {d && !target && (
          <div className="mt-3 flex items-center gap-3 text-[12px] text-ink-3">
            {/* Centered, not baseline: the button's baseline is its icon's bottom edge. The text sizes match, so the words line up. */}
            <span>{d.checkedAt ? `Checked ${timeAgo(d.checkedAt)}` : ''}</span>
            <Button size="sm" variant="ghost" onClick={() => check.mutate()} disabled={busy} className="ml-auto">
              <RefreshCw size={12} className={cx(busy && 'animate-spin')} /> Check now
            </Button>
          </div>
        )}
      </div>

      {d && !d.newer && notes?.notes && (
        <section className="space-y-2">
          <div className="flex items-baseline gap-2">
            <h3 className="font-medium text-ink">What's new in {notes.version}</h3>
            {notes.publishedAt && <span className="text-[12px] text-ink-3">{timeAgo(notes.publishedAt)}</span>}
            {notes.url && (
              <a href={notes.url} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink hover:underline">
                Release page <ExternalLink size={11} />
              </a>
            )}
          </div>
          <Notes text={notes.notes} />
        </section>
      )}
    </div>
  );
}
