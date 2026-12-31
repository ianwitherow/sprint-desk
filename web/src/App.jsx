import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, CalendarArrowRight, CalendarClock, CalendarDays, ChevronsDownUp, ChevronsUpDown, CircleCheck, Columns3, Crosshair, EyeOff, ListTree, Moon, Paperclip, Pin, Plus, RefreshCw, Rocket, Settings, SquareTerminal, User } from 'lucide-react';
import { useIsMobile, useNarrowTabs } from './lib/media.js';
import { useStable } from './lib/stable.js';
import { ALL_REPOS, FAVORITE_REPOS, api, closeKidsAsk, deleteItems, restoreItems, useCan, useCarryover, useChildTypes, useFeedActions, useSetParent, useReorder, useConfig, useFocus, useItems, useIterations, useRepos, useSaveConfig, useSaveFocus, useSetState, useSprint, useTeams, useTypes, usePrStatus, useStages, useOnTest } from './lib/api.js';
import { shippingOf, tracksStages } from './lib/stages.js';
import { finishState, targetState, workflowColumns } from './lib/workflow.js';
import { automatedState, automations, returnedState } from './lib/automations.js';
import { fmtHours, itemKey, useNow, useWeek, useWeekTotals, weekOf } from './lib/time.js';
import { branchName, copyText, cx, displayName, limitUpcoming, load, nameFormatter, save, sprintRels, workdaysAfter } from './lib/util.js';
import { TREE_TOPS, childrenMap, inScope, isDone, isFiltering, isMine, readyToClose, sprintStats, treeParentId, visibleRows } from './lib/workitems.js';
import { SCHEMES, useThemePrefs } from './lib/theme.js';
import { AppContext, Button, Chip, Empty, IconButton, Skeleton, Tip, escapeUsed } from './components/ui.jsx';
import { TopBar } from './components/TopBar.jsx';
import { UpdateNotice, useUpdateDot } from './components/Updates.jsx';
import { FeedButton, useFeedWatcher, useReminderWatcher } from './components/Feed.jsx';
import { SprintHeader, SprintHeaderSkeleton, SprintLine } from './components/SprintHeader.jsx';
import { TreeFilterBar } from './components/TreeHeader.jsx';
import { SprintToolbar, SprintTree } from './components/SprintTree.jsx';
import { PaneResizer } from './components/PaneResizer.jsx';
import { DetailSheet } from './components/DetailSheet.jsx';
import { CommandPalette } from './components/CommandPalette.jsx';
import { SettingsDialog } from './components/SettingsDialog.jsx';
import { PatDialog, PatSetup } from './components/PatPrompt.jsx';
import { FocusTray, dragItem, isDragFrom, isItemDrag, readDrag } from './components/FocusTray.jsx';
import { dragIdOf } from './lib/drag.js';
import { BulkBar, FlightCard, SprintDropZones, dragBadge, sprintTargets, useBulk } from './components/Bulk.jsx';
import { CarryOverBanner } from './components/CarryOver.jsx';
import { PANE_PICKS, SprintRail, SprintPane } from './components/SprintPane.jsx';
import { AnimatePresence } from 'motion/react';
import { TimerPill, TimerProvider, useTimerControl } from './components/Time.jsx';
import { PreviewHost } from './components/Preview.jsx';
import { WeekView } from './components/WeekView.jsx';
import { WeekPage } from './components/WeekPage.jsx';
import { SprintBoard, buildCards } from './components/SprintBoard.jsx';
import { FocusView } from './components/FocusView.jsx';
import { ActivityView } from './components/Activity.jsx';
import { ShippedView } from './components/ShippedView.jsx';
import { PersonPicker } from './components/PersonPicker.jsx';
import { ReleaseNoteDialog } from './components/ReleaseNote.jsx';
import { UnsavedPrompt } from './components/Unsaved.jsx';
import { ParentDialog } from './components/ParentPicker.jsx';
import { sessionsByItem, useSessions } from './components/Sessions.jsx';
import { record } from './lib/undo.js';
import { leavePanel } from './lib/unsaved.js';
import { DeleteDialog, askDelete, deleteAsking } from './components/DeleteDialog.jsx';
import { CloseKidsDialog } from './components/CloseKidsDialog.jsx';
import { TagsDialog, tagsAsking } from './components/TagsDialog.jsx';
import { NewItemDialog, askNewItem } from './components/NewItem.jsx';
import { ChangeTypeDialog } from './components/ChangeType.jsx';
import { SplitDialog } from './components/SplitDialog.jsx';

const EMPTY_FOCUS = { now: [], next: [], log: [] };
// Now holds the focused item plus up to two more; anything past that moves to the top of Next.
const NOW_LIMIT = 3;
/** How long a row keeps its NEW tag after being added to the sprint, unless its bell entry is dismissed first. */
const NEW_WORKDAYS = 2;
function capNow(lanes, keepId) {
  const over = [];
  while (lanes.now.length > NOW_LIMIT) over.unshift(...lanes.now.splice(lanes.now.findLastIndex((x) => x !== keepId), 1));
  lanes.next = [...over, ...lanes.next.filter((x) => !over.includes(x))];
  return over;
}
const EMPTY_PEOPLE = [];
const NO_ITERATIONS = [];
const NO_ITEMS = [];
const NO_TOTALS = new Map();
const BACKLOG_ITERATION = { id: 'backlog', name: 'Team backlog', timeFrame: 'backlog', startDate: null, finishDate: null };
const EVERYTHING_ITERATION = { id: 'everything', name: 'Everything', timeFrame: 'everything', startDate: null, finishDate: null };
const hashId = () => Number(location.hash.match(/^#item=(\d+)$/)?.[1]) || null;
// The URL holds what you're looking at, so Back/Forward work and a copied link opens the same place:
// ?view=focus|board|tree|week[-full]|activity &team= &sprint=<name, when not the current one> &column=<workflow column> #item=<id>
const VIEW_PARAM = { sprint: 'tree', board: 'board', focus: 'focus', week: 'week', activity: 'activity', shipped: 'shipped' };
const parseView = (v) => (v === 'tree' || v === 'sprint' ? 'sprint' : v?.startsWith('week') ? 'week' : ['board', 'focus', 'activity', 'shipped'].includes(v) ? v : null);
/** Whose work the sprint view shows, from its key: 'all', 'unassigned', 'me', or a teammate's id. */
function scopeFrom(key, people, me) {
  if (key === 'all') return { kind: 'all', label: 'Everyone' };
  // hidden: how the tree describes children this filter hides ("2 more not assigned to you").
  if (key === 'unassigned') return { kind: 'unassigned', label: 'Unassigned', hidden: 'assigned to someone' };
  const p = key !== 'me' && people.find((x) => x.id === key);
  if (p) {
    const first = displayName(p.displayName).split(' ')[0];
    return { kind: 'person', person: p, label: `${first}'s work`, hidden: `not assigned to ${first}`, whose: `${first}'s` };
  }
  return { kind: 'person', person: me, label: 'Your work', hidden: 'not assigned to you', whose: 'your' };
}
const NO_FOLDS = new Set();
// What "View in tree" says it turned off.
const FILTER_NAMES = { text: 'the text filter', group: 'the feature filter', column: 'the status filter', states: 'the state filter', tags: 'the tag filter', hideParked: 'Hide parked', needsDrive: 'Drive files to attach', readyClose: 'Ready to close', hideNice: 'Hide nice-to-haves', hideDone: 'Hide done' };

/**
 * The view a visit starts on when the URL doesn't name one: the last one, or the one set in Settings > Appearance. That
 * setting is only for fresh visits (a new tab, typing the address); a reload or Back keeps the last view.
 */
function startingView() {
  const last = load('view', 'sprint');
  const start = load('startView', 'last');
  const fresh = performance.getEntriesByType?.('navigation')[0]?.type === 'navigate';
  return (fresh && start !== 'last' && parseView(start)) || last;
}

function readUrl() {
  const q = new URLSearchParams(location.search);
  // The Tree's status filter: workflow column indexes, comma-separated ("1,2"; a single one from older links works too).
  const cols = (q.get('column') || '').split(',').filter((c) => c !== '' && !isNaN(c)).map(Number);
  return { view: parseView(q.get('view')), item: hashId(), column: cols.length ? cols : null, sprint: q.get('sprint'), team: q.get('team') };
}

function isTyping(e) {
  return e.target.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]:not(aside)');
}

const LANE_NAME = { now: 'Now', next: 'Next' };
const laneIds = (f) => ({ now: f.now.map((e) => e.id), next: f.next.map((e) => e.id) });
// The state changes automations made as items went into Next, so saving the lanes back (Undo) keeps them.
const movedOf = (f) => Object.fromEntries(f.next.filter((e) => e.moved).map((e) => [e.id, e.moved]));
// The lanes as they are, to save back on Undo: order, automation marks, and when each item was pinned.
const lanesNow = (f) => ({ ...laneIds(f), moved: movedOf(f), since: Object.fromEntries([...f.now, ...f.next].map((e) => [e.id, e.since])) });
// What automations did, for a toast: "Moved to Active (was New)" or "#1 to Active, #2 to New".
const movesText = (moves) => `${moves.length === 1 ? `Moved to ${moves[0].to} (was ${moves[0].from})` : moves.map((m) => `#${m.id} to ${m.to}`).join(', ')} · Automations`;
const bumpedNotice = (bumped) => (bumped.length ? { title: `Moved ${bumped.map((x) => `#${x}`).join(', ')} to Next`, description: `Now holds up to ${NOW_LIMIT} items.` } : null);

export function App() {
  const mobile = useIsMobile();
  const narrowTabs = useNarrowTabs();
  const qc = useQueryClient();
  const configQ = useConfig();
  const config = configQ.data;
  const ready = !!config;
  const saveConfig = useSaveConfig();
  const theme = useThemePrefs();

  const types = useTypes(ready).data || {};
  const teamsQ = useTeams(ready);
  const teams = teamsQ.data || [];
  const [team, setTeam] = useState('');
  const [iterationId, setIterationId] = useState('');
  const iterationsQ = useIterations(team);
  const teamIterations = iterationsQ.data || NO_ITERATIONS;
  // The team's sprints plus Backlog and Everything entries, so the unscheduled work (or all of it) can be browsed like a
  // sprint.
  // A team with no sprints at all gets just the Backlog, once its sprint list has come back (not while it loads).
  const iterationsSettled = !iterationsQ.isPending;
  const iterations = useMemo(
    () => (teamIterations.length || iterationsSettled ? [...teamIterations, BACKLOG_ITERATION, EVERYTHING_ITERATION] : teamIterations),
    [teamIterations, iterationsSettled],
  );
  // The sprint picker and search offer only the next few future sprints (Settings > My team).
  const listedIterations = useMemo(() => limitUpcoming(iterations, config?.upcomingSprints, iterationId), [iterations, config?.upcomingSprints, iterationId]);
  const sprintQ = useSprint(team, iterationId);
  const loaded = sprintQ.data?.items || NO_ITEMS;
  // In the backlog, work the workflow already counts as done is dropped, unless open work sits under it.
  const items = useMemo(() => {
    if (iterationId !== 'backlog') return loaded;
    const byId = new Map(loaded.map((i) => [i.id, i]));
    const open = loaded.filter((i) => i.inSprint && !isDone(types, i));
    const above = new Set();
    for (const i of open) for (let p = byId.get(i.parentId); p && !above.has(p.id); p = byId.get(p.parentId)) above.add(p.id);
    return loaded.filter((i) => open.includes(i) || above.has(i.id)).map((i) => (i.inSprint && isDone(types, i) ? { ...i, inSprint: false } : i));
  }, [loaded, iterationId, types]);
  const iteration = sprintQ.data?.iteration || iterations.find((i) => i.id === iterationId);

  const reposQ = useRepos(ready);
  // What the token can do: without a scope, what needs it is hidden rather than failing (lib/capabilities.js).
  const can = useCan();
  const [repo, setRepo] = useState('');

  const [filters, setFilters] = useState(() => ({ hideDone: load('hideDone', false), hideParked: load('hideParked', false), states: null, tags: null, needsDrive: load('needsDrive', false), group: load('group', null), text: '', column: readUrl().column }));
  // A team or sprint named in the URL, applied once the team's iterations load.
  const urlPlace = useRef({ team: readUrl().team, sprint: readUrl().sprint });
  // Whose work the sprint view shows: 'me' (default), 'all', 'unassigned', or a teammate's identity id.
  const [scopeKey, setScopeKey] = useState(() => load('scope', 'me'));
  // The type the tree starts at ('epic', 'feature' or 'story'); types above it are left out.
  const [treeTop, setTreeTopState] = useState(() => load('treeTop', 'epic'));
  const setTreeTop = useCallback((t) => (setTreeTopState(t), save('treeTop', t)), []);
  const [savedCollapsed, setSavedCollapsed] = useState(() => new Set(load('collapsed', [])));
  // While filtering, everything starts expanded so matches are never hidden, but carets still work.
  // That collapse state is temporary and resets whenever the filters change.
  const [filterCollapsed, setFilterCollapsed] = useState(() => new Set());
  const filtering = isFiltering(filters);
  const collapsed = filtering ? filterCollapsed : savedCollapsed;
  const setCollapsed = useCallback(
    (next) => {
      if (filtering) {
        setFilterCollapsed(next);
      } else {
        setSavedCollapsed(next);
        save('collapsed', [...next]);
      }
    },
    [filtering],
  );
  useEffect(() => setFilterCollapsed((c) => (c.size ? new Set() : c)), [filters]);
  const [selectedId, setSelectedId] = useState(hashId);
  const [drawerId, setDrawerId] = useState(hashId);
  // The row whose card you opened stays highlighted after the card closes, until a click anywhere else: blank space or
  // any control, but not another row (which selects that one) or a menu or dialog on top.
  useEffect(() => {
    if (selectedId == null || drawerId) return;
    const off = (e) => {
      if (e.target.closest?.('[role=treeitem], [role=dialog], [role=menu], [data-radix-popper-content-wrapper]')) return;
      setSelectedId(null);
    };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [selectedId, drawerId]);
  // Clears the NEW tag on items you act on: open, pin, or move to a sprint (set up below, next to the tags).
  const seenNew = useRef(() => {});
  const touchNew = useCallback((ids) => seenNew.current(ids), []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Settings opened at a tab (the top bar's Read only marker opens Azure DevOps); null keeps the last one.
  const [settingsTab, setSettingsTab] = useState(null);
  const openUpdates = useCallback(() => (setSettingsTab('updates'), setSettingsOpen(true)), []);
  const updateDot = useUpdateDot();
  const [pat, setPat] = useState({ open: false, reason: null });
  const [unpinOver, setUnpinOver] = useState(false);
  // Rows checked in the tree for bulk actions; separate from selectedId, which is the keyboard cursor.
  const [checked, setChecked] = useState(() => new Set());
  // Where a shift-click or shift-arrow range starts, and what was checked before it (so the range can shrink again).
  const checkAnchor = useRef(null);
  // How many tree rows are being dragged; the sprint drop zones show under the picker while it's set.
  const [treeDrag, setTreeDrag] = useState(0);
  // The tree drag includes a story or bug shown only as a parent (greyed: it's scheduled somewhere else), so the sprint
  // on show takes the drop too: that moves it in.
  const [treeDragIn, setTreeDragIn] = useState(false);
  // The rows being dragged in the tree, so other rows can offer to take them as their children.
  const [treeDragIds, setTreeDragIds] = useState(null);
  // The sprint rows were just dropped on: the panel stays open a beat while it waggles, then closes.
  const [dropCaught, setDropCaught] = useState(null);
  const dropHold = useRef(false);
  // Where the drag started: 'tree', or 'pane' (the Sprint side of the right column), whose sprint it came from.
  const [dragFrom, setDragFrom] = useState(null);
  // The sprint pane, when it's showing: a card flying into its sprint lands there instead of the list under the picker.
  const paneTarget = useRef(null);
  // After adding or moving something into a sprint you aren't looking at, a card flies from where you acted into that
  // sprint in the panel under the picker. flight: { from: DOMRect, targetKey, item | count, verb }; landedKey: the
  // sprint that just took it, while the panel holds for a moment before folding away.
  const [flight, setFlight] = useState(null);
  const [landedKey, setLandedKey] = useState(null);
  const flightTimer = useRef(null);
  // Whether an element can be seen right now: something on top of it (the item panel, a dialog) means no.
  const onScreen = (selector) => {
    const el = document.querySelector(selector);
    const r = el?.getBoundingClientRect();
    if (!r?.width) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  };
  // Which team, view and sprint are showing (set below, once they're known): Undo only flies a card back on the same one.
  const viewSig = useRef('');
  const launch = (f) => {
    clearTimeout(flightTimer.current);
    setLandedKey(null);
    const toPane = paneTarget.current && paneTarget.current === f.targetKey && onScreen('[data-sprint-pane-card]');
    setFlight({ ...f, key: Date.now(), ...(toPane ? { selector: '[data-sprint-pane-card]' } : {}) });
  };
  // Returns the trip, for the move's Undo (fly back) and Redo (fly again), while the same view is showing.
  const flyTo = useCallback((f) => {
    launch(f);
    const sig = viewSig.current;
    const here = () => viewSig.current === sig;
    return { back: () => here() && launch({ ...f, reverse: true }), again: () => here() && launch(f) };
  }, []);
  const land = useCallback((f) => {
    // Back home after an Undo: nothing to gulp, the panel just folds away.
    if (f.reverse) {
      setFlight(null);
      return;
    }
    setLandedKey(f.targetKey);
    flightTimer.current = setTimeout(() => {
      setFlight(null);
      setLandedKey(null);
    }, 1000);
  }, []);
  useEffect(() => () => clearTimeout(flightTimer.current), []);
  const [full, setFull] = useState(() => new URLSearchParams(location.search).has('full'));
  const searchRef = useRef(null);

  // Team: saved choice, else the first team that owns a dated current sprint.
  useEffect(() => {
    if (!config || !teams.length || team) return;
    if (urlPlace.current.team && teams.some((t) => t.name === urlPlace.current.team)) {
      setTeam(urlPlace.current.team);
      return;
    }
    if (teams.some((t) => t.name === config.team)) {
      setTeam(config.team);
      return;
    }
    (async () => {
      for (const t of teams) {
        const its = await api(`/api/iterations?team=${encodeURIComponent(t.name)}`).catch(() => []);
        if (its.some((i) => i.timeFrame === 'current' && i.startDate)) {
          setTeam(t.name);
          saveConfig.mutate({ team: t.name });
          return;
        }
      }
      setTeam(teams[0].name);
    })();
  }, [config, teams, team]);

  useEffect(() => {
    if (!iterations.length || iterations.some((i) => i.id === iterationId)) return;
    const wanted = urlPlace.current.sprint && iterations.find((i) => i.name === urlPlace.current.sprint || i.id === urlPlace.current.sprint);
    urlPlace.current.sprint = null;
    if (wanted) return setIterationId(wanted.id);
    const current = iterations.find((i) => i.timeFrame === 'current') || iterations.filter((i) => i.startDate).pop() || iterations[0];
    setIterationId(current.id);
  }, [iterations, iterationId]);

  useEffect(() => {
    if (config && !repo) setRepo(config.defaultRepo || ALL_REPOS);
  }, [config, repo]);

  // Unstarring the last of your repositories would otherwise leave an empty Your repositories feed selected.
  useEffect(() => {
    if (repo === FAVORITE_REPOS && config && !config.favoriteRepos?.length) changeRepo(ALL_REPOS);
  }, [repo, config?.favoriteRepos]);

  const changeRepo = (r) => {
    setRepo(r);
    saveConfig.mutate({ defaultRepo: r });
  };
  const changeTeam = (t) => {
    setTeam(t);
    setIterationId('');
    saveConfig.mutate({ team: t });
  };

  // Hide nice-to-haves is remembered per view (tree, board, backlog); niceKey names the one showing.
  const niceKey = useRef('tree');
  const setFilter = useCallback((k, v) => {
    setFilters((f) => ({ ...f, [k]: v }));
    if (k === 'hideNice') save('hideNiceToHave', { ...load('hideNiceToHave', {}), [niceKey.current]: v });
    else if (k !== 'text' && k !== 'column' && k !== 'states' && k !== 'tags' && k !== 'readyClose') save(k, v);
  }, []);

  const me = config?.me;
  const people = config?.people || EMPTY_PEOPLE;
  const scope = useMemo(() => scopeFrom(scopeKey, people, me), [scopeKey, people, me]);
  // Parents whose filtered-out children are shown anyway (dimmed). Starts over whenever the person filter changes.
  const [revealed, setRevealed] = useState(() => new Set());
  const toggleReveal = useCallback(
    (id) =>
      setRevealed((prev) => {
        const next = new Set(prev);
        next.has(id) ? next.delete(id) : next.add(id);
        return next;
      }),
    [],
  );
  const changeScope = useCallback((k) => {
    setScopeKey(k);
    save('scope', k);
    setRevealed(new Set());
  }, []);
  // Open parents with everything under them done: a pill on their rows, and the Ready to close filter.
  const closeReady = useMemo(() => readyToClose(items, types, config), [items, types, config]);
  const readyCount = useMemo(() => [...closeReady.keys()].filter((id) => {
    const i = items.find((x) => x.id === id);
    return i?.inSprint && inScope(scope, i);
  }).length, [closeReady, items, scope]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const focusQ = useFocus(ready);
  const focus = focusQ.data || EMPTY_FOCUS;
  // Pinned items outside the loaded sprint still need titles for the tree's Desk, week grid and timer.
  const pinnedIds = useMemo(() => [...focus.now, ...focus.next].map((e) => e.id), [focus]);
  const extraIds = useMemo(() => pinnedIds.filter((id) => !byId.has(id)), [pinnedIds, byId]);
  const extraQ = useItems(extraIds);
  const extraItems = extraQ.data;
  // What the loaded items' linked pull requests are, for the marks on rows and cards; Desk items from other sprints
  // show in the Tree too.
  const marked = useMemo(() => [...items, ...(extraItems || [])], [items, extraItems]);
  const prIds = useMemo(() => (can.dev ? marked.flatMap((i) => i.prIds || []) : []), [marked, can.dev]);
  const prStatus = usePrStatus(prIds).data;
  // How far their work has gone (Settings > Shipping), for everyone, developer or not: every item, as work can reach a
  // branch by commit without a pull request.
  const stages = useStages(tracksStages(config) ? marked.map((i) => i.id).slice(0, 400) : []).data;
  // Which test environment their work is on right now (Settings > Shipping), for testers to see on the cards.
  const onTest = useOnTest(shippingOf(config).tests?.length ? marked.map((i) => i.id).slice(0, 400) : []).data;
  // The Shipped page, for anyone who can read code, once there's something to show: tracked branches or release pipelines.
  const shippedOn = can.code && (tracksStages(config) || can.deploys);
  // The Tree's Desk chip: Now and Next lead the tree, each with what's under it, and leave the tree below. Your
  // Desk, so only with your work or everyone's in view. Remembered; off by default.
  const [treeDesk, setTreeDesk] = useState(() => load('treeDesk', false));
  const toggleTreeDesk = () => setTreeDesk((v) => (save('treeDesk', !v), !v));
  const desk = useMemo(() => {
    if (!treeDesk || (scopeKey !== 'me' && scopeKey !== 'all')) return null;
    const of = (lane) => focus[lane].map((e) => byId.get(e.id) || extraItems?.find((i) => i.id === e.id)).filter(Boolean);
    return { now: of('now'), next: of('next') };
  }, [treeDesk, scopeKey, focus, byId, extraItems]);
  const rows = useMemo(
    () => visibleRows(items, { types, scope, filters, collapsed, revealed, top: treeTop, columns: workflowColumns(config, types), ready: closeReady, desk }),
    [items, types, scope, filters, collapsed, revealed, treeTop, config, closeReady, desk],
  );
  const stats = useMemo(() => sprintStats(items, types, scope, workflowColumns(config, types)), [items, types, scope, config]);
  // Tags on the work in view, with counts, for the filter menu: none, no Tags section.
  const tagCounts = useMemo(() => {
    const m = new Map();
    for (const i of items) if (i.inSprint) for (const t of i.tags || []) m.set(t, (m.get(t) || 0) + 1);
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);
  // Everyone assigned to something in the loaded sprint, offered as teammates in Settings.
  const sprintPeople = useMemo(() => {
    const m = new Map();
    for (const i of items) if (i.assignedTo?.id && !m.has(i.assignedTo.id)) m.set(i.assignedTo.id, i.assignedTo);
    return [...m.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [items]);
  // How the Tree shows who's assigned (Settings > Appearance). First names are told apart across the team and the sprint.
  const [nameStyle, setNameStyleState] = useState(() => load('treeNames', 'initials'));
  const setNameStyle = useCallback((s) => (setNameStyleState(s), save('treeNames', s)), []);
  const nameOf = useMemo(() => nameFormatter([me, ...people, ...sprintPeople], nameStyle), [me, people, sprintPeople, nameStyle]);
  // Every row the filters show, folded or not: what Select all and Ctrl+A check.
  const allRows = useMemo(
    () => (collapsed.size ? visibleRows(items, { types, scope, filters, collapsed: new Set(), revealed, top: treeTop, columns: workflowColumns(config, types), ready: closeReady, desk }) : rows),
    [rows, items, types, scope, filters, collapsed, revealed, treeTop, config, closeReady, desk],
  );
  // Checked rows hidden inside a folded parent, counted on that parent so nothing is checked out of sight.
  const checkedInside = useMemo(() => {
    const inside = new Map();
    if (!checked.size || !collapsed.size) return inside;
    for (const id of checked)
      for (let p = byId.get(byId.get(id)?.parentId); p; p = byId.get(p.parentId)) if (collapsed.has(p.id)) inside.set(p.id, (inside.get(p.id) || 0) + 1);
    return inside;
  }, [checked, collapsed, byId]);
  const sprintIds = useMemo(() => new Set(items.filter((i) => i.inSprint).map((i) => i.id)), [items]);

  const toggle = useCallback(
    (id, force) => {
      const next = new Set(collapsed);
      (force ?? !collapsed.has(id)) ? next.add(id) : next.delete(id);
      setCollapsed(next);
    },
    [collapsed, setCollapsed],
  );

  // Another item, or closing, asks first while an editor in the card has unsaved text (lib/unsaved.js).
  const drawerRef = useRef(drawerId);
  drawerRef.current = drawerId;
  const openItem = useCallback((id) => {
    const go = () => (setSelectedId(id), setDrawerId(id));
    if (id === drawerRef.current) go();
    else leavePanel(go);
  }, []);
  const closeItem = useCallback(() => leavePanel(() => (setDrawerId(null), setFull(false))), []);
  // A click on a toast about an item (main.jsx) opens its card.
  useEffect(() => {
    const on = (e) => openItem(e.detail);
    window.addEventListener('sd:open-item', on);
    return () => window.removeEventListener('sd:open-item', on);
  }, [openItem]);
  // The items opened since the card opened, for its Back and Forward. Closing the card starts over.
  const [trail, setTrail] = useState(() => ({ ids: drawerId ? [drawerId] : [], at: drawerId ? 0 : -1 }));
  useEffect(() => {
    setTrail((t) => {
      if (!drawerId) return t.ids.length ? { ids: [], at: -1 } : t;
      if (t.ids[t.at] === drawerId) return t;
      // The browser's Back and Forward move along the trail too.
      if (t.ids[t.at - 1] === drawerId) return { ...t, at: t.at - 1 };
      if (t.ids[t.at + 1] === drawerId) return { ...t, at: t.at + 1 };
      const ids = [...t.ids.slice(0, t.at + 1), drawerId].slice(-50);
      return { ids, at: ids.length - 1 };
    });
  }, [drawerId]);
  const goTrail = useCallback(
    (delta) => {
      const id = trail.ids[trail.at + delta];
      if (!id) return;
      leavePanel(() => {
        setTrail((t) => ({ ...t, at: t.at + delta }));
        setSelectedId(id);
        setDrawerId(id);
      });
    },
    [trail],
  );

  // Until config loads, the full-page connect form handles a missing or rejected token. A 401 from then
  // (the startup "setup needed" itself) must not queue the dialog, or it pops up right after connecting.
  const hasConfig = useRef(false);
  hasConfig.current = !!config;
  useEffect(() => {
    const onAuth = (e) => hasConfig.current && setPat({ open: true, reason: e.detail });
    window.addEventListener('ado:auth', onAuth);
    return () => window.removeEventListener('ado:auth', onAuth);
  }, []);


  // A few real sprint items, with parents, for the branch name preview in Settings.
  const branchSamples = useMemo(() => {
    const leaves = items.filter((i) => i.inSprint && /story|bug|task/i.test(i.type));
    return leaves.slice(0, 4).map((i) => {
      const ancestors = [];
      for (let p = byId.get(i.parentId); p; p = byId.get(p.parentId)) ancestors.unshift(p);
      return { ...i, ancestors };
    });
  }, [items, byId]);

  const treeCards = useMemo(
    () => (types ? buildCards(items, { mode: 'tasks', types, scope, filters: { ...filters, group: null } }) : []),
    [items, types, scope, filters],
  );



  const copyBranch = useCallback(
    async (item) => {
      const ancestors = [];
      for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) ancestors.unshift(p);
      const name = branchName(config, { ...item, ancestors: item.ancestors || (ancestors.length ? ancestors : item.path) });
      try {
        await copyText(name);
        toast.success('Copied branch name', { description: name });
      } catch {
        toast.error('Clipboard unavailable');
      }
    },
    [config, byId],
  );

  const saveFocus = useSaveFocus();
  const focusLane = useMemo(() => {
    const m = new Map();
    focus.now.forEach((e) => m.set(e.id, 'now'));
    focus.next.forEach((e) => m.set(e.id, 'next'));
    return m;
  }, [focus]);
  // Pinning a parent covers its whole family: every sprint row under a pinned item maps to { root, lane }.
  const focusInherited = useMemo(() => {
    const m = new Map();
    const kids = childrenMap(items);
    const walk = (id, root, lane) => {
      for (const c of kids.get(id) || []) {
        if (m.has(c.id)) continue;
        m.set(c.id, { root, lane });
        walk(c.id, root, lane);
      }
    };
    focus.now.forEach((e) => walk(e.id, e.id, 'now'));
    focus.next.forEach((e) => walk(e.id, e.id, 'next'));
    return m;
  }, [items, focus]);
  const descendantsOf = useCallback(
    (id) => {
      const kids = childrenMap(items);
      const out = new Set();
      const walk = (pid) => (kids.get(pid) || []).forEach((c) => (out.has(c.id) ? null : (out.add(c.id), walk(c.id))));
      walk(id);
      return out;
    },
    [items],
  );
  const setItemState = useSetState();
  // Pinned items by id, sprint or not. Set further down, once the pins outside the sprint have loaded.
  const itemFor = useRef(() => null);
  /**
   * Settings > Automations for a change of lanes: going into Now or Next can move an item's state along, and
   * taking it out of Next (not into Now, and not folded into a pinned parent) can put back what going in did.
   * Returns the moves for items already loaded ({ id, from, to, next }), and the ones to look up first.
   */
  const planAutomations = useCallback(
    (before, lanes) => {
      const rules = automations(config);
      const moves = [];
      const later = [];
      // A read-only token can't move anything.
      if (can.readOnly || (!rules.intoNow && !rules.intoNext && !rules.leaveNext)) return { moves, later };
      const wasNow = new Set(before.now);
      const wasNext = new Set(before.next);
      const pinned = new Set([...lanes.now, ...lanes.next]);
      const covered = (id) => {
        for (let p = byId.get(byId.get(id)?.parentId); p; p = byId.get(p.parentId)) if (pinned.has(p.id)) return true;
        return !!itemFor.current(id)?.path?.some((a) => pinned.has(a.id));
      };
      const wants = [
        ...(rules.intoNow ? lanes.now.filter((id) => !wasNow.has(id)).map((id) => ({ id, rule: 'intoNow' })) : []),
        ...(rules.intoNext ? lanes.next.filter((id) => !wasNext.has(id)).map((id) => ({ id, rule: 'intoNext' })) : []),
        ...before.next.filter((id) => before.moved[id] && !pinned.has(id) && !covered(id)).map((id) => ({ id, rule: 'leaveNext', moved: before.moved[id] })),
      ];
      for (const w of wants) {
        const item = itemFor.current(w.id);
        if (!item) later.push(w);
        else {
          const to = w.rule === 'leaveNext' ? returnedState(config, types, item, w.moved) : automatedState(config, types, w.rule, item);
          if (to) moves.push({ id: w.id, from: item.state, to, next: w.rule === 'intoNext' });
        }
      }
      return { moves, later };
    },
    [config, types, byId, can.readOnly],
  );
  // Sets each move's `key` state ('to', or 'from' to undo).
  const applyMoves = useCallback(
    (moves, key) =>
      moves.forEach((m) => setItemState.mutate({ id: m.id, state: m[key] }, { onError: (e) => toast.error(`Couldn't move #${m.id} to ${m[key]}`, { description: e.message }) })),
    [setItemState],
  );
  // Every change to the lanes is one undoable step. `notice` also shows a toast for it with Undo. State changes
  // from Settings > Automations are part of the same step, and always show.
  // Items pinned in this tab, so an item pinned while already finished isn't taken straight back off (Settings >
  // Automations).
  const pinnedHere = useRef(new Set());
  const saveLanes = useCallback(
    (lanes, label, notice) => {
      const before = lanesNow(focus);
      const had = new Set([...before.now, ...before.next]);
      for (const id of [...lanes.now, ...lanes.next]) if (!had.has(id)) pinnedHere.current.add(id);
      const { moves, later } = planAutomations(before, lanes);
      const after = { ...lanes, moved: Object.fromEntries(moves.filter((m) => m.next).map((m) => [m.id, { from: m.from, to: m.to }])) };
      saveFocus.mutate(after);
      applyMoves(moves, 'to');
      record(
        label,
        { undo: () => (saveFocus.mutate(before), applyMoves(moves, 'from')), redo: () => (saveFocus.mutate(after), applyMoves(moves, 'to')) },
        moves.length ? { ...notice, description: [notice?.description, movesText(moves)].filter(Boolean).join(' · ') } : notice,
      );
      if (!later.length) return;
      // Items pinned from outside the sprint aren't loaded yet: look them up, then move them as a step of their own.
      api(`/api/items?ids=${later.map((w) => w.id).join(',')}`)
        .then((found) => {
          const moves = later
            .map((w) => {
              const item = found.find((i) => i.id === w.id);
              const to = !item ? null : w.rule === 'leaveNext' ? returnedState(config, types, item, w.moved) : automatedState(config, types, w.rule, item);
              return to && { id: w.id, from: item.state, to, next: w.rule === 'intoNext' };
            })
            .filter(Boolean);
          if (!moves.length) return;
          const marks = Object.fromEntries(moves.filter((m) => m.next).map((m) => [m.id, { from: m.from, to: m.to }]));
          if (Object.keys(marks).length) saveFocus.mutate({ moved: marks });
          applyMoves(moves, 'to');
          const title = moves.length === 1 ? `#${moves[0].id} moved to ${moves[0].to}` : `Moved ${moves.length} items`;
          record(title, { undo: () => applyMoves(moves, 'from'), redo: () => applyMoves(moves, 'to') }, { title, description: movesText(moves) });
        })
        .catch(() => {});
    },
    [focus, saveFocus, planAutomations, applyMoves, config, types],
  );
  // The item just added to Now behind the current focus, so the Focus view can offer the switch instead of making it.
  const [nowAdded, setNowAdded] = useState(null);
  /** Puts id in a lane (moving it if it is already pinned), before beforeId or at the end. `notice` toasts the change. */
  const pin = useCallback(
    (id, lane, beforeId = null, { notice = false } = {}) => {
      if (beforeId === id) return;
      const cover = focusInherited.get(id);
      if (cover && !focusLane.has(id)) {
        toast(`Already covered by pinned #${cover.root}`, { description: 'Pinning a parent includes everything under it.' });
        return;
      }
      // Children pinned on their own fold into a newly pinned parent.
      const absorbed = descendantsOf(id);
      const keep = (x) => x !== id && !absorbed.has(x);
      const merged = [...focus.now, ...focus.next].filter((e) => absorbed.has(e.id)).map((e) => `#${e.id}`);
      const lanes = { now: focus.now.map((e) => e.id).filter(keep), next: focus.next.map((e) => e.id).filter(keep) };
      const target = lanes[lane];
      const at = beforeId == null ? -1 : target.indexOf(beforeId);
      at >= 0 ? target.splice(at, 0, id) : target.push(id);
      const bumped = capNow(lanes, id);
      const from = focusLane.get(id);
      const label = from === lane ? `Reordered ${LANE_NAME[lane]}` : `${from ? 'Moved' : 'Pinned'} #${id} to ${LANE_NAME[lane]}`;
      saveLanes(lanes, label, bumpedNotice(bumped) || (notice ? {} : null));
      touchNew([id]);
      if (lane === 'now' && focus.now.length && !focus.now.some((e) => e.id === id)) setNowAdded({ id, at: Date.now() });
      if (merged.length) toast(`Folded ${merged.join(', ')} into #${id}`, { description: 'They are covered by the parent now.' });
    },
    [focus, focusLane, focusInherited, descendantsOf, saveLanes, touchNew],
  );
  const unpin = useCallback(
    (id, { notice = false } = {}) =>
      saveLanes({ now: focus.now.map((e) => e.id).filter((x) => x !== id), next: focus.next.map((e) => e.id).filter((x) => x !== id) }, `Unpinned #${id}`, notice ? {} : null),
    [focus, saveLanes],
  );
  /** Several items into one lane as a single step. A checked parent covers checked children under it. */
  const pinMany = useCallback(
    (ids, lane) => {
      const under = new Set(ids.flatMap((id) => [...descendantsOf(id)]));
      const pick = ids.filter((id) => !under.has(id) && !(focusInherited.has(id) && !focusLane.has(id)) && focusLane.get(id) !== lane);
      if (!pick.length) return toast(`Already in ${LANE_NAME[lane]}`, { description: 'Or covered by a pinned parent.' });
      const absorbed = new Set(pick.flatMap((id) => [...descendantsOf(id)]));
      const keep = (x) => !pick.includes(x) && !absorbed.has(x);
      const lanes = { now: focus.now.map((e) => e.id).filter(keep), next: focus.next.map((e) => e.id).filter(keep) };
      lanes[lane].push(...pick);
      const bumped = capNow(lanes, pick[0]);
      const label = `Added ${pick.length} item${pick.length === 1 ? '' : 's'} to ${LANE_NAME[lane]}`;
      saveLanes(lanes, label, bumpedNotice(bumped) || { description: pick.map((x) => `#${x}`).join(', ') });
      touchNew(pick);
    },
    [focus, focusLane, focusInherited, descendantsOf, saveLanes, touchNew],
  );
  // Focus view: make an item the focus (first in Now). The previous focus stays in Now behind it.
  const focusOn = useCallback(
    (requested) => {
      let id = requested;
      const cover = focusInherited.get(id);
      if (cover && !focusLane.has(id)) {
        if (cover.lane === 'now') return;
        id = cover.root;
      }
      const absorbed = descendantsOf(id);
      const keep = (x) => x !== id && !absorbed.has(x);
      const lanes = { now: [id, ...focus.now.map((e) => e.id).filter(keep)], next: focus.next.map((e) => e.id).filter(keep) };
      const bumped = capNow(lanes, id);
      saveLanes(lanes, `Focused on #${id}`, bumpedNotice(bumped));
    },
    [focus, focusLane, focusInherited, descendantsOf, saveLanes],
  );
  // Finishes the Now item (its type's finished state from Settings > Workflow), or moves it to the workflow column
  // `colIdx`, and takes it out of Now.
  const markDone = useCallback(
    (item, colIdx) => {
      const col = colIdx == null ? null : workflowColumns(config, types)[colIdx];
      const state = col ? targetState(col, item, types) : finishState(config, types, item.type);
      if (!state) {
        toast.error(col ? `"${col.name}" has no state for a ${item.type}` : `No finished state is set for a ${item.type}`, { description: col ? 'Check Settings → Board.' : 'Check Settings → Workflow.' });
        return;
      }
      const before = { state: item.state, ...lanesNow(focus) };
      const after = { now: before.now.filter((x) => x !== item.id), next: before.next };
      setItemState.mutate(
        { id: item.id, state },
        {
          onSuccess: () => {
            saveFocus.mutate(after);
            record(
              `Moved #${item.id} to ${state}`,
              {
                undo: () => (setItemState.mutate({ id: item.id, state: before.state }), saveFocus.mutate({ now: before.now, next: before.next, moved: before.moved, since: before.since })),
                redo: () => (setItemState.mutate({ id: item.id, state }), saveFocus.mutate(after)),
              },
              { title: `#${item.id} moved to ${state}`, description: item.title },
            );
          },
          onError: (e) => toast.error(`Couldn't mark #${item.id} ${state}`, { description: e.message }),
        },
      );
    },
    [config, types, focus, saveFocus, setItemState],
  );

  // Deletes items (confirmed in DeleteDialog) into the Recycle Bin. They come off Now and Next and out of the
  // selection, and the card closes if it shows one. Undo restores them and their pins.
  const removeItems = useCallback(
    async (list) => {
      const one = list.length === 1 ? list[0] : null;
      // Closes it even with an edit open: the item's gone.
      if (drawerId && list.some((i) => i.id === drawerId)) (setDrawerId(null), setFull(false));
      const { done, error } = await deleteItems(
        qc,
        list.map((i) => i.id),
      );
      if (!done.length) return toast.error(`Couldn't delete ${one ? `#${one.id}` : `${list.length} items`}`, { description: error?.message });
      const gone = new Set(done);
      setChecked((c) => (done.some((id) => c.has(id)) ? new Set([...c].filter((id) => !gone.has(id))) : c));
      const before = lanesNow(focus);
      const pinned = [...before.now, ...before.next].some((id) => gone.has(id));
      const after = { now: before.now.filter((x) => !gone.has(x)), next: before.next.filter((x) => !gone.has(x)) };
      if (pinned) saveFocus.mutate(after);
      const fail = (verb) => (r) => r.error && toast.error(`Couldn't ${verb} ${r.done.length ? 'some items' : done.length === 1 ? `#${done[0]}` : `${done.length} items`}`, { description: r.error.message });
      const label = done.length === 1 ? `Deleted #${done[0]}` : `Deleted ${done.length} items`;
      record(
        label,
        {
          undo: () => (restoreItems(qc, done).then(fail('restore')), pinned && saveFocus.mutate(before)),
          redo: () => (deleteItems(qc, done).then(fail('delete')), pinned && saveFocus.mutate(after)),
        },
        {
          // Not one to open while it's deleted (main.jsx); once undone, the toast's new title opens it again.
          title: <span data-open-item="">{label}</span>,
          description: error ? `Some couldn't be deleted: ${error.message}` : one ? one.title : done.map((id) => `#${id}`).join(', '),
        },
      );
    },
    [qc, drawerId, closeItem, focus, saveFocus],
  );

  const togglePin = useCallback(
    (id, lane) => {
      if (focusLane.get(id) === lane) unpin(id, { notice: true });
      else pin(id, lane, null, { notice: !(focusInherited.has(id) && !focusLane.has(id)) });
    },
    [focusLane, focusInherited, pin, unpin],
  );

  // Pins Azure DevOps didn't return once the lookup answered (deleted, moved, or no longer readable). Views leave them
  // out instead of waiting for them forever, and a notice offers to unpin each one.
  const missingPins = useMemo(
    () => (extraIds.length && sprintQ.data && extraQ.isSuccess ? extraIds.filter((id) => !extraItems.some((i) => i.id === id)) : []),
    [extraIds, sprintQ.data, extraQ.isSuccess, extraItems],
  );
  const shownFocus = useMemo(
    () => (missingPins.length ? { ...focus, now: focus.now.filter((e) => !missingPins.includes(e.id)), next: focus.next.filter((e) => !missingPins.includes(e.id)) } : focus),
    [focus, missingPins],
  );
  // Settings > Automations: finished work comes off Now and Next, wherever it was finished. What you pin while it's
  // already finished stays (remembered in this browser), and so does anything put back with Undo.
  const finishedOff = automations(config).finishedOff;
  const seenOpen = useRef(new Set());
  // Taken off already: skipped while the Desk catches up, so it happens once.
  const takenOff = useRef(new Set());
  useEffect(() => {
    const itemOf = (id) => byId.get(id) || extraItems?.find((i) => i.id === id);
    const keep = new Set(load('pinnedDone', []));
    const done = [];
    for (const id of pinnedIds) {
      const it = itemOf(id);
      if (!it?.state) continue;
      if (!isDone(types, it)) (seenOpen.current.add(id), keep.delete(id));
      else if (keep.has(id) || takenOff.current.has(id)) continue;
      // Pinned here while already finished: it stays.
      else if (pinnedHere.current.has(id) && !seenOpen.current.has(id)) keep.add(id);
      else if (finishedOff) done.push(id);
    }
    // Finished items taken off are remembered too, so Undo can put them back for good.
    save('pinnedDone', [...new Set([...keep, ...done])].slice(-100));
    if (!done.length) return;
    done.forEach((id) => takenOff.current.add(id));
    const off = (x) => !done.includes(x);
    const what = done.length === 1 ? `#${done[0]}` : `${done.length} finished items`;
    saveLanes({ now: focus.now.map((e) => e.id).filter(off), next: focus.next.map((e) => e.id).filter(off) }, `Unpinned ${what}`, {
      title: `Unpinned ${what}`,
      description: done.length === 1 ? `It's ${itemOf(done[0]).state}` : done.map((x) => `#${x}`).join(', '),
    });
  }, [finishedOff, pinnedIds, byId, extraItems, types]);
  const toldMissing = useRef(new Set());
  useEffect(() => {
    for (const id of missingPins) {
      if (toldMissing.current.has(id)) continue;
      toldMissing.current.add(id);
      toast.warning(`Pinned #${id} can't be found`, {
        description: "It was deleted or moved, or you can no longer read it, so Focus and the tray leave it out.",
        action: { label: 'Unpin', onClick: () => unpin(id) },
        duration: Infinity,
      });
    }
  }, [missingPins, unpin]);
  const lookupItem = useCallback(
    (id) => {
      const item = byId.get(id) || extraItems?.find((i) => i.id === id);
      const parent = item ? byId.get(item.parentId) || item.path?.at(-1) || null : null;
      return { item, parent, parentTitle: parent?.title || '' };
    },
    [byId, extraItems],
  );
  const lookupWeekItem = useCallback((id) => lookupItem(id).item, [lookupItem]);
  itemFor.current = lookupWeekItem;
  // Now and Next items, offered as "Switch to" when the timer checks in.
  const timerTargets = useMemo(
    () =>
      [...focus.now, ...focus.next]
        .map((e) => lookupItem(e.id).item)
        .filter(Boolean)
        .map((i) => ({ key: itemKey(i.id), title: i.title, meta: { kind: 'item', id: i.id, title: i.title, type: i.type } })),
    [focus, lookupItem],
  );
  // With time tracking off (Settings > Time tracking), nothing shows hours.
  const loggedTotals = useWeekTotals();
  const weekTotals = can.time ? loggedTotals : NO_TOTALS;
  const weekTotal = [...weekTotals.values()].reduce((a, b) => a + b, 0);
  const timesheetWeek = useWeek(weekOf()).data;
  const titleFor = useCallback(
    (key) => {
      if (key.startsWith('label:')) return timesheetWeek?.rows.find((r) => r.key === key)?.meta?.label || key.slice(6);
      const id = Number(key.slice(3));
      const t = lookupItem(id).item?.title || timesheetWeek?.rows.find((r) => r.key === key)?.meta?.title;
      return t ? `#${id} ${t}` : `#${id}`;
    },
    [lookupItem, timesheetWeek],
  );
  // ?view=week (and ?view=week-full) open the timesheet directly, e.g. from a bookmark.
  const urlView = new URLSearchParams(location.search).get('view');
  // Work items offered when typing "#" in a release note, most relevant first.
  const noteCandidates = useMemo(() => {
    const m = new Map();
    const add = (id, title, type, score, reason) => {
      if (!id || !title) return;
      const cur = m.get(id);
      if (!cur || cur.score < score) m.set(id, { id, title, type, score, reason });
    };
    focus.now.forEach((e) => {
      const i = lookupItem(e.id).item;
      add(e.id, i?.title, i?.type, 100, 'Now');
    });
    focus.next.forEach((e) => {
      const i = lookupItem(e.id).item;
      add(e.id, i?.title, i?.type, 90, 'Next');
    });
    for (const r of (can.time && timesheetWeek?.rows) || []) {
      if (!r.key.startsWith('wi:') || !r.total) continue;
      const id = Number(r.key.slice(3));
      add(id, r.meta?.title || lookupItem(id).item?.title, r.meta?.type, 80, `${fmtHours(r.total)}h this week`);
    }
    for (const i of items) {
      if (i.inSprint) add(i.id, i.title, i.type, isMine(me, i.assignedTo) ? 60 : 40, isMine(me, i.assignedTo) ? 'Your sprint' : 'Sprint');
      else add(i.id, i.title, i.type, 30, i.type);
    }
    return [...m.values()].sort((a, b) => b.score - a.score || b.id - a.id);
  }, [focus, timesheetWeek, items, me, lookupItem, can.time]);
  const sessions = useSessions(ready).data;
  // Off while sharing your screen, say: no session marks on rows and no sessions on cards. Kept in this browser.
  const [showSessions, setShowSessionsState] = useState(() => load('showSessions', true));
  const setShowSessions = useCallback((on) => (setShowSessionsState(on), save('showSessions', on)), []);
  // Claude sessions on rows and cards: a developer feature, with its own show/hide for sharing your screen.
  const sessionsIdx = useMemo(() => (showSessions && can.dev ? sessionsByItem(sessions) : null), [sessions, showSessions, can.dev]);
  const [releaseOpen, setReleaseOpen] = useState(() => new URLSearchParams(location.search).has('release-note'));
  const [view, setView] = useState(() => parseView(urlView) || startingView());
  // The sprint picker is for the Tree and Board: the Focus page always shows the current sprint (or the pick, for a team
  // with no current sprint).
  const currentSprint = iterations.find((i) => i.timeFrame === 'current' && i.startDate);
  // A sprint that ends with the page open: the picker moves on to the next one if it was showing the one that ended.
  const lastCurrent = useRef(null);
  useEffect(() => {
    if (!currentSprint) return;
    const was = lastCurrent.current;
    lastCurrent.current = { team, id: currentSprint.id };
    if (!was || was.team !== team || was.id === currentSprint.id || iterationId !== was.id) return;
    setIterationId(currentSprint.id);
    toast(`${currentSprint.name} started`);
  }, [team, currentSprint?.id]);
  const focusElsewhere = view === 'focus' && !!currentSprint && currentSprint.id !== iterationId;
  const currentQ = useSprint(team, focusElsewhere ? currentSprint.id : null);
  // Open work the last few finished sprints left behind, offered for the sprint under way until it's moved or hidden.
  // On unless turned off for the team in Settings > My team. Only the work of whoever is picked at the top (or everyone's),
  // counted again per sprint, so Move all and Review never touch anyone else's.
  const carryOn = !!config && !config.carryOverOff?.includes(team);
  const carryQ = useCarryover(team, ready && carryOn);
  const carry = useMemo(() => {
    const d = carryOn && carryQ.data?.target ? carryQ.data : null;
    const items = d ? d.items.filter((i) => inScope(scope, i)) : [];
    if (!items.length) return null;
    const n = (s) => items.filter((i) => i.iterationPath?.toLowerCase() === s.path.toLowerCase()).length;
    return { ...d, items, sprints: d.sprints.map((s) => ({ ...s, n: n(s) })).filter((s) => s.n), scope };
  }, [carryOn, carryQ.data, scope]);
  // Where carried work goes, for every team: the sprint under way, or the next one between sprints.
  // Open work there with everything under it done: it's for closing, not carrying.
  const carryReady = useMemo(() => readyToClose(carry?.items, types, config), [carry, types, config]);
  const carryTarget = useMemo(() => {
    const dated = teamIterations.filter((i) => i.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate));
    const t = dated.find((i) => i.timeFrame === 'current') || dated.find((i) => i.timeFrame === 'future');
    return t ? { key: t.id, to: t.path, label: t.name } : null;
  }, [teamIterations]);
  // Hidden per team, until the next sprint starts.
  const [carryHidden, setCarryHidden] = useState(() => load('carryHidden', {}));
  const hideCarry = () => {
    const next = { ...carryHidden, [team]: carry.target.id };
    setCarryHidden(next);
    save('carryHidden', next);
  };
  niceKey.current = view === 'board' ? 'board' : iterationId === 'backlog' || iterationId === 'everything' ? 'backlog' : 'tree';
  viewSig.current = `${team}|${view}|${iterationId}`;
  // Switching views brings back that view's Hide nice-to-haves; with Priority off it never applies.
  useEffect(() => {
    const on = !!config?.usePriority && !!load('hideNiceToHave', {})[niceKey.current];
    setFilters((f) => (f.hideNice === on ? f : { ...f, hideNice: on }));
  }, [niceKey.current, config?.usePriority]);
  // Hides the counts row and Now/Next above the tree and board, for more room.
  const [headerCollapsed, setHeaderCollapsed] = useState(() => load('headerCollapsed', false));
  const deskCount = (shownFocus?.now?.length || 0) + (shownFocus?.next?.length || 0);
  // The sprint pane on the right can fold to a thin rail (stored under its old name, from when it held pushes).
  const [paneCollapsed, setPaneCollapsed] = useState(() => load('pushesCollapsed', false));
  // How much wider than usual the side pane is, per view (dragged at the gap between it and the sprint).
  const mainRef = useRef(null);
  const [paneExtra, setPaneExtra] = useState(() => load('paneExtra', {}));
  const changePaneExtra = (v) => setPaneExtra((p) => (save('paneExtra', { ...p, [view]: v }), { ...p, [view]: v }));
  const togglePane = () => setPaneCollapsed((c) => (save('pushesCollapsed', !c), !c));
  // The sprint it shows (previous, current or next) is picked there and remembered.
  const [panePick, setPanePick] = useState(() => load('sprintPanePick', 'current'));
  const rels = useMemo(() => sprintRels(iterations), [iterations]);
  const panePicks = useMemo(() => Object.fromEntries(PANE_PICKS.map((p) => [p.id, iterations.find((i) => rels.get(i.id) === p.id) || null])), [iterations, rels]);
  const paneIteration = panePicks[panePick] || panePicks.current || panePicks.next;
  const paneShown = !paneCollapsed && !!config;
  paneTarget.current = paneShown ? paneIteration?.id : null;
  const [paneCaught, setPaneCaught] = useState(false);
  // A row dragged out of the sprint pane can be dropped on the tree when it shows somewhere else (the backlog, or
  // another sprint): it moves there.
  const [treeDropOver, setTreeDropOver] = useState(false);
  const dragPaneRow = useCallback(
    (e, item) => {
      dragItem(e, item.id, 'pane', [item.id]);
      setTimeout(() => {
        setDragFrom(paneIteration?.id || null);
        setTreeDragIn(false);
        setTreeDrag(1);
      }, 0);
    },
    [paneIteration],
  );
  const [weekFull, setWeekFull] = useState(() => (urlView ? urlView === 'week-full' : load('weekFull', false)));
  // An item opened or a view changed from the palette's right-click menu takes the palette away, so it isn't left on top.
  useEffect(() => {
    setPaletteOpen(false);
  }, [drawerId, view]);
  const switchView = useCallback((v) => {
    setView(v);
    save('view', v);
  }, []);
  // No Week page without time tracking: a bookmark or a saved view that names it opens Focus.
  const timeOff = !!config && !can.time;
  useEffect(() => {
    if (timeOff && view === 'week') switchView('focus');
  }, [timeOff, view]);

  // "View in tree": the Tree, on the item's sprint, with only the filters that hide it turned off, its parents open,
  // and its row selected and flashed.
  const [reveal, setReveal] = useState(null);
  const [flashId, setFlashId] = useState(null);
  const treeIds = useRef(new Set());
  treeIds.current = new Set(rows.map((r) => r.item.id));
  const showInTree = useCallback(
    async (id) => {
      let target = iterationId;
      let toTeam = team;
      // Not in what's loaded: the server says which team and sprint show it, another team's when it's in their area.
      if (!byId.has(id)) {
        try {
          ({ team: toTeam, iteration: target } = await api(`/api/workitem/${id}/place?team=${encodeURIComponent(team)}`));
        } catch (e) {
          return void toast.error(`Couldn't find #${id}`, { description: e.message });
        }
        if (!teams.some((t) => t.name === toTeam)) toTeam = team;
      }
      closeItem();
      switchView('sprint');
      if (toTeam !== team) {
        setTeam(toTeam);
        saveConfig.mutate({ team: toTeam });
      }
      setIterationId(target);
      setReveal({ id, iterationId: target, team: toTeam, switched: toTeam !== team });
    },
    [byId, iterationId, team, teams, closeItem, switchView],
  );
  useEffect(() => {
    if (!reveal || view !== 'sprint' || team !== reveal.team || iterationId !== reveal.iterationId || !sprintQ.data || (sprintQ.isFetching && !byId.has(reveal.id))) return;
    const { id } = reveal;
    setReveal(null);
    const item = byId.get(id);
    if (!item) return void toast(`#${id} isn't in ${iteration?.name || 'this sprint'}`);
    const columns = workflowColumns(config, types);
    const now = { text: filters.text, group: filters.group, column: filters.column, states: filters.states, tags: filters.tags, needsDrive: filters.needsDrive, readyClose: !!filters.readyClose, hideNice: !!filters.hideNice, hideDone: filters.hideDone, hideParked: !!filters.hideParked, scope: scopeKey, top: treeTop };
    const open = { text: '', group: null, column: null, states: null, tags: null, needsDrive: false, readyClose: false, hideNice: false, hideDone: false, hideParked: false, scope: 'all', top: 'epic' };
    const ancestors = [];
    for (let p = byId.get(item.parentId); p; p = byId.get(p.parentId)) ancestors.push(p.id);
    const shows = (c, shown = revealed) =>
      visibleRows(items, { types, scope: scopeFrom(c.scope, people, me), filters: c, collapsed: NO_FOLDS, revealed: shown, top: c.top, columns, ready: closeReady }).some((r) => r.item.id === id);
    if (!shows(open)) return void toast(`#${id} can't show in the tree here`);
    // Put back every filter that still lets it show, so only the ones hiding it stay off. Whose work stays as it is
    // when showing the item dimmed under its parent is enough.
    let keep = open;
    let showUnder = null;
    for (const k of Object.keys(now)) {
      const next = { ...keep, [k]: now[k] };
      if (shows(next)) keep = next;
      else if (k === 'scope' && shows(next, new Set([...revealed, ...ancestors]))) (keep = next), (showUnder = ancestors);
    }
    const off = Object.keys(FILTER_NAMES).filter((k) => keep[k] !== now[k]);
    for (const k of off) setFilter(k, keep[k]);
    const notes = reveal.switched ? [`Switched to ${team}`] : [];
    if (off.length) notes.push(`Turned off ${off.map((k) => FILTER_NAMES[k]).join(', ')}`);
    if (keep.scope !== scopeKey) (changeScope(keep.scope), notes.push("Showing everyone's work"));
    if (keep.top !== treeTop) (setTreeTop(keep.top), notes.push(`The tree starts at ${TREE_TOPS.find((t) => t.id === keep.top)?.label}`));
    if (showUnder) setRevealed((r) => new Set([...r, ...showUnder]));
    // Open its parents.
    const shut = (set) => new Set([...set].filter((x) => !ancestors.includes(x)));
    setSavedCollapsed((c) => {
      const next = shut(c);
      save('collapsed', [...next]);
      return next;
    });
    setFilterCollapsed(shut);
    setSelectedId(id);
    setFlashId(id);
    // The flash and the selection both go once it has faded, unless you've moved on from the row already.
    setTimeout(() => (setFlashId((f) => (f === id ? null : f)), setSelectedId((s) => (s === id ? null : s))), 2600);
    if (notes.length) toast(`Showing #${id}`, { description: notes.join('. ') });
  }, [reveal, view, team, iterationId, sprintQ.data, sprintQ.isFetching, byId]);
  const toggleWeekFull = useCallback(() => {
    setWeekFull((f) => {
      save('weekFull', !f);
      return !f;
    });
  }, []);

  const stepTimer = useRef(null);
  const historyMode = useRef('replace');

  // State -> URL. The first write replaces the entry the page loaded with; later changes add entries.
  useEffect(() => {
    if (!config || !team || !iterationId || !iterations.length) return;
    const q = new URLSearchParams(location.search);
    q.set('view', view === 'week' && weekFull ? 'week-full' : VIEW_PARAM[view]);
    filters.column?.length ? q.set('column', filters.column.join(',')) : q.delete('column');
    const it = iterations.find((i) => i.id === iterationId);
    it && it.timeFrame !== 'current' ? q.set('sprint', it.name) : q.delete('sprint');
    team !== config.team ? q.set('team', team) : q.delete('team');
    const url = `${location.pathname}?${q}${drawerId ? `#item=${drawerId}` : ''}`;
    const mode = historyMode.current;
    historyMode.current = 'push';
    if (url === location.pathname + location.search + location.hash) return;
    mode === 'push' ? history.pushState(null, '', url) : history.replaceState(null, '', url);
  }, [view, weekFull, filters.column, iterationId, iterations, team, drawerId, config]);

  // URL -> state, for Back/Forward and links pasted or edited in the address bar.
  useEffect(() => {
    const onPop = () => {
      const u = readUrl();
      historyMode.current = 'replace';
      if (u.view) setView(u.view);
      setWeekFull(new URLSearchParams(location.search).get('view') === 'week-full');
      setFilters((f) => ({ ...f, column: u.column }));
      if (u.item) {
        setSelectedId(u.item);
        setDrawerId(u.item);
      } else setDrawerId(null);
      const t = u.team || config?.team;
      if (t && t !== team) {
        urlPlace.current.sprint = u.sprint;
        setTeam(t);
        setIterationId('');
      } else {
        const it = u.sprint ? iterations.find((i) => i.name === u.sprint || i.id === u.sprint) : iterations.find((i) => i.timeFrame === 'current');
        if (it) setIterationId(it.id);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [config, team, iterations]);
  const step = useCallback(
    (delta) => {
      if (!rows.length) return;
      const idx = rows.findIndex((r) => r.item.id === selectedId);
      const next = rows[Math.min(Math.max(idx === -1 ? 0 : idx + delta, 0), rows.length - 1)].item.id;
      setSelectedId(next);
      if (drawerId) {
        clearTimeout(stepTimer.current);
        stepTimer.current = setTimeout(() => {
          // Stepping through items replaces the history entry rather than adding one per item.
          historyMode.current = 'replace';
          openItem(next);
        }, 140);
      }
    },
    [rows, selectedId, drawerId, openItem],
  );

  // Multi-select: checkbox or Ctrl/Cmd-click toggles a row, Shift-click or Shift+arrows check a range from the anchor.
  const rangeIds = useCallback(
    (a, b) => {
      const ids = rows.map((r) => r.item.id);
      let i = ids.indexOf(a);
      const j = ids.indexOf(b);
      if (i === -1) i = j;
      return ids.slice(Math.min(i, j), Math.max(i, j) + 1);
    },
    [rows],
  );
  const check = useCallback(
    (id, { range = false, withCursor = false } = {}) => {
      if (range) {
        if (!checkAnchor.current) checkAnchor.current = { id: selectedId ?? id, base: checked };
        setChecked(new Set([...checkAnchor.current.base, ...rangeIds(checkAnchor.current.id, id)]));
        return;
      }
      const next = new Set(checked);
      // Ctrl-clicking a second row takes the row you were already on along, like a file list.
      if (withCursor && !checked.size && selectedId && selectedId !== id && rows.some((r) => r.item.id === selectedId)) next.add(selectedId);
      next.has(id) ? next.delete(id) : next.add(id);
      checkAnchor.current = { id, base: next };
      setChecked(next);
    },
    [checked, rows, selectedId, rangeIds],
  );
  const extendCheck = useCallback(
    (delta) => {
      const idx = rows.findIndex((r) => r.item.id === selectedId);
      if (idx === -1) return step(delta);
      const to = rows[Math.min(Math.max(idx + delta, 0), rows.length - 1)].item.id;
      if (!checkAnchor.current) checkAnchor.current = { id: selectedId, base: checked };
      setChecked(new Set([...checkAnchor.current.base, ...rangeIds(checkAnchor.current.id, to)]));
      setSelectedId(to);
    },
    [rows, selectedId, checked, rangeIds, step],
  );
  useEffect(() => {
    if (!checked.size) checkAnchor.current = null;
  }, [checked]);
  useEffect(() => setChecked(new Set()), [team, iterationId, view]);
  // Dragging a checked row takes every checked row along.
  const dragRow = useCallback(
    (e, id) => {
      const ids = checked.has(id) && checked.size > 1 ? [...checked].filter((x) => byId.has(x)) : [id];
      dragItem(e, id, 'tree', ids);
      if (ids.length > 1) dragBadge(e, `${ids.length} items`);
      // Changing the page during dragstart can cancel the drag, so the drop zones appear a moment later.
      const outside = ids.some((x) => {
        const i = byId.get(x);
        return i && !i.inSprint && i.type !== 'Epic' && i.type !== 'Feature';
      });
      setTimeout(() => {
        setDragFrom(null);
        setTreeDragIn(outside);
        setTreeDrag(ids.length);
        setTreeDragIds(ids);
      }, 0);
    },
    [checked, byId],
  );
  useEffect(() => {
    const end = () => (setTreeDragIds(null), !dropHold.current && setTreeDrag(0));
    document.addEventListener('dragend', end);
    document.addEventListener('drop', end);
    return () => {
      document.removeEventListener('dragend', end);
      document.removeEventListener('drop', end);
    };
  }, []);
  // Items dragged from anywhere but the tree and the pane (links, the Now/Next cards, Focus) don't open the sprint row up
  // front: it drops down once they come near the sprint picker, and folds away a moment after they leave it and the row.
  // { id } of the item being dragged while the row is open this way, so the sprint it's already in can be greyed out.
  const [nearDrag, setNearDrag] = useState(null);
  useEffect(() => {
    let shown = false;
    let hide = null;
    const near = (sel, pad, x, y) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return !!r && x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
    };
    const set = (v) => {
      shown = !!v;
      setNearDrag(v);
    };
    const over = (e) => {
      if (!isItemDrag(e) || isDragFrom(e, 'tree') || isDragFrom(e, 'pane')) return;
      if (near('[data-sprint-picker]', 36, e.clientX, e.clientY) || (shown && near('[data-sprint-zones]', 28, e.clientX, e.clientY))) {
        clearTimeout(hide);
        hide = null;
        if (!shown) set({ id: dragIdOf(e) });
      } else if (shown && !hide) hide = setTimeout(() => ((hide = null), !dropHold.current && set(null)), 400);
    };
    // After a drop on the row it stays up for the landing; the drop handler folds it away.
    const end = () => {
      clearTimeout(hide);
      hide = null;
      shown = false;
      if (!dropHold.current) setNearDrag(null);
    };
    // Capture, so handlers that stop a dragover's propagation can't hide it from this.
    document.addEventListener('dragover', over, true);
    document.addEventListener('dragend', end);
    document.addEventListener('drop', end);
    return () => {
      clearTimeout(hide);
      document.removeEventListener('dragover', over, true);
      document.removeEventListener('dragend', end);
      document.removeEventListener('drop', end);
    };
  }, []);
  const bulk = useBulk({ team, items, byId, checked, setChecked, rows: allRows, iterations, iterationId, types, config, pinMany, flyTo, onTouch: touchNew, readOnly: can.readOnly });
  // Carry-over: everything left open moves to the sprint under way in one go (Undo puts it back), or Review shows the
  // latest sprint that left work open in the Tree, done work hidden and the open work checked for the bulk bar.
  const carryable = carry ? carry.items.filter((i) => !carryReady.has(i.id)) : [];
  // To the sprint the banner names, which the server worked out, not the page's idea of the current one.
  const moveCarry = (e) =>
    bulk.moveTo(carryable.map((i) => i.id), { key: carry.target.id, to: carry.target.path, label: carry.target.name }, { from: e.currentTarget.getBoundingClientRect(), pool: carryable });
  const [carryReview, setCarryReview] = useState(null);
  const reviewCarry = () => {
    const s = carry?.sprints[0];
    if (!s) return;
    closeItem();
    switchView('sprint');
    setIterationId(s.id);
    setCarryReview({ iterationId: s.id, ids: carryable.filter((i) => i.iterationPath?.toLowerCase() === s.path.toLowerCase()).map((i) => i.id) });
  };
  // Declared after the effect that clears the checks on a sprint change, so these checks win when the sprint was cached.
  useEffect(() => {
    if (!carryReview || view !== 'sprint' || iterationId !== carryReview.iterationId || !sprintQ.data || sprintQ.isFetching) return;
    setCarryReview(null);
    const ids = carryReview.ids.filter((id) => byId.get(id)?.inSprint && !isDone(types, byId.get(id)) && !closeReady.has(id));
    if (!ids.length) return void toast(`Nothing left open in ${iteration?.name || 'that sprint'}`);
    // As with View in tree: filters that would hide any of the open work turn off, the rest stay.
    const columns = workflowColumns(config, types);
    const now = { text: filters.text, group: filters.group, column: filters.column, states: filters.states, tags: filters.tags, needsDrive: filters.needsDrive, readyClose: !!filters.readyClose, hideNice: !!filters.hideNice, hideParked: !!filters.hideParked, scope: scopeKey, top: treeTop };
    const open = { text: '', group: null, column: null, states: null, tags: null, needsDrive: false, readyClose: false, hideNice: false, hideParked: false, scope: 'all', top: 'epic' };
    const shows = (c) => {
      const seen = new Set(
        visibleRows(items, { types, scope: scopeFrom(c.scope, people, me), filters: { ...c, hideDone: true }, collapsed: NO_FOLDS, revealed, top: c.top, columns, ready: closeReady }).map((r) => r.item.id),
      );
      return ids.every((id) => seen.has(id));
    };
    let keep = open;
    if (shows(open))
      for (const k of Object.keys(now)) {
        const next = { ...keep, [k]: now[k] };
        if (shows(next)) keep = next;
      }
    const off = Object.keys(FILTER_NAMES).filter((k) => k !== 'hideDone' && keep[k] !== now[k]);
    for (const k of off) setFilter(k, keep[k]);
    if (!filters.hideDone) setFilter('hideDone', true);
    const notes = off.length ? [`Turned off ${off.map((k) => FILTER_NAMES[k]).join(', ')}`] : [];
    if (keep.scope !== scopeKey) (changeScope(keep.scope), notes.push("Showing everyone's work"));
    if (keep.top !== treeTop) (setTreeTop(keep.top), notes.push(`The tree starts at ${TREE_TOPS.find((t) => t.id === keep.top)?.label}`));
    setChecked(new Set(ids));
    if (notes.length) toast(`Reviewing ${iteration?.name || 'the sprint'}`, { description: notes.join('. ') });
  }, [carryReview, view, iterationId, sprintQ.data, sprintQ.isFetching, byId]);
  // The flight panel shows the usual previous/current/next sprints and backlog, plus the destination if it's further out.
  // Rows dragged out of the pane are looked up in the pane's own sprint, where "in view" means in that sprint.
  const paneDragPool = () => (dragFrom ? { pool: qc.getQueryData(['sprint', team, dragFrom])?.items } : undefined);
  const treeDropTarget =
    // Everything already holds every open item, so there's nowhere to move them by dropping on it.
    !can.readOnly && treeDrag && dragFrom && dragFrom !== iterationId && view !== 'board' && iteration && iterationId !== 'everything'
      ? iterationId === 'backlog'
        ? { key: 'backlog', to: 'backlog', label: 'Team backlog' }
        : { key: iteration.id, to: iteration.path, label: iteration.name }
      : null;
  // A row dragged out of the sprint pane can go anywhere but its own sprint, including the one the tree shows.
  // A link can be to an item anywhere: find where it is (loaded already, or fetched) and grey out that sprint instead of
  // the one the tree shows.
  const nearId = !treeDrag && nearDrag?.id;
  const nearKnown = useMemo(() => {
    if (!nearId) return null;
    if (byId.has(nearId)) return byId.get(nearId);
    const cached = qc.getQueryCache().findAll({ queryKey: ['sprint'] }).sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
    for (const q of cached) {
      const hit = q.state.data?.items?.find((i) => i.id === nearId);
      if (hit) return hit;
    }
    return lookupItem(nearId).item || null;
  }, [nearId, byId, qc, lookupItem]);
  const nearFetched = useItems(nearId && !nearKnown ? [nearId] : []).data?.find((i) => i.id === nearId);
  const nearPath = (nearKnown || nearFetched)?.iterationPath;
  const dragTargets = useMemo(() => {
    if (dragFrom) return sprintTargets(iterations, dragFrom, 1);
    if (treeDrag && treeDragIn) return bulk.dropTargets.map((t) => (t.key === iterationId ? { ...t, disabled: false } : t));
    if (treeDrag || !nearDrag) return bulk.dropTargets;
    const targets = sprintTargets(iterations, null, 1);
    if (!nearPath) return targets;
    const sprintPaths = new Set(iterations.filter((i) => i.startDate).map((i) => i.path));
    const here = (t) => (t.to === 'backlog' ? !sprintPaths.has(nearPath) : t.to === nearPath);
    return targets.map((t) => (here(t) ? { ...t, disabled: true, disabledHint: 'Already here' } : t));
  }, [dragFrom, treeDrag, treeDragIn, iterationId, nearDrag, nearPath, iterations, bulk.dropTargets]);
  const flightTargets = flight ? bulk.targets.filter((t) => t.key === flight.targetKey || bulk.dropTargets.some((d) => d.key === t.key)) : [];

  const expandAll = () => setCollapsed(new Set());
  // Parents with children loaded, plus backlog parents whose only child row is the "2 in Sprint 2" placeholder.
  const collapseAll = () => setCollapsed(new Set([...items.map((i) => i.parentId).filter(Boolean), ...items.filter((i) => i.away).map((i) => i.id)]));
  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ['sprint'] });
    qc.invalidateQueries({ queryKey: ['pushes'] });
    if (drawerId) qc.invalidateQueries({ queryKey: ['workitem', drawerId] });
  };

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (paletteOpen || settingsOpen || deleteAsking() || closeKidsAsk.get() || tagsAsking()) return;
      // An open menu or popover closes first; the next Escape closes the card (or clears the checked rows).
      if (e.key === 'Escape' && escapeUsed(e)) return;
      if (e.key === 'Escape' && weekFull && !drawerId && !isTyping(e)) {
        toggleWeekFull();
        return;
      }
      if (e.key === 'Escape' && drawerId && !isTyping(e)) {
        full ? setFull(false) : closeItem();
        return;
      }
      if (e.key === 'Escape' && checked.size && !isTyping(e)) {
        setChecked(new Set());
        return;
      }
      // With something checked, Ctrl+A checks every row instead of selecting the page's text.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && checked.size && view !== 'board' && !drawerId && !isTyping(e)) {
        e.preventDefault();
        bulk.selectAll();
        return;
      }
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const sel = byId.get(selectedId);
      switch (e.key) {
        case '/':
          e.preventDefault();
          searchRef.current?.focus();
          break;
        case 'ArrowDown':
        case 'j':
          e.preventDefault();
          e.shiftKey && view !== 'board' ? extendCheck(1) : step(1);
          break;
        case 'ArrowUp':
        case 'k':
          e.preventDefault();
          e.shiftKey && view !== 'board' ? extendCheck(-1) : step(-1);
          break;
        case 'x':
          if (sel && view !== 'board') check(sel.id);
          break;
        case 'ArrowLeft':
          if (!sel) break;
          e.preventDefault();
          if (rows.find((r) => r.item.id === sel.id)?.hasKids && !collapsed.has(sel.id)) toggle(sel.id, true);
          else if (sel.parentId && byId.has(sel.parentId)) setSelectedId(sel.parentId);
          break;
        case 'ArrowRight':
          if (!sel) break;
          e.preventDefault();
          toggle(sel.id, false);
          break;
        case 'Enter':
          if (sel && !e.target.closest('a,button')) {
            e.preventDefault();
            openItem(sel.id);
          }
          break;
        case 'b':
          if (sel && can.dev) copyBranch(sel);
          break;
        case 'o':
          if (sel) window.open(sel.url, '_blank', 'noopener');
          break;
        case 'f':
          if (drawerId) setFull((f) => !f);
          break;
        case 'T':
          // Shift+T (t is the timer): the open card's item in the tree, or the selected one from the Board.
          if (drawerId) showInTree(drawerId);
          else if (sel && view !== 'sprint') showInTree(sel.id);
          break;
        case 'n':
          if (sel) togglePin(sel.id, 'now');
          break;
        case 'N':
          // With rows checked, Shift+N adds all of them to Next, as the bulk menu's Add to Next does.
          if (checked.size > 1 && view !== 'board') bulk.pinNext();
          else if (sel) togglePin(sel.id, 'next');
          break;
        case 'w':
          if (can.time) switchView(view === 'week' ? 'sprint' : 'week');
          break;
        case 'a':
          switchView(view === 'activity' ? 'focus' : 'activity');
          break;
        case 'c':
          if (!can.readOnly) askNewItem();
          break;
        case 'Delete':
          // Asks first (DeleteDialog). The checked rows if there are any, else the selected one.
          if (can.readOnly) break;
          if (checked.size && view !== 'board') askDelete(bulk.items);
          else if (sel) askDelete([sel]);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteOpen, settingsOpen, full, drawerId, selectedId, byId, rows, collapsed, step, toggle, openItem, closeItem, copyBranch, togglePin, view, weekFull, switchView, toggleWeekFull, checked, check, extendCheck, bulk, can.readOnly, can.dev, can.time, showInTree]);

  // From a column count (Focus tiles, header legends): the Tree filters to that column's items; the Board opens
  // unfiltered, since its columns already sort the items by status and the others are useful context.
  const viewColumn = useCallback(
    (index, v, mine) => {
      setFilters((f) => ({ ...f, column: v === 'board' ? null : [index], states: null, tags: null, group: null, text: '', hideDone: false }));
      if (mine) changeScope('me');
      switchView(v);
    },
    [config, types, changeScope, switchView],
  );
  const [feedOpen, setFeedOpen] = useState(false);
  // A notification for one item opens that item; for several, the list under the bell.
  const feed = useFeedWatcher({ config, team, onNotificationClick: (id) => (id ? openItem(id) : setFeedOpen(true)) });
  useReminderWatcher();
  // Rows tagged NEW: work added to the sprint, until its bell entry is dismissed or 2 workdays pass. The clock
  // re-checks every 10 minutes so tags drop off in an open tab.
  const newClock = useNow(true, 10 * 60 * 1000);
  const feedNew = useMemo(
    () =>
      new Map(
        (feed?.events || [])
          .filter((e) => !e.dismissed && (e.kind || 'added') === 'added' && newClock < workdaysAfter(e.at, NEW_WORKDAYS).getTime())
          .map((e) => [e.itemId, e]),
      ),
    [feed, newClock],
  );
  // Acting on a NEW item (opening its card, pinning it, moving it to a sprint) dismisses its "added" bell entries,
  // which is what the tag shows.
  const { dismiss: dismissFeed } = useFeedActions();
  useEffect(() => {
    seenNew.current = (ids) => {
      const tagged = new Set(ids.filter((id) => feedNew.has(id)));
      if (!tagged.size) return;
      const events = (feed?.events || []).filter((e) => !e.dismissed && (e.kind || 'added') === 'added' && tagged.has(e.itemId));
      if (events.length) dismissFeed.mutate({ ids: events.flatMap((e) => e.ids || [e.id]) });
    };
  });
  useEffect(() => {
    if (drawerId) seenNew.current([drawerId]);
  }, [drawerId, feedNew]);

  // Dated sprints by path, so a row that's only here as a parent can say which sprint it's scheduled in.
  const sprintByPath = useMemo(() => new Map(iterations.filter((i) => i.startDate).map((i) => [i.path, i])), [iterations]);
  const childTypes = useChildTypes(team).data;
  // Dropping tree rows onto another row moves them under it, when the team's backlog takes that type there.
  const setParent = useSetParent();
  // Where the dragged rows go when dropped on `row`: under the row itself, when it takes them. Only the row itself, so a
  // story dropped on a story goes nowhere rather than under a Feature that may not even be shown. Null when nothing would move.
  const adoptTarget = useCallback(
    (row) => {
      if (can.readOnly || !treeDragIds?.length || !childTypes) return null;
      const dragged = treeDragIds.map((x) => byId.get(x));
      if (dragged.some((it) => !it)) return null;
      const allowed = childTypes[row.type] || [];
      if (!dragged.every((it) => allowed.includes(it.type))) return null;
      // Not under itself or anything below it.
      for (let p = row; p; p = byId.get(p.parentId)) if (treeDragIds.includes(p.id)) return null;
      return dragged.some((it) => it.parentId !== row.id) ? row : null;
    },
    [treeDragIds, childTypes, byId, can.readOnly],
  );
  const adopt = useCallback(
    (parent) => {
      const list = (treeDragIds || []).map((x) => byId.get(x)).filter((it) => it && it.parentId !== parent.id);
      if (!list.length) return;
      const go = (to) => Promise.all(list.map((it) => setParent.mutateAsync({ id: it.id, to: to(it), team })));
      // Open the new parent, so what moved in shows.
      const open = (c) => new Set([...c].filter((x) => x !== parent.id));
      setSavedCollapsed((c) => {
        const next = open(c);
        save('collapsed', [...next]);
        return next;
      });
      setFilterCollapsed(open);
      const what = list.length === 1 ? `#${list[0].id}` : `${list.length} items`;
      go(() => parent.id).then(
        () =>
          record(
            `Moved ${what} under #${parent.id}`,
            { undo: () => go((it) => it.parentId ?? null), redo: () => go(() => parent.id) },
            { title: `Moved ${what} under #${parent.id}`, description: parent.title },
          ),
        (e) => toast.error(`Couldn't move ${what} under #${parent.id}`, { description: e.message }),
      );
    },
    [treeDragIds, byId, setParent, team],
  );
  // Dropping tree rows just above or below another row of theirs moves them there in Azure DevOps' Order: rows under
  // the same row in the tree, at the same backlog level (stories and bugs together, tasks together), in this sprint.
  const reorder = useReorder();
  const sameLevel = useCallback((a, b) => a === b || Object.values(childTypes || {}).some((list) => list.includes(a) && list.includes(b)), [childTypes]);
  const byOrder = (a, b) => (a.order ?? 1e15) - (b.order ?? 1e15) || a.id - b.id;
  // The list a drop reorders. Under a parent that's in this sprint (a story's tasks; a Feature's stories in the
  // Backlog), its children, as the taskboard orders them. Otherwise the sprint's whole list at that level, as Azure
  // DevOps' sprint backlog shows it: stories from every Feature in one Order, so a story lands right beside the row it
  // was dropped by rather than at the top of the whole sprint.
  const reorderList = useCallback(
    (item) => {
      const parentOf = (i) => byId.get(treeParentId(i, byId, treeTop));
      const parent = parentOf(item);
      const nested = !!parent?.inSprint;
      const list = items
        .filter((i) => i.inSprint && sameLevel(i.type, item.type) && (nested ? parentOf(i) === parent : !parentOf(i)?.inSprint))
        .sort(byOrder);
      return { list, parentId: nested ? parent.id : 0 };
    },
    [items, byId, treeTop, sameLevel],
  );
  const reorderTarget = useCallback(
    (row) => {
      if (can.readOnly || !treeDragIds?.length || !childTypes || row.desk || !row.item.inSprint) return false;
      if (treeDragIds.includes(row.item.id)) return false;
      const parent = treeParentId(row.item, byId, treeTop);
      return treeDragIds.every((x) => {
        const it = byId.get(x);
        return it?.inSprint && treeParentId(it, byId, treeTop) === parent && sameLevel(it.type, row.item.type);
      });
    },
    [treeDragIds, childTypes, byId, treeTop, sameLevel, can.readOnly],
  );
  const reorderDrop = useCallback(
    (target, where) => {
      const { list: all, parentId } = reorderList(target);
      const movedIds = new Set(treeDragIds || []);
      const moved = all.filter((i) => movedIds.has(i.id));
      const rest = all.filter((i) => !movedIds.has(i.id));
      if (!moved.length) return;
      const at = rest.findIndex((i) => i.id === target.id) + (where === 'after' ? 1 : 0);
      const prev = rest[at - 1] || null;
      const next = rest[at] || null;
      // Already there: the moved rows sit together between the same two rows.
      const first = all.indexOf(moved[0]);
      if (all.slice(first, first + moved.length).every((i) => movedIds.has(i.id)) && (all[first - 1] || null) === prev && (all[first + moved.length] || null) === next) return;
      // Where they'll land, for the tree to show at once.
      const lo = prev?.order;
      const hi = next?.order;
      const n = moved.length;
      const guess =
        lo != null && hi != null ? moved.map((m, k) => ({ id: m.id, order: lo + ((hi - lo) * (k + 1)) / (n + 1) }))
        : lo != null ? moved.map((m, k) => ({ id: m.id, order: lo + k + 1 }))
        : hi != null ? moved.map((m, k) => ({ id: m.id, order: hi - (n - k) }))
        : [];
      const sprint = iteration?.id && iteration.timeFrame !== 'backlog' && iteration.timeFrame !== 'everything';
      const place = { parentId, team, iteration: sprint ? iteration.id : 'backlog', iterationPath: sprint ? iteration.path : undefined };
      const go = () => reorder.mutateAsync({ ...place, ids: moved.map((m) => m.id), previousId: prev?.id || 0, nextId: next?.id || 0, guess });
      // Undo puts each one back after the row it followed, in their old order, so ones that weren't together go back apart.
      const back = async () => {
        for (const m of moved) {
          const i = all.indexOf(m);
          const after = all[i - 1] || null;
          const before = all.slice(i + 1).find((x) => !movedIds.has(x.id)) || null;
          await reorder.mutateAsync({ ...place, ids: [m.id], previousId: after?.id || 0, nextId: before?.id || 0, guess: m.order != null ? [{ id: m.id, order: m.order }] : [] });
        }
      };
      const what = n === 1 ? `#${moved[0].id}` : `${n} items`;
      const title = `Moved ${what} ${where === 'before' ? 'above' : 'below'} #${target.id}`;
      go().then(
        () => record(title, { undo: back, redo: go }, { title, description: target.title }),
        (e) => toast.error(`Couldn't move ${what}`, { description: e.message }),
      );
    },
    [reorderList, treeDragIds, iteration, team, reorder],
  );
  const inTree = useCallback((id) => treeIds.current.has(id), []);
  // Every row reads this context, so its actions keep their identity: they depend on state that changes on every
  // render (the focus mutation, say), and a new function each time re-rendered the whole tree.
  const stable = {
    lookupItem: useStable(lookupWeekItem),
    pin: useStable(pin),
    unpin: useStable(unpin),
    markDone: useStable(markDone),
    viewColumn: useStable(viewColumn),
    flyTo: useStable(flyTo),
    showInTree: useStable(showInTree),
  };
  const ctx = useMemo(
    () => ({ types, me, config: config || {}, team, sprintIds, focusLane, focusInherited, sessionsIdx, showSessions, setShowSessions, prStatus, stages, onTest, openItem, feedNew, bulk, sprintByPath, childTypes, nameStyle, setNameStyle, nameOf, sprintPeople, view, inTree, ...stable, readOnly: can.readOnly, dev: can.dev, time: can.time }),
    [can.readOnly, can.dev, can.time, types, me, config, team, sprintIds, focusLane, focusInherited, sessionsIdx, showSessions, setShowSessions, prStatus, stages, onTest, openItem, feedNew, bulk, sprintByPath, childTypes, nameStyle, setNameStyle, nameOf, sprintPeople, view, inTree],
  );

  // Every hook must run before this early return, or React's hook order breaks once the token is fixed.
  if (configQ.isError) {
    if (configQ.error.status === 401) return <PatSetup reason={configQ.error.code} dark={theme.dark} onTheme={theme.toggleDark} />;
    return <Setup error={configQ.error} />;
  }
  const carryBanner =
    carry && !can.readOnly && carryHidden[team] !== carry.target.id ? <CarryOverBanner carry={carry} readyCount={carryReady.size} onMoveAll={moveCarry} onReview={reviewCarry} onHide={hideCarry} /> : null;
  const actions = [
    ...[
      { key: 'me', label: 'View: your work' },
      ...people.filter((p) => p.id !== me?.id).map((p) => ({ key: p.id, label: `View: ${displayName(p.displayName)}` })),
      { key: 'unassigned', label: 'View: unassigned work' },
      { key: 'all', label: 'View: everyone' },
    ]
      .filter((v) => v.key !== scopeKey)
      .map((v) => ({ id: `scope-${v.key}`, label: v.label, icon: <User size={15} className="text-ink-3" />, run: () => changeScope(v.key) })),
    ...(!can.readOnly ? [{ id: 'new-item', label: 'New work item (c)', icon: <Plus size={15} className="text-ink-3" />, run: () => askNewItem() }] : []),
    ...(view !== 'activity' ? [{ id: 'activity', label: 'Open Activity (a)', icon: <Activity size={15} className="text-ink-3" />, run: () => switchView('activity') }] : []),
    ...(view !== 'shipped' && shippedOn ? [{ id: 'shipped', label: 'Open Shipped', icon: <Rocket size={15} className="text-ink-3" />, run: () => switchView('shipped') }] : []),
    ...(carry && !can.readOnly ? [{ id: 'carry', label: 'Carry over unfinished work', icon: <CalendarArrowRight size={15} className="text-ink-3" />, run: reviewCarry }] : []),
    { id: 'done', label: filters.hideDone ? 'Show done items' : 'Hide done items', icon: <EyeOff size={15} className="text-ink-3" />, run: () => setFilter('hideDone', !filters.hideDone) },
    ...(config?.usePriority
      ? [{ id: 'nice', label: filters.hideNice ? 'Show nice-to-haves' : 'Hide nice-to-haves (priority 4)', icon: <EyeOff size={15} className="text-ink-3" />, run: () => setFilter('hideNice', !filters.hideNice) }]
      : []),
    ...(readyCount || filters.readyClose
      ? [{ id: 'ready', label: filters.readyClose ? 'Show all items' : 'Show items ready to close', icon: <CircleCheck size={15} className="text-ink-3" />, run: () => setFilter('readyClose', !filters.readyClose) }]
      : []),
    { id: 'drive', label: filters.needsDrive ? 'Show all items' : 'Show items with Drive files to attach', icon: <Paperclip size={15} className="text-ink-3" />, run: () => setFilter('needsDrive', !filters.needsDrive) },
    ...TREE_TOPS.filter((t) => t.id !== treeTop).map((t) => ({
      id: `top-${t.id}`,
      label: `Tree: start at ${t.label}`,
      icon: <ListTree size={15} className="text-ink-3" />,
      run: () => setTreeTop(t.id),
    })),
    { id: 'expand', label: 'Expand all', icon: <ChevronsUpDown size={15} className="text-ink-3" />, run: expandAll },
    { id: 'collapse', label: 'Collapse all', icon: <ChevronsDownUp size={15} className="text-ink-3" />, run: collapseAll },
    { id: 'refresh', label: 'Refresh everything', icon: <RefreshCw size={15} className="text-ink-3" />, run: refreshAll },
    { id: 'theme', label: theme.dark ? 'Switch to light mode' : 'Switch to dark mode', icon: <Moon size={15} className="text-ink-3" />, run: theme.toggleDark },
    ...SCHEMES.filter((s) => s.id !== theme.scheme).map((s) => ({
      id: `scheme-${s.id}`,
      label: `Color scheme: ${s.name}`,
      icon: <span className="size-3.5 rounded-full border border-line-strong" style={{ background: (theme.dark ? s.dark : s.light)[2] }} />,
      run: () => theme.setScheme(s.id),
    })),
    ...(sessions || [])
      .filter((s) => s.status !== 'closed' && s.items?.length)
      .map((s) => ({
        id: `session-${s.id}`,
        label: `Claude session: ${s.note || s.title || s.id} (#${s.items[0].id})`,
        icon: <SquareTerminal size={15} className={s.status === 'active' ? 'text-ok' : 'text-warn'} />,
        run: () => openItem(s.items[0].id),
      })),
    ...(config?.releaseNotes && can.release ? [{ id: 'release-note', label: 'Write a production release note', icon: <Rocket size={15} className="text-ink-3" />, run: () => setReleaseOpen(true) }] : []),
    { id: 'settings', label: 'Settings', icon: <Settings size={15} className="text-ink-3" />, run: () => setSettingsOpen(true) },
  ];

  // Names when there's room; icons (named in tooltips) in a narrow window.
  const viewToggle = (
    <div className="inline-flex shrink-0 rounded-lg border border-line bg-sunken p-0.5" role="tablist" aria-label="View">
      {[
        ['focus', 'Focus', Crosshair],
        ['board', 'Board', Columns3],
        ['sprint', 'Tree', ListTree],
        ['week', 'Week', CalendarDays],
        ['activity', 'Activity', Activity],
        ['shipped', 'Shipped', Rocket],
      ]
        .filter(([v]) => (v !== 'week' || can.time) && (v !== 'shipped' || shippedOn))
        .map(([v, l, Icon]) => (
          <Tip key={v} content={narrowTabs ? l : null} icon>
            <button
              type="button"
              role="tab"
              aria-selected={view === v}
              aria-label={l}
              onClick={() => switchView(v)}
              className={cx(
                'flex h-7 items-center justify-center rounded-md px-3 text-[12.5px] font-medium transition-colors max-[1440px]:w-8 max-[1440px]:px-0',
                view === v ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
              )}
            >
              <Icon size={15} className="min-[1440px]:hidden" />
              <span className="max-[1440px]:hidden">{l}</span>
            </button>
          </Tip>
        ))}
    </div>
  );
  const weekView = (layout) => (
    <WeekView
      layout={layout}
      onToggleFull={toggleWeekFull}
      onOpen={openItem}
      pinnedIds={focus.now.map((e) => e.id)}
      lookupItem={(id) => lookupItem(id).item}
      sprintItems={items.filter((i) => i.inSprint)}
      iterations={iterations}
    />
  );

  return (
    <AppContext.Provider value={ctx}>
      <TimerProvider enabled={ready && can.time} off={!can.time} titleFor={titleFor} lookupItem={lookupWeekItem} switchTargets={timerTargets}>
      {can.time && <TimerHotkey selected={byId.get(selectedId)} />}
      {flight && <FlightCard key={flight.key} flight={flight} onLand={() => land(flight)} />}
      <PreviewHost />
      <UpdateNotice onOpen={openUpdates} />
      <div className="relative z-[1] flex h-full flex-col">
        <TopBar
          viewToggle={viewToggle}
          onHome={() => switchView('focus')}
          feedButton={config && <FeedButton feed={feed} open={feedOpen} onOpenChange={setFeedOpen} lookup={lookupWeekItem} onSeeAll={() => (setFeedOpen(false), switchView('activity'))} />}
          timerPill={can.time ? <TimerPill titleFor={titleFor} /> : null}
          onReleaseNote={config?.releaseNotes && can.release ? () => setReleaseOpen(true) : null}
          personPicker={
            config && <PersonPicker me={me} people={people} value={scopeKey} onChange={changeScope} onManage={() => setSettingsOpen(true)} />
          }
          teams={teams}
          team={team}
          onTeam={changeTeam}
          iterations={listedIterations}
          iterationId={iterationId}
          onIteration={setIterationId}
          onPalette={() => setPaletteOpen(true)}
          onNewItem={can.readOnly ? null : () => askNewItem()}
          dark={theme.dark}
          onTheme={theme.toggleDark}
          onSettings={() => setSettingsOpen(true)}
          updateDot={updateDot}
          readOnly={can.readOnly}
          onReadOnly={() => (setSettingsTab('connection'), setSettingsOpen(true))}
          dropZones={
            <AnimatePresence>
              {!can.readOnly && (treeDrag || nearDrag) ? (
                <SprintDropZones
                  key="drag"
                  horizontal
                  heading={`Move ${treeDrag > 1 ? `${treeDrag} items` : 'item'} to`}
                  targets={dragTargets}
                  caughtKey={dropCaught}
                  onDrop={(ids, t) => {
                    dropHold.current = true;
                    setDropCaught(t.key);
                    bulk.moveTo(ids, t, paneDragPool());
                    setTimeout(() => {
                      dropHold.current = false;
                      setDropCaught(null);
                      setTreeDrag(0);
                      setNearDrag(null);
                    }, 880);
                  }}
                />
              ) : flight && !flight.selector ? (
                <SprintDropZones
                  key="flight"
                  heading={flight.reverse ? 'Back from' : `${flight.verb} to`}
                  targets={flightTargets}
                  aimKey={flight.reverse ? null : flight.targetKey}
                  sourceKey={flight.reverse ? flight.targetKey : null}
                  landedKey={landedKey}
                />
              ) : null}
            </AnimatePresence>
          }
        />
        {view === 'focus' ? (
          <main className="paper-scroll min-h-0 flex-1 overflow-y-auto bg-bg">
            <FocusView
              items={focusElsewhere ? currentQ.data?.items || NO_ITEMS : items}
              iteration={focusElsewhere ? currentSprint : iteration}
              focus={shownFocus}
              lookupItem={lookupItem}
              weekTotals={weekTotals}
              weekTotal={weekTotal}
              loading={!focusQ.data || !(focusElsewhere ? currentQ.data : sprintQ.data)}
              error={focusQ.error || (focusElsewhere ? currentQ.error : sprintQ.error) || extraQ.error}
              repo={repo}
              onOpen={openItem}
              onFocus={focusOn}
              nowAdded={nowAdded}
              onDone={markDone}
              onShowLog={() => {
                save('weekMode', 'log');
                switchView('week');
              }}
              onShowActivity={() => switchView('activity')}
              notice={carryBanner}
            />
          </main>
        ) : view === 'activity' ? (
          <main className="paper-scroll min-h-0 flex-1 overflow-y-auto bg-bg">
            <ActivityView repo={repo} lookup={lookupWeekItem} repos={reposQ.data} onRepo={changeRepo} config={config} />
          </main>
        ) : view === 'shipped' ? (
          <main className="paper-scroll min-h-0 flex-1 overflow-y-auto bg-bg">
            <ShippedView onSetup={() => (setSettingsTab('shipping'), setSettingsOpen(true))} />
          </main>
        ) : view === 'week' ? (
          <main className="paper-scroll min-h-0 flex-1 overflow-y-auto bg-bg">
            <WeekPage
              items={items}
              focus={shownFocus}
              lookupItem={lookupWeekItem}
              sprintItems={items.filter((i) => i.inSprint)}
              iterations={iterations}
              repo={repo}
            />
          </main>
        ) : (
        <main
          ref={mainRef}
          style={{ '--pane-extra': `${paneExtra[view] || 0}px` }}
          className={cx(
            // The side pane stays beside the sprint down to tablet width (narrower until there's room). A phone stacks them,
            // each a screen tall, and scrolls the page.
            // A phone shows the sprint edge to edge, without the side pane (Activity has the pushes).
            'relative grid min-h-0 flex-1 grid-cols-1 gap-4 p-4 max-md:gap-0 max-md:p-0',
            // The board's header scrolls away on a phone, leaving the columns the screen.
            view === 'board' && 'max-md:overflow-y-auto',
            // The pane's usual width plus what it's been widened by, leaving the sprint at least 560px (576 with the gap).
            paneCollapsed
              ? 'md:grid-cols-[minmax(0,1fr)_48px]'
              : 'md:grid-cols-[minmax(0,1fr)_max(340px,min(340px_+_var(--pane-extra),100%_-_576px))] lg:grid-cols-[minmax(0,1fr)_max(380px,min(380px_+_var(--pane-extra),100%_-_576px))] xl:grid-cols-[minmax(0,1fr)_max(440px,min(440px_+_var(--pane-extra),100%_-_576px))]',
          )}
        >
          <section className={cx('paper shadow-card relative flex min-h-0 flex-col rounded-2xl border border-line bg-panel max-md:rounded-none max-md:border-0 max-md:shadow-none', view === 'board' && 'max-md:min-h-fit')}>
            {view === 'week' ? (
              <div className="paper-scroll min-h-0 flex-1 overflow-y-auto px-6 pt-6">{weekFull ? null : weekView('panel')}</div>
            ) : (
            <>
            <div className="space-y-3 border-b border-line px-6 pt-4 pb-3 max-md:px-3 max-md:pt-3">
              {view === 'board' ? (
                <>
                  {iteration && sprintQ.data ? (
                    <SprintHeader
                      team={team}
                      iteration={iteration}
                      stats={stats}
                      scopeLabel={scope.label}
                      collapsed={headerCollapsed}
                      onToggle={() => (setHeaderCollapsed((c) => !c), save('headerCollapsed', !headerCollapsed))}
                    />
                  ) : (
                    <SprintHeaderSkeleton />
                  )}
                  {config && !headerCollapsed && !mobile && (
                    <FocusTray
                      focus={shownFocus}
                      loading={!focusQ.data}
                      error={focusQ.error}
                      lookupItem={lookupItem}
                      weekTotal={weekTotal}
                      sprintItems={items.filter((i) => i.inSprint)}
                      onOpen={openItem}
                      onPin={pin}
                      onUnpin={unpin}
                    />
                  )}
                  <SprintToolbar
                    filters={filters}
                    setFilter={setFilter}
                    scope={scope}
                    onClearScope={() => changeScope('all')}
                    stats={stats}
                    treeTop={null}
                    onRefresh={() => sprintQ.refetch()}
                    refreshing={sprintQ.isFetching}
                    usePriority={!!config?.usePriority}
                    searchRef={searchRef}
                  />
                </>
              ) : (
                <>
                  {/* The Tree's compact header: the sprint on one line, then one filter field (side by side when there's
                      room). The Desk chip puts Now and Next at the top of the tree itself (visibleRows). */}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
                    {iteration && sprintQ.data ? (
                      <SprintLine team={team} iteration={iteration} stats={stats} scopeLabel={scope.label} className="flex-[1_1_440px] max-md:basis-full" />
                    ) : (
                      <div aria-busy="true" aria-label="Loading sprint" className="flex flex-[1_1_440px] items-center gap-3">
                        <Skeleton className="h-6 w-28" />
                        <Skeleton className="h-2 flex-1 rounded-full" />
                      </div>
                    )}
                    <div className="flex max-w-full flex-[1_1_380px] items-center gap-2 max-md:basis-full">
                      <TreeFilterBar
                        className="flex-1"
                        filters={filters}
                        setFilter={setFilter}
                        scope={scope}
                        scopeKey={scopeKey}
                        onScope={changeScope}
                        columns={workflowColumns(config, types)}
                        stats={stats}
                        tagCounts={tagCounts}
                        readyCount={readyCount}
                        usePriority={!!config?.usePriority}
                        groupLabel={filters.group ? treeCards.find((c) => c.groupKey === filters.group)?.group : null}
                        searchRef={searchRef}
                      />
                      {config && (
                        <Tip content={treeDesk ? 'Back to one tree' : 'Now and Next at the top of the tree'}>
                          <Chip on={treeDesk} onClick={toggleTreeDesk} count={deskCount || null}>
                            {!treeDesk && <Pin size={12} className="-rotate-45" />}
                            Desk
                          </Chip>
                        </Tip>
                      )}
                      <IconButton label="Refresh sprint" onClick={() => sprintQ.refetch()}>
                        <RefreshCw size={15} className={sprintQ.isFetching ? 'animate-spin' : ''} />
                      </IconButton>
                    </div>
                  </div>
                  {!checked.size && carryBanner}
                </>
              )}
            </div>
            {view === 'board' ? (
              <div className="min-h-0 flex-1 px-4 max-md:px-0">
                {!team && teamsQ.isError ? (
                  <Empty title="Couldn't load teams">{teamsQ.error.message}</Empty>
                ) : sprintQ.isError ? (
                  <Empty title="Couldn't load the sprint">{sprintQ.error.message}</Empty>
                ) : (
                  <SprintBoard items={items} loading={!sprintQ.data} scope={scope} filters={filters} onGroup={(g) => setFilter('group', g)} onOpen={openItem} />
                )}
              </div>
            ) : (
            <div className="relative flex min-h-0 flex-1 flex-col">
            {/* Over the tree (its sticky header included) while a sprint pane row could be dropped here; clicks and drag
                events pass through to the tree. */}
            {treeDropTarget && (
              <div
                className={cx(
                  'pointer-events-none absolute inset-1.5 z-30 flex justify-center rounded-xl border-2 border-dashed transition-colors duration-200',
                  treeDropOver ? 'border-accent-text bg-accent-soft/50' : 'border-accent-text/40 bg-accent-soft/10',
                )}
              >
                <div
                  className={cx(
                    'mt-3 h-fit rounded-full px-3.5 py-1.5 text-[12.5px] font-medium shadow-lg transition-colors',
                    treeDropOver ? 'bg-accent text-accent-ink' : 'border border-accent-text/40 bg-raised text-accent-text',
                  )}
                >
                  {iterationId === 'backlog' ? 'Drop here to take it out of the sprint' : `Drop here to move it into ${iteration?.name || 'this sprint'}`}
                </div>
              </div>
            )}
            <div
              className={cx('paper-soft min-h-0 flex-1 overflow-y-auto rounded-b-2xl px-4 transition-colors max-md:rounded-none max-md:px-1.5', unpinOver ? 'bg-danger/5' : 'bg-panel')}
              onDragOver={(e) => {
                if (!isItemDrag(e) || isDragFrom(e, 'tree')) return;
                if (isDragFrom(e, 'pane')) {
                  if (!treeDropTarget) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setTreeDropOver(true);
                  return;
                }
                // A card dragged out of the tray and dropped on the tree is unpinned; links dragged from elsewhere aren't.
                if (!isDragFrom(e, 'now') && !isDragFrom(e, 'next')) return;
                e.preventDefault();
                setUnpinOver(true);
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && (setUnpinOver(false), setTreeDropOver(false))}
              onDrop={(e) => {
                setUnpinOver(false);
                setTreeDropOver(false);
                const d = readDrag(e);
                if (d?.from === 'pane') {
                  if (!treeDropTarget) return;
                  e.preventDefault();
                  bulk.moveTo(d.ids || [d.id], treeDropTarget, paneDragPool());
                } else if (d && (d.from === 'now' || d.from === 'next')) {
                  e.preventDefault();
                  unpin(d.id);
                  toast(`Unpinned #${d.id}`);
                }
              }}
            >
              {!team && teamsQ.isError ? (
                <Empty title="Couldn't load teams">{teamsQ.error.message}</Empty>
              ) : sprintQ.isError ? (
                <Empty title="Couldn't load the sprint">{sprintQ.error.message}</Empty>
              ) : (
                <SprintTree
                  rows={rows}
                  loading={!sprintQ.data}
                  hasItems={items.length > 0}
                  ordered={sprintQ.data?.ordered}
                  selectedId={selectedId}
                  flashId={flashId}
                  adopt={treeDragIds ? { target: adoptTarget, drop: adopt } : null}
                  reorder={treeDragIds ? { target: reorderTarget, drop: reorderDrop } : null}
                  onSelect={setSelectedId}
                  onOpen={openItem}
                  onToggle={toggle}
                  onCopyBranch={can.dev ? copyBranch : null}
                  iteration={iteration}
                  hiddenNoun={scope.hidden}
                  onReveal={toggleReveal}
                  checked={checked}
                  checkedInside={checkedInside}
                  onCheck={check}
                  onDragRow={dragRow}
                  ready={closeReady}
                  header={{ treeTop, onTreeTop: setTreeTop, anyFolded: rows.some((r) => r.hasKids && !r.open), onExpandAll: expandAll, onCollapseAll: collapseAll }}
                />
              )}
            </div>
            </div>
            )}
            {view !== 'board' && <BulkBar bulk={bulk} carryTo={iteration?.timeFrame === 'past' ? carryTarget : null} />}
            </>
            )}
          </section>
          {config && !mobile && !paneCollapsed && <PaneResizer main={mainRef} value={paneExtra[view] || 0} onChange={changePaneExtra} />}
          {config &&
            !mobile &&
            (paneCollapsed ? (
              <SprintRail onExpand={togglePane} />
            ) : (
              <SprintPane
                team={team}
                iteration={paneIteration}
                loading={!iterationsSettled}
                error={teamsQ.error || iterationsQ.error}
                pick={panePicks[panePick] ? panePick : paneIteration === panePicks.current ? 'current' : 'next'}
                picks={panePicks}
                onPick={(p) => (save('sprintPanePick', p), setPanePick(p))}
                viewingId={iterationId}
                dragIn={!!treeDrag && treeDragIn && !dragFrom}
                onOpen={openItem}
                onCollapse={togglePane}
                onDragRow={dragPaneRow}
                onMove={(ids, t) => bulk.moveTo(ids, t)}
                aim={!!flight?.selector && !flight.reverse && flight.targetKey === paneIteration?.id}
                released={!!flight?.selector && !!flight.reverse && flight.targetKey === paneIteration?.id}
                landed={!!flight?.selector && landedKey === paneIteration?.id}
                caught={paneCaught}
                onDropRows={(ids, t) => {
                  setPaneCaught(true);
                  bulk.moveTo(ids, t);
                  setTimeout(() => setPaneCaught(false), 880);
                }}
              />
            ))}
        </main>
        )}
        {mobile && <MobileNav view={view} onView={switchView} time={can.time} />}
      </div>

      {weekFull && view === 'week' && (
        <div className="paper fixed inset-0 z-30 bg-panel p-6 pt-5">{weekView('full')}</div>
      )}
      <DetailSheet
        id={drawerId}
        onClose={closeItem}
        onOpen={openItem}
        full={full}
        onToggleFull={() => setFull((f) => !f)}
        trail={trail.ids.length > 1 ? { back: trail.ids[trail.at - 1], forward: trail.ids[trail.at + 1], titleOf: (x) => byId.get(x)?.title || qc.getQueryData(['workitem', x])?.title, go: goTrail } : null}
      />
      <UnsavedPrompt />
      <ParentDialog />
      <ReleaseNoteDialog open={releaseOpen} onOpenChange={setReleaseOpen} candidates={noteCandidates} team={team} />
      <PatDialog open={pat.open && !!config} onOpenChange={(o) => setPat((p) => ({ ...p, open: o }))} reason={pat.reason} />
      <DeleteDialog onDelete={removeItems} />
      <CloseKidsDialog />
      <TagsDialog />
      <NewItemDialog iteration={iteration} />
      <ChangeTypeDialog />
      <SplitDialog />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        items={items}
        iterations={listedIterations}
        repos={reposQ.data}
        favorites={config?.favoriteRepos}
        actions={actions}
        onOpenItem={openItem}
        onIteration={setIterationId}
        onRepo={changeRepo}
      />
      {config && <SettingsDialog
          open={settingsOpen}
          onOpenChange={(o) => (setSettingsOpen(o), o || setSettingsTab(null))}
          startTab={settingsTab}
          config={config}
          theme={theme}
          team={team}
          sprintPeople={sprintPeople}
          sampleItems={branchSamples}
          onChangePat={() => {
            setSettingsOpen(false);
            setPat({ open: true, reason: null });
          }}
        />}
      </TimerProvider>
    </AppContext.Provider>
  );
}

const MOBILE_VIEWS = [
  ['focus', 'Focus', Crosshair],
  ['board', 'Board', Columns3],
  ['sprint', 'Tree', ListTree],
  ['week', 'Week', CalendarClock],
  ['activity', 'Activity', Activity],
];

/** A phone's view switch: a tab bar along the bottom, in thumb reach, clear of the home indicator. */
function MobileNav({ view, onView, time }) {
  return (
    <nav aria-label="View" className="relative z-10 flex shrink-0 border-t border-line/70 bg-panel/85 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md">
      {MOBILE_VIEWS.filter(([v]) => v !== 'week' || time).map(([v, label, Icon]) => (
        <button
          key={v}
          type="button"
          aria-current={view === v ? 'page' : undefined}
          onClick={() => onView(v)}
          className={cx('flex h-[58px] flex-1 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium tracking-[0.01em] transition-colors', view === v ? 'text-accent-text' : 'text-ink-3 active:text-ink')}
        >
          <span className={cx('flex h-7 w-14 items-center justify-center rounded-full transition-colors', view === v && 'bg-accent-soft')}>
            <Icon size={19} strokeWidth={view === v ? 2.2 : 1.9} />
          </span>
          {label}
        </button>
      ))}
    </nav>
  );
}

/** "t" starts or stops the timer on the selected row. Lives inside TimerProvider to reach the timer. */
function TimerHotkey({ selected }) {
  const ctl = useTimerControl();
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 't' || e.ctrlKey || e.metaKey || e.altKey || isTyping(e) || !selected || !ctl) return;
      ctl.toggle(itemKey(selected.id), { kind: 'item', id: selected.id, title: selected.title, type: selected.type });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, ctl]);
  return null;
}

function Setup({ error }) {
  return (
    <div className="relative z-[1] flex h-full items-center justify-center p-6">
      <div className="w-full max-w-lg animate-rise rounded-2xl border border-line-strong bg-panel p-8 shadow-2xl">
        <h1 className="font-display text-[26px] font-medium">Can't reach Azure DevOps</h1>
        <p className="mt-2 text-ink-2">{error.message}</p>
        <Button className="mt-5" onClick={() => location.reload()}>Try again</Button>
      </div>
    </div>
  );
}
