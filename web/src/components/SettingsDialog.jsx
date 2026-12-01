import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, ChevronRight, Columns3, Timer, GitBranch, KeyRound, Monitor, Moon, Palette, Sun, UserPlus, Users, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api, useSaveConfig } from '../lib/api.js';
import { SCHEMES, TEXTURES } from '../lib/theme.js';
import { cx, displayName, load, save } from '../lib/util.js';
import { Avatar, Button, IconButton, Truncate } from './ui.jsx';
import { Picker } from './Picker.jsx';
import { BranchSettings } from './BranchSettings.jsx';
import { WorkflowSettings } from './WorkflowSettings.jsx';

const TABS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'team', label: 'My team', icon: Users },
  { id: 'workflow', label: 'Workflow', icon: Columns3 },
  { id: 'branches', label: 'Branch names', icon: GitBranch },
  { id: 'time', label: 'Time tracking', icon: Timer },
  { id: 'connection', label: 'Azure DevOps', icon: KeyRound },
];
const MODES = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
];

function SchemeCard({ scheme, active, dark, onClick }) {
  const [bg, panel, accent] = dark ? scheme.dark : scheme.light;
  const ink = dark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.7)';
  const faint = dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.1)';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        'group relative overflow-hidden rounded-xl border-2 text-left transition-all',
        active ? 'border-accent-text' : 'border-line hover:border-line-strong',
      )}
    >
      <div className="h-[74px] p-2.5" style={{ background: bg }}>
        <div className="flex h-full flex-col gap-1.5 rounded-md p-2" style={{ background: panel, boxShadow: `inset 0 0 0 1px ${faint}` }}>
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-10 rounded-full" style={{ background: ink }} />
            <span className="ml-auto h-3 w-6 rounded-full" style={{ background: accent }} />
          </div>
          <span className="h-1 w-16 rounded-full" style={{ background: faint }} />
          <div className="mt-auto flex h-1.5 overflow-hidden rounded-full" style={{ background: faint }}>
            <span className="w-1/4" style={{ background: accent }} />
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 bg-raised px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-ink">{scheme.name}</div>
          <Truncate as="div" className="text-[11px] text-ink-3">{scheme.blurb}</Truncate>
        </div>
        {active && (
          <span className="flex size-5 items-center justify-center rounded-full bg-accent text-accent-ink">
            <Check size={12} strokeWidth={3} />
          </span>
        )}
      </div>
    </button>
  );
}

/** The people you work with, shown in the top-bar person picker. Independent of Azure's team membership. */
function MyTeam({ config, team, sprintPeople, open }) {
  const save = useSaveConfig();
  const members = useQuery({
    queryKey: ['team-members', team],
    queryFn: () => api(`/api/team-members?team=${encodeURIComponent(team)}`),
    enabled: open && !!team,
    staleTime: 30 * 60 * 1000,
  }).data || [];
  const people = config.people || [];
  const taken = new Set([config.me?.id, ...people.map((p) => p.id)]);
  const add = (p) => save.mutate({ people: [...people, { id: p.id, displayName: p.displayName, uniqueName: p.uniqueName || '' }] });
  const remove = (id) => save.mutate({ people: people.filter((p) => p.id !== id) });
  const item = (p) => ({
    value: p.id,
    label: displayName(p.displayName),
    hint: p.uniqueName || null,
    keywords: [p.displayName, p.uniqueName || ''],
    icon: <Avatar person={p} size={22} ring={false} />,
    person: p,
  });
  const fromSprint = sprintPeople.filter((p) => !taken.has(p.id));
  const fromTeam = members.filter((p) => !taken.has(p.id) && !fromSprint.some((s) => s.id === p.id));
  const all = [...fromSprint, ...fromTeam];

  return (
    <div>
      {people.length > 0 && (
        <ul className="mb-2 divide-y divide-line overflow-hidden rounded-xl border border-line">
          {people.map((p) => (
            <li key={p.id} className="flex items-center gap-3 bg-panel px-3 py-2">
              <Avatar person={p} size={26} ring={false} />
              <div className="min-w-0 flex-1">
                <Truncate as="div" className="text-[13px] text-ink">{displayName(p.displayName)}</Truncate>
                {p.uniqueName && <Truncate as="div" className="text-[11.5px] text-ink-3">{p.uniqueName}</Truncate>}
              </div>
              <IconButton label={`Remove ${displayName(p.displayName)}`} className="size-7" onClick={() => remove(p.id)}>
                <X size={14} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <Picker
        value={null}
        onSelect={(id) => {
          const p = all.find((x) => x.id === id);
          if (p) add(p);
        }}
        width={360}
        placeholder="Search people..."
        triggerClassName="w-full"
        trigger={
          <span className="flex items-center gap-2 text-ink-2">
            <UserPlus size={14} /> Add a teammate
          </span>
        }
        groups={[
          { heading: 'Assigned in this sprint', items: fromSprint.map(item) },
          { heading: `${team || 'Team'} members in Azure DevOps`, items: fromTeam.map(item) },
        ]}
      />
      <p className="mt-2 text-[12px] text-ink-3">These people appear in the top-bar picker so you can switch to their view of the sprint.</p>
    </div>
  );
}

const CHECK_IN_OPTIONS = [
  [0, 'Off'],
  [1, '1 hour'],
  [1.5, '1.5 hours'],
  [2, '2 hours'],
  [3, '3 hours'],
  [4, '4 hours'],
];

function TimeSettings({ config }) {
  const saveConfig = useSaveConfig();
  const [notify, setNotify] = useState(() => load('timerNotify', false));
  const [eod, setEod] = useState(config.timerEndOfDay ?? '18:00');
  const hours = config.timerCheckInHours ?? 2;
  const toggleNotify = async (on) => {
    if (on && 'Notification' in window && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') return;
    }
    setNotify(on);
    save('timerNotify', on);
  };
  return (
    <div className="space-y-5 text-[13px]">
      <p className="text-[12.5px] leading-relaxed text-ink-3">
        A running timer checks in so a forgotten one doesn't log a whole afternoon. When it's due you can keep going, say when you stopped, log a set amount, or switch items.
        Esc keeps it running and asks again after the same interval.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-[160px] text-ink-2">Check in after</span>
        <select
          value={hours}
          onChange={(e) => saveConfig.mutate({ timerCheckInHours: Number(e.target.value) })}
          className="h-8 rounded-lg border border-line-strong bg-panel px-2 outline-none focus:border-accent-text"
        >
          {CHECK_IN_OPTIONS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-[160px] text-ink-2">Also at the end of the day</span>
        <input
          type="time"
          value={eod}
          onChange={(e) => setEod(e.target.value)}
          onBlur={() => eod !== (config.timerEndOfDay ?? '') && saveConfig.mutate({ timerEndOfDay: eod })}
          className="h-8 rounded-lg border border-line-strong bg-panel px-2 font-mono outline-none focus:border-accent-text"
        />
        {eod && (
          <button type="button" onClick={() => (setEod(''), saveConfig.mutate({ timerEndOfDay: '' }))} className="text-[12px] text-ink-3 hover:text-ink hover:underline">
            Turn off
          </button>
        )}
      </div>
      <label className="flex cursor-pointer items-center gap-3">
        <input type="checkbox" checked={notify} onChange={(e) => toggleNotify(e.target.checked)} className="accent-[var(--accent)]" />
        <span className="text-ink-2">Show a browser notification when a check-in is due and Sprint Desk is in the background</span>
      </label>
      <p className="text-[12px] text-ink-3">New settings apply from the next check-in or the next timer you start.</p>
    </div>
  );
}

export function SettingsDialog({ open, onOpenChange, config, theme, onChangePat, team, sprintPeople = [], sampleItems = [] }) {
  const [tab, setTab] = useState(() => load('settingsTab', 'appearance'));
  const [texturesOpen, setTexturesOpen] = useState(false);
  const chooseTab = (t) => (setTab(t), save('settingsTab', t));
  return (
    <Dialog.Root
      open={open}
      onOpenChange={onOpenChange}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            e.currentTarget.focus();
          }}
          className="fixed top-1/2 left-1/2 z-[71] max-h-[calc(100vh-32px)] outline-none h-[min(720px,calc(100vh-32px))] w-[min(880px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex flex-col overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-2xl data-[state=open]:animate-rise"
        >
          <div className="flex shrink-0 items-center px-6 pt-6 pb-2">
            <Dialog.Title className="font-display text-[24px] font-medium">Settings</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close" className="ml-auto">
                <X size={17} />
              </IconButton>
            </Dialog.Close>
          </div>

          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <nav aria-label="Settings sections" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-line px-3 py-2 sm:w-[190px] sm:flex-col sm:border-r sm:border-b-0 sm:py-3">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-current={tab === t.id ? 'page' : undefined}
                  onClick={() => chooseTab(t.id)}
                  className={cx(
                    'flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-3 text-left text-[13px] font-medium transition-colors',
                    tab === t.id ? 'bg-sunken text-ink' : 'text-ink-3 hover:bg-hover hover:text-ink',
                  )}
                >
                  <t.icon size={15} className="shrink-0" /> {t.label}
                </button>
              ))}
            </nav>
            <div key={tab} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">
              <h3 className="mb-4 font-display text-[19px] font-medium text-ink">{TABS.find((t) => t.id === tab).label}</h3>
              {tab === 'appearance' && (
                <>
          <div role="radiogroup" aria-label="Mode" className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={theme.mode === m.id}
                onClick={() => theme.setMode(m.id)}
                className={cx(
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-[12.5px] font-medium transition-colors',
                  theme.mode === m.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
                )}
              >
                <m.icon size={13} /> {m.label}
              </button>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {SCHEMES.map((s) => (
              <SchemeCard key={s.id} scheme={s} dark={theme.dark} active={theme.scheme === s.id} onClick={() => theme.setScheme(s.id)} />
            ))}
          </div>
          <div className="mt-5 rounded-xl border border-line">
            <button
              type="button"
              aria-expanded={texturesOpen}
              onClick={() => setTexturesOpen((o) => !o)}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] font-medium text-ink"
            >
              <ChevronRight size={15} className={cx('shrink-0 text-ink-3 transition-transform', texturesOpen && 'rotate-90')} />
              Background texture
              <span className="ml-auto text-[12.5px] font-normal text-ink-3">{TEXTURES.find((t) => t.id === theme.texture)?.name}</span>
            </button>
            {texturesOpen && (
              <div className="border-t border-line p-3">
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {TEXTURES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={theme.texture === t.id}
                      onClick={() => theme.setTexture(t.id)}
                      className={cx(
                        'overflow-hidden rounded-lg border-2 text-left transition-colors',
                        theme.texture === t.id ? 'border-accent-text' : 'border-line hover:border-line-strong',
                      )}
                    >
                      <span
                        className="block h-14"
                        style={{
                          backgroundColor: 'var(--bg)',
                          backgroundImage: t.id === 'fibers' ? 'var(--paper-tex-fibers)' : t.id === 'none' ? 'none' : `url(/textures/${t.id}.png)`,
                        }}
                      />
                      <Truncate className="block border-t border-line bg-raised px-2 py-1 text-[11.5px] text-ink-2">{t.name}</Truncate>
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[11.5px] text-ink-3">
                  Image textures from{' '}
                  <a href="https://www.transparenttextures.com/" target="_blank" rel="noreferrer" className="underline hover:text-ink">
                    Transparent Textures
                  </a>
                  . They're dark marks made for light backgrounds, so they're faint in dark mode.
                </p>
              </div>
            )}
          </div>
                </>
              )}
              {tab === 'team' && (
                <>
          <MyTeam config={config} team={team} sprintPeople={sprintPeople} open={open} />
                </>
              )}
              {tab === 'workflow' && (
                <>
          <WorkflowSettings config={config} />
                </>
              )}
              {tab === 'branches' && (
                <>
          <BranchSettings config={config} sampleItems={sampleItems} />
                </>
              )}
              {tab === 'time' && <TimeSettings config={config} />}
              {tab === 'connection' && (
                <>
          <div className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3">
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="text-ink">Connected as {config.me?.displayName || 'unknown'}</div>
              <div className="text-[12px] text-ink-3">{config.org} / {config.project} · token stored in .env</div>
            </div>
            <Button size="sm" onClick={onChangePat}>Change token</Button>
          </div>
                </>
              )}
            </div>
          </div>

          <div className="flex shrink-0 justify-end border-t border-line px-6 py-4">
            <Dialog.Close asChild>
              <Button variant="primary">Done</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
