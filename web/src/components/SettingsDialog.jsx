import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Monitor, Moon, Sun, UserPlus, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, useSaveConfig } from '../lib/api.js';
import { SCHEMES } from '../lib/theme.js';
import { branchName, cx, displayName } from '../lib/util.js';
import { Avatar, Button, IconButton, SectionLabel } from './ui.jsx';
import { Picker } from './Picker.jsx';

const SAMPLES = [
  { id: 12347, title: 'Add a tab and template for shipping', type: 'User Story', ancestors: [{ type: 'Epic', title: 'Customer Portal' }, { type: 'Feature', title: 'Order entry' }] },
  { id: 12346, title: 'Update to dotnet 9', type: 'User Story', ancestors: [{ type: 'Epic', title: 'Customer Portal' }, { type: 'Feature', title: 'Project Maintenance' }] },
];
const PRESETS = ['{type}/{id}-{slug}', '{Type}/{folder}/{id}_{slug}'];
const BRANCH_KEYS = ['branchFormat', 'branchSeparator', 'branchCase', 'branchFolder'];
const pick = (c) => Object.fromEntries(BRANCH_KEYS.map((k) => [k, c[k] ?? '']));

function Segmented({ label, value, options, onChange }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cx(
            'inline-flex h-7 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors',
            value === o.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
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
          <div className="truncate text-[11px] text-ink-3">{scheme.blurb}</div>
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
                <div className="truncate text-[13px] text-ink">{displayName(p.displayName)}</div>
                {p.uniqueName && <div className="truncate text-[11.5px] text-ink-3">{p.uniqueName}</div>}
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

export function SettingsDialog({ open, onOpenChange, config, theme, onChangePat, team, sprintPeople = [] }) {
  const [branch, setBranch] = useState(() => pick(config));
  const save = useSaveConfig();
  useEffect(() => {
    if (open) setBranch(pick(config));
  }, [open, config.branchFormat, config.branchSeparator, config.branchCase, config.branchFolder]);

  const saveFormat = (patch = {}) => {
    const next = { ...branch, ...patch, branchFormat: (patch.branchFormat ?? branch.branchFormat).trim() || PRESETS[0] };
    next.branchFolder = next.branchFolder.trim();
    setBranch(next);
    if (BRANCH_KEYS.every((k) => next[k] === (config[k] ?? ''))) return;
    save.mutate(next, { onSuccess: () => toast.success('Branch names saved', { description: branchName(next, SAMPLES[0]) }) });
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(o) => {
        if (!o) saveFormat();
        onOpenChange(o);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-[71] max-h-[calc(100vh-32px)] w-[min(620px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise"
        >
          <div className="flex items-center">
            <Dialog.Title className="font-display text-[24px] font-medium">Settings</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close" className="ml-auto">
                <X size={17} />
              </IconButton>
            </Dialog.Close>
          </div>

          <SectionLabel className="mt-6 mb-3">Appearance</SectionLabel>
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

          <SectionLabel className="mt-8 mb-3">My team</SectionLabel>
          <MyTeam config={config} team={team} sprintPeople={sprintPeople} open={open} />

          <SectionLabel className="mt-8 mb-3">Branch names</SectionLabel>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              saveFormat();
            }}
          >
            <input
              id="branch-format"
              aria-label="Branch name format"
              value={branch.branchFormat}
              onChange={(e) => setBranch((b) => ({ ...b, branchFormat: e.target.value }))}
              onBlur={() => saveFormat()}
              spellCheck={false}
              className="h-9 w-full rounded-lg border border-line-strong bg-panel px-3 font-mono text-[13px] outline-none focus:border-accent-text"
            />
            <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
              Presets:
              {PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => saveFormat({ branchFormat: p, branchSeparator: p.includes('_') ? '_' : branch.branchSeparator })}
                  className="rounded-md border border-line px-2 py-0.5 font-mono text-[11.5px] text-ink-2 hover:border-line-strong hover:text-ink"
                >
                  {p}
                </button>
              ))}
            </div>
            <p className="text-[12px] leading-relaxed text-ink-3">
              Tokens: <code className="font-mono">{'{type}'}</code> / <code className="font-mono">{'{Type}'}</code> (feature or bugfix),{' '}
              <code className="font-mono">{'{id}'}</code>, <code className="font-mono">{'{slug}'}</code> (the title),{' '}
              <code className="font-mono">{'{folder}'}</code> (the area name like Checkout from the item or a parent, else the parent Feature's name)
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-ink-2">
              <div className="flex items-center gap-2">
                Words
                <Segmented label="Word separator" value={branch.branchSeparator} onChange={(v) => saveFormat({ branchSeparator: v })} options={[{ id: '-', label: 'dash-es' }, { id: '_', label: 'under_scores' }]} />
              </div>
              <div className="flex items-center gap-2">
                Case
                <Segmented label="Title case" value={branch.branchCase} onChange={(v) => saveFormat({ branchCase: v })} options={[{ id: 'lower', label: 'lowercase' }, { id: 'keep', label: 'As titled' }]} />
              </div>
            </div>
            {branch.branchFormat.includes('{folder}') && (
              <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <span className="shrink-0">Folder when nothing matches</span>
                <input
                  aria-label="Fallback folder"
                  value={branch.branchFolder}
                  onChange={(e) => setBranch((b) => ({ ...b, branchFolder: e.target.value }))}
                  onBlur={() => saveFormat()}
                  placeholder="leave blank to skip the folder"
                  spellCheck={false}
                  className="h-8 min-w-0 flex-1 rounded-lg border border-line-strong bg-panel px-3 font-mono text-[12.5px] outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-accent-text"
                />
              </label>
            )}
            <div className="space-y-1 rounded-lg bg-sunken px-3 py-2 font-mono text-[12px] text-ink-2">
              {SAMPLES.map((x) => (
                <div key={x.id} className="truncate">{branchName(branch, x)}</div>
              ))}
            </div>
          </form>

          <SectionLabel className="mt-8 mb-3">Azure DevOps</SectionLabel>
          <div className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3">
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="text-ink">Connected as {config.me?.displayName || 'unknown'}</div>
              <div className="text-[12px] text-ink-3">{config.org} / {config.project} · token stored in .env</div>
            </div>
            <Button size="sm" onClick={onChangePat}>Change token</Button>
          </div>

          <div className="mt-6 flex justify-end">
            <Dialog.Close asChild>
              <Button variant="primary">Done</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
