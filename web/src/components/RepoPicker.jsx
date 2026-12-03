import { FolderGit2, Layers, Star } from 'lucide-react';
import { toast } from 'sonner';
import { ALL_REPOS, FAVORITE_REPOS, useSaveConfig } from '../lib/api.js';
import { cx, timeAgo } from '../lib/util.js';
import { Picker } from './Picker.jsx';
import { Truncate } from './ui.jsx';
import { IS_MAC, MOD_KEY } from '../lib/keys.js';

const ACTIVE_DAYS = 30;

export function RepoPicker({ repos, value, onChange, config }) {
  const saveConfig = useSaveConfig();
  const favorites = config.favoriteRepos || [];
  const favSet = new Set(favorites.map((f) => f.toLowerCase()));
  const isFav = (name) => favSet.has(name.toLowerCase());

  const toggleFavorite = (name) => {
    const next = isFav(name) ? favorites.filter((f) => f.toLowerCase() !== name.toLowerCase()) : [...favorites, name];
    saveConfig.mutate({ favoriteRepos: next });
    toast(isFav(name) ? `Removed ${name} from favorites` : `Added ${name} to favorites`);
  };

  const cutoff = Date.now() - ACTIVE_DAYS * 86400000;
  const repoItem = (r) => ({
    value: r.name,
    label: r.name,
    right: r.lastPush ? timeAgo(r.lastPush) : 'no pushes',
    keywords: [r.lastPushedBy || ''],
    icon: <FolderGit2 size={15} className="shrink-0 text-ink-3" />,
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
          ? [{ value: FAVORITE_REPOS, label: 'Favorites', hint: favs.map((f) => f.name).join(', '), icon: <Star size={15} className="shrink-0 fill-warn text-warn" /> }]
          : []),
      ],
    },
    { heading: 'Favorites', items: favs.map(repoItem) },
    { heading: `Active in the last ${ACTIVE_DAYS} days`, items: active.map(repoItem) },
    { heading: 'Inactive', items: inactive.map(repoItem) },
  ];

  const label =
    value === ALL_REPOS ? 'All active repositories' : value === FAVORITE_REPOS ? 'Favorite repositories' : value;
  const triggerIcon =
    value === ALL_REPOS ? <Layers size={14} className="text-accent-text" /> : value === FAVORITE_REPOS || isFav(value) ? <Star size={14} className="fill-warn text-warn" /> : <FolderGit2 size={14} className="text-ink-3" />;

  return (
    <Picker
      value={value}
      groups={groups}
      onSelect={onChange}
      width={400}
      placeholder={`Search ${repos.length} repositories...`}
      // A label with a chevron, like the team and sprint pickers in the top bar; -ml-2 lines its icon up with the panel.
      variant="inline"
      triggerClassName="-ml-2 max-w-full"
      trigger={
        <span className="flex min-w-0 items-center gap-2">
          {triggerIcon}
          <Truncate>{label}</Truncate>
        </span>
      }
      renderAction={(item, highlighted) =>
        item.repo ? (
          <button
            type="button"
            aria-label={isFav(item.value) ? `Unfavorite ${item.value}` : `Favorite ${item.value}`}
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
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && highlighted && !highlighted.startsWith('*')) {
          e.preventDefault();
          toggleFavorite(highlighted);
        }
      }}
      footer={
        <span className="flex items-center gap-1.5">
          <Star size={12} /> Click the star or press <kbd>{MOD_KEY}</kbd>{IS_MAC ? '' : '+'}<kbd>S</kbd> to favorite. Favorites stay on top.
        </span>
      }
    />
  );
}
