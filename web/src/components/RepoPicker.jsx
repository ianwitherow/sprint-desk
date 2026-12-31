import { Check, FolderGit2, Folders, Layers, Star } from 'lucide-react';
import { toast } from 'sonner';
import { ALL_REPOS, FAVORITE_REPOS, joinRepos, repoSet, useSaveConfig } from '../lib/api.js';
import { cx, timeAgo } from '../lib/util.js';
import { Picker } from './Picker.jsx';
import { Truncate } from './ui.jsx';
import { IS_MAC, MOD_KEY } from '../lib/keys.js';

const ACTIVE_DAYS = 30;

/**
 * A repo row's folder icon, swapped for a checkbox on hover, on the highlighted row, and while the repo is in the feed
 * (the tree rows' checkboxes work the same way). Ticking it adds the repo to the feed and leaves the list open.
 */
function RepoCheck({ name, on, onToggle }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={on ? `Take ${name} out of the feed` : `Add ${name} to the feed`}
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(name);
      }}
      className="group/check flex size-[15px] shrink-0 items-center justify-center"
    >
      <FolderGit2 size={15} className={cx('text-ink-3', on ? 'hidden' : 'group-hover/item:hidden group-data-[selected=true]/item:hidden')} />
      <span
        className={cx(
          'size-[15px] items-center justify-center rounded-[4px] border transition-colors',
          on ? 'flex border-accent bg-accent text-accent-ink' : 'hidden border-ink-3 bg-raised group-hover/check:border-ink group-hover/item:flex group-data-[selected=true]/item:flex',
        )}
      >
        {on && <Check size={11} strokeWidth={3.2} />}
      </span>
    </button>
  );
}

export function RepoPicker({ repos, value, onChange, config }) {
  const saveConfig = useSaveConfig();
  const favorites = config.favoriteRepos || [];
  const favSet = new Set(favorites.map((f) => f.toLowerCase()));
  const isFav = (name) => favSet.has(name.toLowerCase());

  const toggleFavorite = (name) => {
    const next = isFav(name) ? favorites.filter((f) => f.toLowerCase() !== name.toLowerCase()) : [...favorites, name];
    saveConfig.mutate({ favoriteRepos: next });
    toast(isFav(name) ? `Removed ${name} from your repositories` : `Added ${name} to your repositories`);
  };

  // The repos in the feed: several (a set), one, or none (All and Your repositories are feeds of their own).
  const set = repoSet(value);
  const picked = set || (value && !value.startsWith('*') ? [value] : []);
  const isPicked = (name) => picked.some((p) => p.toLowerCase() === name.toLowerCase());
  // Ticking adds a repo to the feed or takes it out; taking out the last one goes back to All.
  const toggle = (name) => {
    const next = isPicked(name) ? picked.filter((p) => p.toLowerCase() !== name.toLowerCase()) : [...picked, name];
    onChange(next.length ? joinRepos(next) : ALL_REPOS);
  };

  const cutoff = Date.now() - ACTIVE_DAYS * 86400000;
  const repoItem = (r) => ({
    value: r.name,
    label: r.name,
    right: r.lastPush ? timeAgo(r.lastPush) : 'no pushes',
    keywords: [r.lastPushedBy || ''],
    icon: <RepoCheck name={r.name} on={isPicked(r.name)} onToggle={toggle} />,
    repo: true,
  });
  const favs = repos.filter((r) => isFav(r.name));
  const others = repos.filter((r) => !isFav(r.name));
  const active = others.filter((r) => r.lastPush && new Date(r.lastPush).getTime() >= cutoff);
  const inactive = others.filter((r) => !active.includes(r));

  const groups = [
    {
      heading: 'Feeds',
      items: [
        { value: ALL_REPOS, label: 'All active repositories', hint: 'Every repo pushed to in the last 14 days', icon: <Layers size={15} className="shrink-0 text-accent-text" /> },
        ...(favs.length
          ? [{ value: FAVORITE_REPOS, label: 'Your repositories', hint: favs.map((f) => f.name).join(', '), icon: <Star size={15} className="shrink-0 fill-warn text-warn" /> }]
          : []),
      ],
    },
    { heading: 'Your repositories', items: favs.map(repoItem) },
    { heading: `Active in the last ${ACTIVE_DAYS} days`, items: active.map(repoItem) },
    { heading: 'Inactive', items: inactive.map(repoItem) },
  ];

  const label = value === ALL_REPOS ? 'All active repositories' : value === FAVORITE_REPOS ? 'Your repositories' : set ? set.join(', ') : value;
  const triggerIcon =
    value === ALL_REPOS ? (
      <Layers size={14} className="shrink-0 text-accent-text" />
    ) : set ? (
      <Folders size={14} className="shrink-0 text-ink-3" />
    ) : value === FAVORITE_REPOS || isFav(value) ? (
      <Star size={14} className="shrink-0 fill-warn text-warn" />
    ) : (
      <FolderGit2 size={14} className="shrink-0 text-ink-3" />
    );
  // The real name for a highlighted row (the list's value may differ in case).
  const repoNamed = (v) => repos.find((r) => r.name.toLowerCase() === v.toLowerCase())?.name;

  return (
    <Picker
      value={value}
      groups={groups}
      onSelect={onChange}
      width={400}
      placeholder={`Search ${repos.length} repositories...`}
      // A label with a chevron, like the team and sprint pickers in the top bar; -ml-2 lines its icon up with the panel.
      variant="inline"
      triggerClassName="max-w-full"
      // Repo rows show they're in the feed with their checkbox; the check mark is for the All and Your repositories feeds.
      isSelected={(item) => !item.repo && item.value === value}
      trigger={
        // pl-0.5: the icon lines up with the search box's icon below.
        <span className="flex min-w-0 items-center gap-2 pl-0.5">
          {triggerIcon}
          <Truncate>{label}</Truncate>
        </span>
      }
      renderAction={(item, highlighted) =>
        item.repo ? (
          <button
            type="button"
            aria-label={isFav(item.value) ? `Remove ${item.value} from your repositories` : `Add ${item.value} to your repositories`}
            onPointerDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              toggleFavorite(item.value);
            }}
            className={cx(
              'flex size-6 shrink-0 items-center justify-center rounded-md transition-opacity hover:bg-line',
              isFav(item.value) || highlighted ? 'opacity-100' : 'opacity-0 group-hover/item:opacity-100',
            )}
          >
            <Star size={14} className={isFav(item.value) ? 'fill-warn text-warn' : 'text-ink-3'} />
          </button>
        ) : null
      }
      onKeyAction={(e, highlighted) => {
        const name = highlighted && !highlighted.startsWith('*') ? repoNamed(highlighted) : null;
        if (!name) return;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          toggleFavorite(name);
        }
        // Shift+Enter ticks the highlighted repo, like its checkbox, instead of showing only it.
        if (e.shiftKey && e.key === 'Enter') {
          e.preventDefault();
          toggle(name);
        }
      }}
      footer={
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5">
            <Check size={12} /> Tick repos (or <kbd>Shift</kbd>+<kbd>Enter</kbd>) to show several together.
          </span>
          <span className="flex items-center gap-1.5">
            <Star size={12} /> Click the star or press <kbd>{MOD_KEY}</kbd>
            {IS_MAC ? '' : '+'}
            <kbd>S</kbd> to add it to your repositories, kept on top.
          </span>
        </span>
      }
    />
  );
}
