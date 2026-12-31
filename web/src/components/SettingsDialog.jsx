import { ScopeNote, SettingsNav } from './ScopeNote.jsx';
import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Bell, Check, Code, Rocket, Search, Sparkles, ChevronRight, CircleAlert, CircleArrowUp, CircleCheck, CircleMinus, Columns3, ExternalLink, FolderGit2, HardDrive, Plus, RefreshCw, Timer, KeyRound, Monitor, Moon, Palette, Sun, UserPlus, Users, Workflow, X, Zap } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, useCan, useSaveConfig, useTextureActions, useTextures } from '../lib/api.js';
import { SCHEMES, TEXTURES } from '../lib/theme.js';
import { cx, displayName, load, NAME_STYLES, save, timeAgo } from '../lib/util.js';
import { Avatar, Button, IconButton, Truncate, useApp, CloseX } from './ui.jsx';
import { TimeField } from './DateTime.jsx';
import { Picker } from './Picker.jsx';
import { BranchSettings } from './BranchSettings.jsx';
import { ShippingSettings } from './ShippingSettings.jsx';
import { AutomationSettings, BoardSettings, WorkflowSettings } from './WorkflowSettings.jsx';
import { MathInput } from './MathInput.jsx';
import { DataSettings } from './DataSettings.jsx';
import { evalMath } from '../lib/math.js';
import { FeedSettings } from './Feed.jsx';
import { UpdateSettings } from './Updates.jsx';
import { ConnectionSettings } from './PatPrompt.jsx';
import { insecureHint, permission } from '../lib/notify.js';
import { record } from '../lib/undo.js';

const TABS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'team', label: 'My team', icon: Users },
  { id: 'board', label: 'Board', icon: Columns3 },
  { id: 'workflow', label: 'Workflow', icon: Workflow },
  { id: 'automations', label: 'Automations', icon: Zap },
  { id: 'shipping', label: 'Shipping', icon: Rocket },
  { id: 'branches', label: 'Developer', icon: Code },
  { id: 'time', label: 'Time tracking', icon: Timer },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'connection', label: 'Azure DevOps', icon: KeyRound },
  { id: 'extras', label: 'Extras', icon: Sparkles },
  { id: 'data', label: 'Your data', icon: HardDrive },
  { id: 'updates', label: 'Updates', icon: CircleArrowUp },
];
// What the search box finds: each setting's label, its tab, the text to scroll to on that tab (the label if left out),
// and other words people might type for it.
const SEARCH = [
  { tab: 'appearance', label: 'Light or dark mode', find: 'System', words: 'theme dark light system' },
  { tab: 'appearance', label: 'Color scheme', find: null, words: 'theme colors palette accent' },
  { tab: 'appearance', label: 'Background texture', words: 'paper grain' },
  { tab: 'appearance', label: 'Start on', words: 'default view start page tab' },
  { tab: 'appearance', label: 'Names in the Tree', words: 'display names people first' },
  { tab: 'team', label: 'People in the picker', find: 'People you can switch to', words: 'team members teammates' },
  { tab: 'team', label: 'Your repositories', find: 'Your repositories', words: 'repos repositories favorites starred pipelines environments' },
  { tab: 'team', label: 'Upcoming sprints in lists', words: 'future sprints iterations' },
  { tab: 'team', label: 'Offer to carry over unfinished work', words: 'carry over leftover past sprint' },
  { tab: 'board', label: 'Board columns', find: 'Columns for the Board', words: 'columns states kanban' },
  { tab: 'board', label: 'Use Priority', words: 'priority nice to have' },
  { tab: 'board', label: 'Use story points', words: 'points effort size estimate' },
  { tab: 'workflow', label: 'Started work goes to', find: 'Start goes to', words: 'start in progress active' },
  { tab: 'workflow', label: 'Finished work goes to', find: 'Finish goes to', words: 'mark done finish closed complete' },
  { tab: 'workflow', label: 'Park moves work to', find: 'Park goes to', words: 'hold blocked pause park' },
  { tab: 'workflow', label: 'What each state counts as', find: 'What each state counts as', words: 'states category done resolved in progress parked hold blocked pause removed' },
  { tab: 'workflow', label: 'States in the state menu', find: 'ticked under Menu', words: 'states menu dropdown more offers' },
  { tab: 'automations', label: 'When a timer starts on it', find: 'A timer starts on it', words: 'automation state' },
  { tab: 'automations', label: 'When it goes into Now', find: 'It goes into Now', words: 'automation pin state' },
  { tab: 'automations', label: 'When it goes into Next', find: 'It goes into Next', words: 'automation next state' },
  { tab: 'automations', label: 'When it comes out of Next', find: 'It comes out of Next', words: 'automation next state' },
  { tab: 'automations', label: 'Finished work comes off Now', find: 'Take it off Now and Next', words: 'automation finished done unpin' },
  { tab: 'automations', label: 'When Claude starts work', find: 'When Claude starts work on an item', words: 'claude mcp pin timer' },
  { tab: 'branches', label: 'Branch name format', find: null, words: 'branch git template' },
  { tab: 'branches', label: 'Word separator', words: 'branch dash underscore' },
  { tab: 'branches', label: 'Title case', words: 'branch lowercase' },
  { tab: 'branches', label: 'Folder rules', words: 'branch feature bugfix prefix' },
  { tab: 'branches', label: 'Guidelines for Claude', words: 'branch wiki rules claude' },
  { tab: 'shipping', label: 'Path to production', find: null, words: 'tracked branches production prod base develop release main master merged deployed shipped live stage step repository repo wildcard pipeline environment link url' },
  { tab: 'shipping', label: 'Test environments', find: null, words: 'test testing qa environment pipeline deployed link url tester' },
  { tab: 'time', label: 'Track time', words: 'time tracking timer timers hours timesheet week log clock' },
  { tab: 'updates', label: 'Check for updates', words: 'update updates upgrade version release new download setup install' },
  { tab: 'time', label: 'Hours per week', words: 'target week timesheet' },
  { tab: 'time', label: 'Check in after', words: 'timer reminder running' },
  { tab: 'time', label: 'Also at the end of the day', words: 'timer end of day' },
  { tab: 'time', label: 'Check-in notifications', find: 'Show a browser notification when a check-in', words: 'timer alert' },
  { tab: 'notifications', label: 'Check for updates', words: 'feed interval minutes check every' },
  { tab: 'notifications', label: 'Feed and Notify', find: 'Feed shows updates', words: 'bell feed comments mentions assigned' },
  { tab: 'notifications', label: 'Browser notifications', words: 'alerts popup' },
  { tab: 'notifications', label: 'Reminder times', words: 'remind reminder notes morning later today next week presets' },
  { tab: 'connection', label: 'Personal access token', words: 'pat token' },
  { tab: 'connection', label: 'Token scopes', words: 'permissions scope' },
  { tab: 'connection', label: 'Organization and project', words: 'org project' },
  { tab: 'connection', label: 'Types and states', words: 'reload refresh process work item types states fields new state missing' },
  { tab: 'branches', label: 'Developer features', words: 'developer code branches work log pushes repos claude sessions pull requests' },
  { tab: 'extras', label: 'Production release notes', words: 'release rocket' },
  { tab: 'extras', label: 'Project name in notes', words: 'release' },
  { tab: 'data', label: 'Export', words: 'backup download' },
  { tab: 'data', label: 'Import', words: 'restore upload backup' },
];

/** Settings whose label, words or tab name contain every word typed; label matches first. */
function searchSettings(query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const tabName = (id) => TABS.find((t) => t.id === id)?.label || '';
  return SEARCH.map((e) => ({ ...e, hay: `${e.label} ${e.words || ''} ${tabName(e.tab)}`.toLowerCase(), first: e.label.toLowerCase().includes(terms[0]) }))
    .filter((e) => terms.every((t) => e.hay.includes(t)))
    .sort((a, b) => b.first - a.first);
}

/** Scrolls the settings pane to the text and flashes it; keeps looking for a second while the tab loads. */
function revealText(root, text) {
  if (!root) return;
  if (!text) return root.scrollTo({ top: 0, behavior: 'smooth' });
  const want = text.toLowerCase();
  let tries = 0;
  const look = () => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.textContent.toLowerCase().includes(want)) continue;
      const el = node.parentElement;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const glow = getComputedStyle(document.documentElement).getPropertyValue('--accent-soft').trim();
      el.animate([{ backgroundColor: glow, borderRadius: '4px' }, { backgroundColor: glow, offset: 0.6 }, { backgroundColor: 'transparent' }], { duration: 1800, easing: 'ease-out' });
      return;
    }
    if (++tries < 10) setTimeout(look, 100);
  };
  look();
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
const NAME_HELP = {
  initials: 'A colored circle with their initials.',
  first: 'Adds a last initial when two people share a first name (Chris B.).',
  full: 'Full names, in a wider column.',
};

const START_VIEWS = [
  { id: 'last', label: 'Last view' },
  { id: 'focus', label: 'Focus' },
  { id: 'board', label: 'Board' },
  { id: 'sprint', label: 'Tree' },
  { id: 'week', label: 'Week' },
  { id: 'activity', label: 'Activity' },
];

/** Where a new visit opens (this browser). */
function StartViewSetting() {
  const { time } = useCan();
  const [start, setStart] = useState(() => load('startView', 'last'));
  const choose = (v) => (setStart(v), save('startView', v));
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[13px] font-medium text-ink">Start on</span>
        <div role="radiogroup" aria-label="Start on" className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
          {START_VIEWS.filter((v) => time || v.id !== 'week').map((v) => (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={start === v.id}
              onClick={() => choose(v.id)}
              className={cx('inline-flex h-7 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors', start === v.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1.5 text-[12px] text-ink-3">For a new tab. Reloading keeps the view you're on.</p>
    </div>
  );
}

/** How the Tree shows who's assigned, previewed with the people in this sprint. */
function NameSettings() {
  const { nameStyle, setNameStyle, nameOf, sprintPeople = [] } = useApp();
  const sample = sprintPeople.slice(0, 10);
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[13px] font-medium text-ink">Names in the Tree</span>
        <div role="radiogroup" aria-label="Names in the Tree" className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
          {NAME_STYLES.map((n) => (
            <button
              key={n.id}
              type="button"
              role="radio"
              aria-checked={nameStyle === n.id}
              onClick={() => setNameStyle(n.id)}
              className={cx(
                'inline-flex h-7 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors',
                nameStyle === n.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
              )}
            >
              {n.label}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1.5 text-[12px] leading-relaxed text-ink-3">{NAME_HELP[nameStyle] || NAME_HELP.initials}</p>
      {sample.length > 0 && (
        // The caption and the names are different sizes: they share a baseline.
        <div className="mt-2 flex flex-wrap items-baseline gap-1.5">
          <span className="mr-1 text-[11.5px] text-ink-3">This sprint</span>
          {sample.map((p) =>
            nameStyle === 'first' || nameStyle === 'full' ? (
              <span key={p.id || p.displayName} className="rounded-md border border-line bg-raised px-2 py-0.5 text-[12.5px] text-ink-2">
                {nameOf(p.displayName)}
              </span>
            ) : (
              <Avatar key={p.id || p.displayName} person={p} size={22} ring={false} />
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** Your repositories (the Pushes picker's stars): the ones the team works in, that Pushes, Shipping and Shipped go by. */
function YourRepos({ config, open }) {
  const { code, known } = useCan();
  const save = useSaveConfig();
  const repos = useQuery({ queryKey: ['repos'], queryFn: () => api('/api/repos'), staleTime: 10 * 60 * 1000, enabled: open && code }).data || [];
  const list = config.favoriteRepos || [];
  const has = (name) => list.some((x) => x.toLowerCase() === name.toLowerCase());
  const set = (next, label) => {
    const before = list;
    save.mutate({ favoriteRepos: next });
    if (label) record(label, { undo: () => save.mutate({ favoriteRepos: before }), redo: () => save.mutate({ favoriteRepos: next }) }, { title: label });
  };
  if (known && !code) return null;
  // Recently pushed to first: in a big project, the ones worth picking.
  const choices = repos.filter((r) => !has(r.name)).sort((a, b) => (b.lastPush || '').localeCompare(a.lastPush || '') || a.name.localeCompare(b.name));
  return (
    <div className="mt-5 border-t border-line pt-4">
      <div className="text-[12.5px] text-ink-2">Your repositories</div>
      <p className="mt-0.5 text-[12px] text-ink-3">Pushes, Shipping and Shipped go by these; with none, every repository.</p>
      {list.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {list.map((r) => (
            <span key={r} className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line-strong bg-panel pr-1 pl-2.5 text-[12.5px] text-ink">
              <FolderGit2 size={13} className="shrink-0 text-ink-3" />
              {r}
              <IconButton label={`Remove ${r}`} className="size-5 rounded-full" onClick={() => set(list.filter((x) => x !== r), `Removed ${r} from your repositories`)}>
                <X size={12} />
              </IconButton>
            </span>
          ))}
        </div>
      )}
      <div className="mt-2.5">
        <Picker
          value={null}
          onSelect={(name) => name && !has(name) && set([...list, name])}
          width={380}
          placeholder={`Search ${repos.length || ''} repositories...`.replace('  ', ' ')}
          triggerClassName="w-full"
          trigger={
            <span className="flex items-center gap-2 text-ink-2">
              <Plus size={14} /> Add a repository
            </span>
          }
          groups={[{ heading: 'Repositories', items: choices.map((r) => ({ value: r.name, label: r.name, right: r.lastPush ? timeAgo(r.lastPush) : 'no pushes', icon: <FolderGit2 size={15} className="shrink-0 text-ink-3" /> })) }]}
        />
      </div>
    </div>
  );
}

function MyTeam({ config, team, sprintPeople, open }) {
  const save = useSaveConfig();
  const members = useQuery({
    queryKey: ['team-members', team],
    queryFn: () => api(`/api/team-members?team=${encodeURIComponent(team)}`),
    enabled: open && !!team,
    staleTime: 30 * 60 * 1000,
  }).data || [];
  const people = config.people || [];
  const carryOff = config.carryOverOff || [];
  const carryOn = !carryOff.includes(team);
  const taken = new Set([config.me?.id, ...people.map((p) => p.id)]);
  const add = (p) => save.mutate({ people: [...people, { id: p.id, displayName: p.displayName, uniqueName: p.uniqueName || '' }] });
  const remove = (id) => {
    const before = people;
    const after = people.filter((p) => p.id !== id);
    const who = displayName(people.find((p) => p.id === id)?.displayName || '');
    save.mutate({ people: after });
    record(`Removed ${who} from your team`, { undo: () => save.mutate({ people: before }), redo: () => save.mutate({ people: after }) }, { title: `Removed ${who}`, description: 'From My team' });
  };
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
      <p className="mt-2 text-[12px] text-ink-3">People you can switch to in the top-bar picker.</p>
      <YourRepos config={config} open={open} />
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4 text-[12.5px] text-ink-2">
        <span>Upcoming sprints in lists</span>
        <select
          value={config.upcomingSprints || 0}
          onChange={(e) => save.mutate({ upcomingSprints: Number(e.target.value) })}
          className="h-8 rounded-lg border border-line-strong bg-panel px-2 text-[12.5px] text-ink outline-none focus:border-accent-text"
        >
          <option value={1}>Next only</option>
          <option value={2}>Next 2</option>
          <option value={3}>Next 3</option>
          <option value={0}>All</option>
        </select>
        <p className="basis-full text-[12px] text-ink-3">
          How many future sprints the sprint picker and Move to menus offer.
        </p>
      </div>
      {team && (
        <label className="mt-4 flex cursor-pointer items-start gap-3 border-t border-line pt-4 text-[12.5px]">
          <input
            type="checkbox"
            checked={carryOn}
            onChange={(e) => save.mutate({ carryOverOff: e.target.checked ? carryOff.filter((t) => t !== team) : [...carryOff, team] })}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            <span className="block text-ink-2">Offer to carry over unfinished work</span>
            <span className="mt-0.5 block text-[12px] text-ink-3">When a {team} sprint ends, for whoever is picked at the top.</span>
          </span>
        </label>
      )}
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

/** Optional features, off until turned on. A draft until Save. */
function ExtrasSettings({ config, onDirty }) {
  const { release } = useCan();
  const pick = (c) => ({ releaseNotes: !!c.releaseNotes, releaseNoteProject: c.releaseNoteProject || '' });
  const [saved, setSaved] = useState(() => pick(config));
  const [x, setX] = useState(saved);
  const latest = useRef(x);
  latest.current = x;
  const save = useSaveConfig();
  const dirty = JSON.stringify(x) !== JSON.stringify(saved);
  useEffect(() => {
    onDirty?.(
      dirty
        ? {
            // Resolves once stored, throws if it couldn't be: Settings closes only after a save that worked.
            save: async () => {
              const next = latest.current;
              await save.mutateAsync(next);
              setSaved(next);
              toast.success('Extras saved');
            },
            discard: () => setX(saved),
          }
        : null,
    );
  }, [dirty, x, saved]);
  useEffect(() => () => onDirty?.(null), []);
  return (
    <div className="space-y-4 text-[13px]">
      <p className="text-ink-3">Optional features. Turn on what you use.</p>
      <section className="rounded-xl border border-line px-4 py-3.5">
        <label className={cx('flex items-start gap-3', release ? 'cursor-pointer' : 'opacity-55')}>
          <input type="checkbox" disabled={!release} checked={x.releaseNotes && release} onChange={(e) => setX({ ...x, releaseNotes: e.target.checked })} className="mt-1 accent-[var(--accent)]" />
          <span>
            <span className="flex items-center gap-1.5 font-medium text-ink">
              <Rocket size={14} className="text-ink-3" /> Production release notes
            </span>
            <span className="mt-0.5 block text-ink-3">
              A composer for the note posted when something reaches production. Opens from the rocket in the top bar.
            </span>
          </span>
        </label>
        {!release && <ScopeNote scope="release" className="mt-2 pl-7" />}
        <label className={cx('mt-3 block pl-7', !(x.releaseNotes && release) && 'opacity-50')}>
          <span className="text-[12.5px] font-medium text-ink-2">Project name in notes</span>
          <input
            value={x.releaseNoteProject}
            disabled={!(x.releaseNotes && release)}
            onChange={(e) => setX({ ...x, releaseNoteProject: e.target.value })}
            placeholder="e.g. Customer Portal"
            className="mt-1.5 h-9 w-full rounded-lg border border-line-strong bg-panel px-3 text-[13px] outline-none focus:border-accent-text"
          />
        </label>
      </section>
    </div>
  );
}

/**
 * Developer features, saved at once: off for people who plan and assign work but don't write code. The rest of the tab
 * goes with it, as do branches, pull requests, the work log, Claude sessions and pushes elsewhere. Nothing is deleted.
 */
function DevSwitch({ config }) {
  const saveConfig = useSaveConfig();
  const { code } = useCan();
  const on = config.devFeatures !== false;
  return (
    <div className={cx('text-[13px]', on && 'mb-5 border-b border-line pb-5')}>
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" checked={on} onChange={(e) => saveConfig.mutate({ devFeatures: e.target.checked })} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          <span className="text-ink-2">Developer features</span>
          <span className="block text-[12px] text-ink-3">Branches, pull requests, the work log and Claude sessions on cards, and your repositories' pushes.</span>
        </span>
      </label>
      {on && !code && (
        <ScopeNote scope="code" className="mt-2 pl-7">
          Pushes need the Code (Read) scope on your token.
        </ScopeNote>
      )}
    </div>
  );
}

function TimeSettings({ config }) {
  const saveConfig = useSaveConfig();
  const [notify, setNotify] = useState(() => load('timerNotify', false));
  const [eod, setEod] = useState(config.timerEndOfDay ?? '18:00');
  const [target, setTarget] = useState(() => String(config.weekTargetHours ?? 40));
  const hours = config.timerCheckInHours ?? 2;
  const insecure = permission() === 'insecure';
  const tracking = config.timeTracking !== false;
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
      {/* Off for people who plan and assign work but don't log time: the rest of the tab goes with it. */}
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" checked={tracking} onChange={(e) => saveConfig.mutate({ timeTracking: e.target.checked })} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          <span className="text-ink-2">Track time</span>
          <span className="block text-[12px] text-ink-3">Timers, logged hours and the Week page.</span>
        </span>
      </label>
      {tracking && (
      <>
      <p className="border-t border-line pt-4 text-[12.5px] leading-relaxed text-ink-3">
        A running timer checks in so a forgotten one doesn't log a whole afternoon.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-[160px] text-ink-2">Hours per week</span>
        <MathInput
          value={target}
          onValue={setTarget}
          onBlur={() => {
            const v = evalMath(target);
            if (v > 0 && v <= 80 && v !== config.weekTargetHours) saveConfig.mutate({ weekTargetHours: v });
            else setTarget(String(config.weekTargetHours ?? 40));
          }}
          aria-label="Hours per week"
          className="h-8 w-20 rounded-lg border border-line-strong bg-panel px-2 font-mono outline-none focus:border-accent-text"
        />
        <span className="text-[12px] text-ink-3">for the Week page's totals and day bars</span>
      </div>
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
        <TimeField value={eod} onChange={(v) => (setEod(v), saveConfig.mutate({ timerEndOfDay: v }))} aria-label="End of the day" className="w-[140px]" />
        {eod && (
          <button type="button" onClick={() => (setEod(''), saveConfig.mutate({ timerEndOfDay: '' }))} className="text-[12px] text-ink-3 hover:text-ink hover:underline">
            Turn off
          </button>
        )}
      </div>
      <label className={cx('flex items-center gap-3', insecure ? 'opacity-60' : 'cursor-pointer')}>
        <input type="checkbox" checked={notify && !insecure} disabled={insecure} onChange={(e) => toggleNotify(e.target.checked)} className="accent-[var(--accent)]" />
        <span className="text-ink-2">Show a browser notification when a check-in is due and Sprint Desk is in the background</span>
      </label>
      {insecure && <p className="-mt-2 pl-7 text-[12px] leading-relaxed text-ink-3">{insecureHint()}</p>}
      <p className="text-[12px] text-ink-3">New settings apply from the next check-in or the next timer you start.</p>
      </>
      )}
    </div>
  );
}

/** Paste CSS from transparenttextures.com (or an image link) to add it as a texture; the name fills in from the file. */
function TextureAdder({ onAdded }) {
  const [input, setInput] = useState('');
  const [name, setName] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [open, setOpen] = useState(false);
  const { add } = useTextureActions();
  useEffect(() => {
    if (nameEdited || !input.trim()) return;
    const t = setTimeout(() => {
      api(`/api/textures/name?input=${encodeURIComponent(input)}`)
        .then((r) => setName(r.name))
        .catch(() => setName(''));
    }, 300);
    return () => clearTimeout(t);
  }, [input, nameEdited]);
  const submit = (e) => {
    e.preventDefault();
    add.mutate(
      { input, name },
      {
        onSuccess: (t) => {
          toast.success(`Added ${t.name}`);
          setInput('');
          setName('');
          setNameEdited(false);
          setOpen(false);
          onAdded(t);
        },
        onError: (err) => toast.error("Couldn't add that texture", { description: err.message }),
      },
    );
  };
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-3 inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-2 hover:text-ink">
        <ChevronRight size={14} className="text-ink-3" /> Add your own
      </button>
    );
  }
  return (
    <form onSubmit={submit} className="mt-3 space-y-2 rounded-lg bg-sunken p-2.5">
      <button type="button" onClick={() => setOpen(false)} aria-expanded="true" className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-2 hover:text-ink">
        <ChevronRight size={14} className="rotate-90 text-ink-3" /> Add your own
      </button>
      <p className="text-[12px] text-ink-3">
        Find one on{' '}
        <a href="https://www.transparenttextures.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent-text underline-offset-2 hover:underline">
          transparenttextures.com <ExternalLink size={11} />
        </a>
        , then copy the CSS from "Grab the CSS" on the left and paste it here.
      </p>
      <textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        rows={2}
        spellCheck={false}
        placeholder={'Paste the CSS from transparenttextures.com, e.g. background-image: url("https://www.transparenttextures.com/patterns/ag-square.png");'}
        className="w-full resize-none rounded-md border border-line-strong bg-panel px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-accent-text"
      />
      <div className="flex items-center gap-2">
        <input
          value={name}
          onChange={(e) => (setName(e.target.value), setNameEdited(true))}
          placeholder="Name"
          aria-label="Texture name"
          className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-panel px-2.5 text-[12.5px] outline-none focus:border-accent-text"
        />
        <Button size="sm" type="submit" disabled={!input.trim() || add.isPending}>
          {add.isPending ? 'Adding...' : 'Add texture'}
        </Button>
      </div>
      <p className="text-[11px] text-ink-3">The image is downloaded and kept with your data, so it doesn't load from their site.</p>
    </form>
  );
}

// Scope check ids (lib/ado.js tokenScopes) that only turn on extra features.
const OPTIONAL_SCOPES = new Set(['code', 'release', 'wiki']);

/** What the app needs from the token vs what it can actually do, checked live. */
/** Reads types, states and fields from Azure DevOps again, for changes made there since (a new state on a type). */
function ReloadProcess() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const reload = async () => {
    setBusy(true);
    try {
      await api('/api/config/reload', { method: 'POST' });
      // State colors and meanings, filters and what can go under what are all built from these, so everything reloads.
      qc.invalidateQueries();
      toast.success('Reloaded from Azure DevOps');
    } catch (e) {
      toast.error("Couldn't reload from Azure DevOps", { description: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-6 flex items-center gap-2">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="text-[12.5px] font-medium text-ink">Types and states</span>
        <span className="text-[12px] text-ink-3">reload after changing them in Azure DevOps</span>
      </div>
      <Button size="sm" variant="ghost" className="ml-auto" onClick={reload} disabled={busy}>
        <RefreshCw size={13} className={busy ? 'animate-spin' : ''} /> Reload
      </Button>
    </div>
  );
}

function TokenScopes() {
  const qc = useQueryClient();
  // Each check also updates what the app shows (useCan), so adding a scope brings its features back.
  const q = useQuery({
    queryKey: ['token-scopes'],
    queryFn: async () => {
      const r = await api('/api/token/scopes');
      qc.invalidateQueries({ queryKey: ['capabilities'] });
      return r;
    },
    staleTime: 60 * 1000,
  });
  const scopes = q.data?.scopes || [];
  // Code, Release and Wiki only turn on extra features: without them those features are hidden, nothing breaks.
  // Work Items without Write is the same: Sprint Desk is read only.
  const readOnly = scopes.some((x) => x.id === 'work-read' && x.ok) && scopes.some((x) => x.id === 'work-write' && !x.ok);
  const soft = (x) => OPTIONAL_SCOPES.has(x.id) || (readOnly && x.id === 'work-write');
  const missing = scopes.filter((x) => !x.ok && !soft(x));
  const extras = scopes.filter((x) => !x.ok && soft(x));
  return (
    <div className="mt-6">
      <div className="mb-2 flex items-center gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-[12.5px] font-medium text-ink">Token scopes</span>
          <span className="text-[12px] text-ink-3">what Sprint Desk uses, and whether your token allows it</span>
        </div>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => q.refetch()} disabled={q.isFetching}>
          <RefreshCw size={13} className={q.isFetching ? 'animate-spin' : ''} /> Check again
        </Button>
      </div>
      {missing.length > 0 && (
        <div className="mb-2 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[12.5px] text-ink">
          Your token is missing {missing.length === 1 ? 'a scope' : `${missing.length} scopes`}. In Azure DevOps, edit the token, choose <strong>Custom defined</strong> and{' '}
          <strong>Show all scopes</strong>, add {missing.map((m) => `${m.name} (${m.access})`).join(', ')}, then check again.{' '}
          <a href={q.data.tokensUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline">
            Open your tokens <ExternalLink size={11} />
          </a>
        </div>
      )}
      {!missing.length && extras.length > 0 && (
        <p className="mb-2 text-[12.5px] text-ink-2">
          {readOnly && 'Sprint Desk is read only: this token can see work items but not change them. '}
          {extras.some((x) => OPTIONAL_SCOPES.has(x.id)) && 'Optional scopes turn on more features; without them, those features stay hidden. '}
          Add {extras.length === 1 ? 'it' : 'them'} to your token any time (if your access allows), then check again.{' '}
          <a href={q.data.tokensUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent-text hover:underline">
            Open your tokens <ExternalLink size={11} />
          </a>
        </p>
      )}
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
        {q.isLoading &&
          [0, 1, 2].map((i) => (
            <li key={i} className="px-3 py-2.5">
              <div className="h-4 w-1/2 animate-pulse rounded bg-sunken" />
            </li>
          ))}
        {scopes.map((x) => {
          const optional = OPTIONAL_SCOPES.has(x.id);
          const off = soft(x);
          return (
          <li key={x.id} className="flex items-center gap-3 px-3 py-2">
            {x.ok ? <CircleCheck size={16} className="shrink-0 text-ok" /> : off ? <CircleMinus size={16} className="shrink-0 text-ink-3" /> : <CircleAlert size={16} className="shrink-0 text-warn" />}
            <div className="min-w-0 flex-1">
              <div className="text-[13px] text-ink">
                {x.name} <span className="text-ink-3">({x.access})</span>
                {optional && <span className="ml-1.5 text-[11.5px] text-ink-3">optional</span>}
              </div>
              <Truncate as="div" className="text-[12px] text-ink-3">
                {x.usedFor}
              </Truncate>
            </div>
            <span className={cx('shrink-0 text-[12px]', x.ok ? 'text-ok' : off ? 'text-ink-3' : 'text-warn')}>{x.ok ? 'Allowed' : optional ? 'Off, features hidden' : off ? 'Off, read only' : x.error}</span>
          </li>
          );
        })}
        {q.isError && <li className="px-3 py-2.5 text-[12.5px] text-danger">Couldn't check: {q.error.message}</li>}
      </ul>
    </div>
  );
}

/** Asks what to do with unsaved edits before leaving a tab or closing Settings. */
function UnsavedDialog({ open, section, onCancel, onDiscard, onSave }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/30 data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-[91] w-[min(400px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line-strong bg-raised p-6 shadow-2xl data-[state=open]:animate-rise data-[state=closed]:animate-sink"
        >
          <Dialog.Title className="font-display text-[21px] font-medium">Save your changes?</Dialog.Title>
          <p className="mt-2 text-[13px] leading-relaxed text-ink-2">You changed {section} settings without saving them.</p>
          <div className="mt-5 flex items-center gap-2">
            <Button variant="ghost" onClick={onCancel} className="mr-auto">
              Keep editing
            </Button>
            <Button onClick={onDiscard}>Discard</Button>
            <Button variant="primary" autoFocus onClick={onSave}>
              Save
            </Button>
          </div>
          {/* Last, so opening focuses the dialog's own first control rather than this. */}
          <CloseX onClick={onCancel} className="absolute top-6 right-4" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function SettingsDialog({ open, onOpenChange, config, theme, onChangePat, team, sprintPeople = [], sampleItems = [], startTab = null }) {
  const [tab, setTab] = useState(() => load('settingsTab', 'appearance'));
  const { dev, readOnly, time } = useCan();
  // Opened at a tab (the top bar's Read only marker).
  useEffect(() => {
    if (open && startTab) setTab(startTab);
  }, [open, startTab]);
  const tabs = TABS;
  const [texturesOpen, setTexturesOpen] = useState(false);
  const customTextures = useTextures().data || [];
  const { remove: removeTexture, restore: restoreTexture } = useTextureActions();
  const textureOptions = [
    ...TEXTURES.map((t) => ({
      id: t.id,
      name: t.name,
      image: t.id === 'fibers' ? 'var(--paper-tex-fibers)' : t.id === 'none' ? 'none' : `url(/textures/${t.id}.png)`,
    })),
    ...customTextures.map((c) => ({ id: `custom:${c.id}`, name: c.name, url: c.url, image: `url("${c.url}")`, custom: c })),
  ];
  // Tabs with typed settings (Workflow, Branch names) keep a draft; this holds how to save or discard it.
  const [dirty, setDirty] = useState(null);
  const [pending, setPending] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  useEffect(() => {
    if (!dirty) setSaveError(null);
  }, [dirty]);
  // Saves the draft, then carries on (closing Settings, or switching tabs). A failed save keeps the dialog open and says why.
  const saveThen = async (then) => {
    if (!dirty) return then?.();
    setSaving(true);
    setSaveError(null);
    try {
      await dirty.save();
    } catch (e) {
      setSaveError(e?.message || 'Something went wrong');
      return;
    } finally {
      setSaving(false);
    }
    setDirty(null);
    then?.();
  };
  const guard = (action) => (dirty ? setPending(() => action) : action());
  const chooseTab = (t) => t !== tab && guard(() => (setTab(t), save('settingsTab', t)));
  const close = () => guard(() => onOpenChange(false));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const tabLabel = TABS.find((t) => t.id === tab)?.label;
  const [query, setQuery] = useState('');
  // With developer features or time tracking off, its tab holds only the switch (and the timer automations are hidden).
  const results = searchSettings(query).filter((r) => (dev || r.tab !== 'branches' || r.label === 'Developer features') && (time || (r.tab === 'time' ? r.label === 'Track time' : !/timer/.test(r.find || r.label))));
  const [shown, setShown] = useState(null);
  const searchRef = useRef(null);
  const paneRef = useRef(null);
  // A result: open its tab (asking first about unsaved changes, as the tabs do), then scroll to it once it's drawn.
  const reveal = (e) => {
    const go = () => {
      setTab(e.tab);
      save('settingsTab', e.tab);
      setShown({ ...e, at: Date.now() });
    };
    e.tab === tab ? setShown({ ...e, at: Date.now() }) : guard(go);
  };
  useEffect(() => {
    if (shown) requestAnimationFrame(() => revealText(paneRef.current, shown.find === undefined ? shown.label : shown.find));
  }, [shown]);
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40 backdrop-blur-[2px] data-[state=closed]:animate-fade-out" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            e.currentTarget.focus();
          }}
          // Escape clears a search before it closes Settings.
          onEscapeKeyDown={(e) => {
            if (!query) return;
            e.preventDefault();
            setQuery('');
          }}
          onKeyDown={(e) => {
            if (e.key !== '/' || e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
            e.preventDefault();
            searchRef.current?.focus();
          }}
          // Full screen on a phone.
          className="fixed top-1/2 left-1/2 z-[71] max-h-[calc(100vh-32px)] outline-none h-[min(860px,calc(100vh-32px))] w-[min(880px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex flex-col overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-2xl data-[state=open]:animate-rise max-md:inset-0 max-md:h-full max-md:max-h-none max-md:w-full max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:border-0 max-md:pt-[env(safe-area-inset-top)] data-[state=closed]:animate-sink"
        >
          <div className="flex shrink-0 items-center px-6 pt-6 pb-2 max-md:px-4 max-md:pt-4">
            <Dialog.Title className="font-display text-[24px] font-medium max-md:text-[22px]">Settings</Dialog.Title>
            <label className="mr-2 ml-auto flex h-8 w-[min(240px,45vw)] items-center gap-2 rounded-lg border border-line-strong bg-panel px-2.5 focus-within:border-accent-text">
              <Search size={14} className="shrink-0 text-ink-3" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && results[0] && reveal(results[0])}
                placeholder="Search settings"
                aria-label="Search settings"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3"
              />
              {!query && <kbd className="pointer-events-none shrink-0 max-md:hidden">/</kbd>}
            </label>
            <IconButton label="Close" onClick={close}>
              <X size={17} />
            </IconButton>
          </div>

          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <nav aria-label="Settings sections" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-line px-3 py-2 sm:w-[190px] sm:flex-col sm:overflow-y-auto sm:border-r sm:border-b-0 sm:py-3">
              {query.trim() && !results.length && <div className="px-3 py-2 text-[12.5px] text-ink-3">No settings match.</div>}
              {results.map((r) => (
                <button
                  key={r.tab + r.label}
                  type="button"
                  aria-current={shown?.label === r.label && tab === r.tab ? 'true' : undefined}
                  onClick={() => reveal(r)}
                  className={cx(
                    'flex shrink-0 flex-col rounded-lg px-3 py-1.5 text-left transition-colors',
                    shown?.label === r.label && tab === r.tab ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
                  )}
                >
                  <span className="text-[13px] font-medium">{r.label}</span>
                  <span className="text-[11px] text-ink-3">{TABS.find((t) => t.id === r.tab)?.label}</span>
                </button>
              ))}
              {!query.trim() && tabs.map((t) => (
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
            <SettingsNav.Provider value={chooseTab}>
            <div key={tab} ref={paneRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5 max-md:px-4">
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
              <span className="ml-auto text-[12.5px] font-normal text-ink-3">{textureOptions.find((t) => t.id === theme.texture)?.name || 'None'}</span>
            </button>
            {texturesOpen && (
              <div className="border-t border-line p-3">
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {textureOptions.map((t) => (
                    <div key={t.id} className="group relative">
                      <button
                        type="button"
                        aria-pressed={theme.texture === t.id}
                        onClick={() => theme.setTexture(t.id, t.url || '')}
                        className={cx(
                          'block w-full overflow-hidden rounded-lg border-2 text-left transition-colors',
                          theme.texture === t.id ? 'border-accent-text' : 'border-line hover:border-line-strong',
                        )}
                      >
                        <span className="block h-14" style={{ backgroundColor: 'var(--bg)', backgroundImage: t.image }} />
                        <Truncate className="block border-t border-line bg-raised px-2 py-1 text-[11.5px] text-ink-2">{t.name}</Truncate>
                      </button>
                      {t.custom && (
                        <IconButton
                          label={`Remove ${t.name}`}
                          className="absolute top-1 right-1 size-6 bg-raised/90 opacity-0 shadow-sm group-hover:opacity-100"
                          onClick={() => {
                            const wasOn = theme.texture === t.id;
                            const fail = (e) => toast.error("Couldn't change the texture", { description: e.message });
                            removeTexture.mutate(t.custom.id, {
                              onSuccess: (r) => {
                                if (wasOn) theme.setTexture('none');
                                record(
                                  `Removed the ${t.name} texture`,
                                  {
                                    undo: () => restoreTexture.mutateAsync({ id: t.custom.id, name: r.name }).then(() => wasOn && theme.setTexture(t.id, t.url || ''), fail),
                                    redo: () => removeTexture.mutateAsync(t.custom.id).then(() => wasOn && theme.setTexture('none'), fail),
                                  },
                                  { title: 'Texture removed', description: t.name },
                                );
                              },
                              onError: (e) => toast.error("Couldn't remove the texture", { description: e.message }),
                            });
                          }}
                        >
                          <X size={13} />
                        </IconButton>
                      )}
                    </div>
                  ))}
                </div>
                <TextureAdder onAdded={(t) => theme.setTexture(`custom:${t.id}`, t.url)} />
                {theme.texture !== 'none' && (
                  <div className="mt-3 space-y-1.5">
                    <div className="text-[12px] font-medium text-ink-2">Strength for this texture</div>
                    {[
                      ['light', 'Light mode', Sun],
                      ['dark', 'Dark mode', Moon],
                    ].map(([mode, label, Icon]) => (
                      <label key={mode} className="flex items-center gap-3 text-[12.5px] text-ink-2">
                        <span className={cx('flex w-[104px] shrink-0 items-center gap-1.5', (mode === 'dark') === theme.dark && 'text-ink')}>
                          <Icon size={13} className="text-ink-3" /> {label}
                        </span>
                        <input
                          type="range"
                          min={10}
                          max={100}
                          step={5}
                          value={theme.strengthFor(mode)}
                          onChange={(e) => theme.setTextureStrength(mode, Number(e.target.value))}
                          className="flex-1 accent-[var(--accent)]"
                          aria-label={`Texture strength in ${label.toLowerCase()}`}
                        />
                        <span className="w-10 text-right font-mono text-[12px] text-ink-3">{theme.strengthFor(mode)}%</span>
                      </label>
                    ))}
                  </div>
                )}
                <p className="mt-2 text-[11.5px] text-ink-3">
                  Image textures from{' '}
                  <a href="https://www.transparenttextures.com/" target="_blank" rel="noreferrer" className="underline hover:text-ink">
                    Transparent Textures
                  </a>
                  . Each texture remembers its own strength for light and dark mode.
                </p>
              </div>
            )}
          </div>
          <NameSettings />
          <StartViewSetting />
                </>
              )}
              {tab === 'team' && (
                <>
          <MyTeam config={config} team={team} sprintPeople={sprintPeople} open={open} />
                </>
              )}
              {tab === 'board' && (
                <>
          <BoardSettings config={config} onDirty={setDirty} />
                </>
              )}
              {tab === 'workflow' && <WorkflowSettings config={config} />}
              {tab === 'automations' &&
                (readOnly ? (
                  <>
                    <ScopeNote scope="write" className="mb-4" />
                    <fieldset disabled className="min-w-0 opacity-55">
                      <AutomationSettings config={config} />
                    </fieldset>
                  </>
                ) : (
                  <AutomationSettings config={config} />
                ))}
              {tab === 'branches' && (
                <>
                  <DevSwitch config={config} />
                  {dev && <BranchSettings config={config} sampleItems={sampleItems} onDirty={setDirty} />}
                </>
              )}
              {tab === 'shipping' && <ShippingSettings config={config} onDirty={setDirty} onTab={setTab} />}
              {tab === 'time' && <TimeSettings config={config} />}
              {tab === 'notifications' && <FeedSettings />}
              {tab === 'extras' && <ExtrasSettings config={config} onDirty={setDirty} />}
              {tab === 'data' && <DataSettings />}
              {tab === 'updates' && <UpdateSettings config={config} />}
              {tab === 'connection' && (
                <>
          <div className="flex items-center gap-3 rounded-xl border border-line bg-raised px-4 py-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ok-soft text-ok">
              <CircleCheck size={17} />
            </span>
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-ok">Connected</span>
                <span className="text-ink-3">as</span>
                {config.me && <Avatar person={config.me} size={20} ring={false} />}
                <Truncate className="text-ink">{config.me?.displayName ? displayName(config.me.displayName) : 'unknown'}</Truncate>
              </div>
              <div className="mt-0.5 text-[12px] text-ink-3">
                {config.org} / {config.project} · token stored in .env
              </div>
            </div>
            <Button size="sm" onClick={onChangePat}>
              Change token
            </Button>
          </div>
          <TokenScopes />
          <h4 className="mt-6 mb-2 text-[13px] font-semibold text-ink">Organization and project</h4>
          <ConnectionSettings config={config} onDirty={setDirty} />
          <ReloadProcess />
                </>
              )}
            </div>
            </SettingsNav.Provider>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-6 py-4 max-md:px-4 max-md:pb-[calc(12px+env(safe-area-inset-bottom))]">
            {dirty ? (
              <>
                {saveError ? (
                  <span className="mr-auto flex min-w-0 items-center gap-2 text-[12.5px] text-danger">
                    <CircleAlert size={14} className="shrink-0" />
                    <Truncate>Couldn't save {tabLabel}: {saveError}</Truncate>
                  </span>
                ) : (
                  <span className="mr-auto flex items-center gap-2 text-[12.5px] text-ink-2">
                    <span className="size-2 rounded-full bg-warn" /> Unsaved changes to {tabLabel}
                  </span>
                )}
                <Button variant="ghost" disabled={saving} onClick={dirty.discard}>
                  Discard
                </Button>
                {/* Save also closes Settings, once the save has worked. */}
                <Button variant="primary" disabled={saving} onClick={() => saveThen(() => onOpenChange(false))}>
                  {saving ? 'Saving...' : 'Save'}
                </Button>
              </>
            ) : (
              <Button variant="primary" onClick={close}>
                Done
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
      <UnsavedDialog
        open={!!pending}
        section={tabLabel}
        onCancel={() => setPending(null)}
        onDiscard={() => {
          dirty?.discard();
          setDirty(null);
          const then = pending;
          setPending(null);
          then?.();
        }}
        onSave={() => {
          const then = pending;
          setPending(null);
          saveThen(then);
        }}
      />
    </Dialog.Root>
  );
}
