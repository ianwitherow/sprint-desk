import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, ChevronRight, Copy, GitBranch, MoreHorizontal, SquareTerminal, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../lib/api.js';
import { cx, timeAgo } from '../lib/util.js';
import { record } from '../lib/undo.js';
import { SectionLabel, Tip, Truncate, useCollapsed } from './ui.jsx';

export const useSessions = (enabled = true) =>
  useQuery({ queryKey: ['sessions'], queryFn: () => api('/api/sessions'), refetchInterval: 20000, enabled });

/** Map of work item id -> [{ session, link }], newest activity first (sessions arrive sorted). */
export function sessionsByItem(sessions) {
  const m = new Map();
  for (const s of sessions || []) {
    for (const link of s.items || []) {
      if (!m.has(link.id)) m.set(link.id, []);
      m.get(link.id).push({ session: s, link });
    }
  }
  return m;
}

const STATUS = {
  active: { label: 'Active', dot: 'bg-ok', text: 'text-ok' },
  idle: { label: 'Idle', dot: 'bg-warn', text: 'text-warn' },
  closed: { label: 'Closed', dot: 'bg-line-strong', text: 'text-ink-3' },
};

const folder = (dir) => (dir || '').split('/').filter(Boolean).pop() || dir;
const resumeCmd = (s) => `cd '${s.dir}' && claude --resume ${s.id}`;
const newTabCmd = (s, itemId) =>
  `wt.exe -w 0 nt --title "#${itemId}" wsl.exe ${s.distro ? `-d ${s.distro} ` : ''}--cd "${s.dir}" -e bash -lic "claude --resume ${s.id}"`;

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${label}`, { description: text });
  } catch {
    toast.error('Clipboard unavailable');
  }
}

/** Small terminal glyph on tree rows that have an open Claude session. */
export function SessionBadge({ entries }) {
  const open = (entries || []).filter((e) => e.session.status !== 'closed');
  if (!open.length) return null;
  const active = open.some((e) => e.session.status === 'active');
  return (
    <Tip content={`${open.length} Claude session${open.length === 1 ? '' : 's'} open on this item (${active ? 'active' : 'idle'})`}>
      <span className={cx('inline-flex shrink-0 items-center gap-0.5 text-[10.5px] font-mono', active ? 'text-ok' : 'text-warn')}>
        <SquareTerminal size={13} />
        {open.length > 1 && open.length}
      </span>
    </Tip>
  );
}

function SessionRow({ session: s, link, itemId }) {
  const qc = useQueryClient();
  const st = STATUS[s.status] || STATUS.closed;
  const ping = useMutation({
    mutationFn: () => api(`/api/sessions/${s.id}/ping`, { method: 'POST' }),
    onSuccess: () => toast('Look for the ringing tab', { description: 'Its Windows Terminal tab rings and shows a spinning progress ring for a few seconds.' }),
    onError: (e) => toast.error("Couldn't reach that session", { description: e.message }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sessions'] });
  const forget = useMutation({
    mutationFn: () => api(`/api/sessions/${s.id}`, { method: 'DELETE' }),
    onSuccess: (r) => {
      refresh();
      if (!r?.session) return;
      const fail = (e) => toast.error("Couldn't change the session", { description: e.message });
      const name = s.note || s.title || 'Untitled session';
      record(
        'Forgot a session',
        {
          undo: () => api('/api/sessions/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session: r.session }) }).then(refresh, fail),
          redo: () => api(`/api/sessions/${s.id}`, { method: 'DELETE' }).then(refresh, fail),
        },
        { title: 'Session forgotten', description: name },
      );
    },
    onError: (e) => toast.error("Couldn't forget the session", { description: e.message }),
  });
  const last = s.lastActivity || s.lastSeen;

  return (
    <li className="rounded-xl border border-line bg-raised/60 px-3.5 py-2.5">
      <div className="flex items-start gap-2.5">
        <span className={cx('mt-1.5 size-2 shrink-0 rounded-full', st.dot, s.status === 'active' && 'live-dot')} />
        <div className="min-w-0 flex-1">
          <Truncate as="div" lines={2} className="text-[13px] text-ink">{s.note || s.title || 'Untitled session'}</Truncate>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-3">
            <span className={st.text}>{st.label}</span>
            <span>·</span>
            <Tip content={s.dir}>
              <span className="font-mono">{folder(s.dir)}</span>
            </Tip>
            {s.branch && (
              <span className="inline-flex items-center gap-1 font-mono">
                <GitBranch size={11} />
                {s.branch}
              </span>
            )}
            <span>·</span>
            <Tip content={new Date(last).toLocaleString()}>
              <span>{s.status === 'closed' ? `last used ${timeAgo(last)}` : `active ${timeAgo(last)}`}</span>
            </Tip>
            {link.how === 'viewed' && (
              <Tip content="The session looked this item up but did not say it was working on it">
                <span className="rounded bg-sunken px-1">looked up</span>
              </Tip>
            )}
          </div>
          {s.note && s.title && <Truncate as="div" className="mt-1 text-[11.5px] text-ink-3">“{s.title}”</Truncate>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {s.status !== 'closed' && (
            <Tip content="Make its terminal tab ring so you can find it">
              <button type="button" onClick={() => ping.mutate()} className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-2.5 text-[12px] text-ink hover:border-ink-3">
                <BellRing size={13} /> Find tab
              </button>
            </Tip>
          )}
          <Tip content={resumeCmd(s)}>
            <button type="button" onClick={() => copy(resumeCmd(s), 'resume command')} className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-2.5 text-[12px] text-ink hover:border-ink-3">
              <Copy size={12} /> Resume
            </button>
          </Tip>
          <Popover.Root>
            <Popover.Trigger asChild>
              <button type="button" aria-label="More" className="inline-flex size-7 items-center justify-center rounded-lg text-ink-3 hover:bg-hover hover:text-ink">
                <MoreHorizontal size={15} />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={4} className="z-[80] w-[260px] rounded-xl border border-line-strong bg-raised p-1.5 text-[12.5px] shadow-2xl shadow-black/25 data-[state=open]:animate-rise">
                <button type="button" onClick={() => copy(newTabCmd(s, itemId), 'new-tab command')} className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-hover">
                  <SquareTerminal size={14} className="mt-0.5 shrink-0 text-ink-3" />
                  <span>
                    Copy "open in new tab" command
                    <span className="block text-[11px] text-ink-3">Paste into Win+R or PowerShell to resume in a new Windows Terminal tab.</span>
                  </span>
                </button>
                <button type="button" onClick={() => copy(s.id, 'session id')} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-hover">
                  <Copy size={14} className="shrink-0 text-ink-3" /> Copy session id
                </button>
                <button type="button" onClick={() => forget.mutate()} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-danger hover:bg-hover">
                  <Trash2 size={14} className="shrink-0" /> Forget this session
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>
    </li>
  );
}

/** Claude Code sessions linked to a work item: open ones first, closed ones as history. */
export function SessionsSection({ entries, itemId }) {
  const [showHistory, setShowHistory] = useState(false);
  const [folded, toggle] = useCollapsed('sessions');
  if (!entries?.length) return null;
  const open = entries.filter((e) => e.session.status !== 'closed');
  const closed = entries.filter((e) => e.session.status === 'closed');
  return (
    <section className="mt-8">
      <SectionLabel className={folded ? '' : 'mb-3'} collapsed={folded} onToggle={toggle}>
        <SquareTerminal size={12} /> Claude sessions
        <span className="rounded-full bg-sunken px-1.5 py-px font-mono text-[10.5px] tracking-normal text-ink-2">{entries.length}</span>
      </SectionLabel>
      {!folded && open.length > 0 && (
        <ul className="space-y-2">
          {open.map((e) => (
            <SessionRow key={e.session.id} {...e} itemId={itemId} />
          ))}
        </ul>
      )}
      {!folded && closed.length > 0 && (
        <div className={cx(open.length > 0 && 'mt-2')}>
          <button type="button" onClick={() => setShowHistory(!showHistory)} className="flex items-center gap-1.5 text-[12px] text-ink-3 hover:text-ink">
            <ChevronRight size={13} className={cx('transition-transform', showHistory && 'rotate-90')} />
            {open.length ? `Earlier sessions (${closed.length})` : `${closed.length} earlier session${closed.length === 1 ? '' : 's'}`}
          </button>
          {showHistory && (
            <ul className="mt-2 space-y-2">
              {closed.map((e) => (
                <SessionRow key={e.session.id} {...e} itemId={itemId} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
