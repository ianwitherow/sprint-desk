import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api.js';
import { toast } from 'sonner';
import { record } from './undo.js';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_LABELS = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun', any: 'Week' };

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s) => new Date(`${s}T00:00:00`);

export function weekOf(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return ymd(d);
}
export const slotOf = (date = new Date()) => DAYS[(date.getDay() + 6) % 7];
export function addWeeks(week, n) {
  const d = parseYmd(week);
  d.setDate(d.getDate() + 7 * n);
  return ymd(d);
}
export function dayDate(week, slot) {
  const d = parseYmd(week);
  d.setDate(d.getDate() + DAYS.indexOf(slot));
  return d;
}
export function weekLabel(week, { year = false } = {}) {
  const s = parseYmd(week);
  const e = dayDate(week, 'fri');
  const m = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const label = s.getMonth() === e.getMonth() ? `${m(s)} - ${e.getDate()}` : `${m(s)} - ${m(e)}`;
  return year ? `${label}, ${e.getFullYear()}` : label;
}

/** 1.5 -> "1.5", 2 -> "2", 0.333 -> "0.33" */
export const fmtHours = (h) => String(Math.round((h || 0) * 100) / 100);
/** Hours as "1h 20m", "45m" or "2h", for running totals shown beside a clock; reports keep decimal hours. */
export function fmtHM(h) {
  const total = Math.round((h || 0) * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return hh ? (mm ? `${hh}h ${mm}m` : `${hh}h`) : `${mm}m`;
}
/** Summary rounding: nearest quarter hour. */
export const quarter = (h) => Math.round(h * 4) / 4;
export const hoursWord = (h) => `${fmtHours(h)} ${h === 1 ? 'hour' : 'hours'}`;
export function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export const itemKey = (id) => `wi:${id}`;
export const labelKey = (label) => `label:${label.trim().toLowerCase()}`;
export const rowTitle = (row) => row.meta?.title || row.meta?.label || row.key;

/** Re-renders every `ms` while `active`, for live timer readouts. */
export function useNow(active, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}

const post = (path, body, method = 'POST') =>
  api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const useWeek = (week) => useQuery({ queryKey: ['timesheet', week], queryFn: () => api(`/api/timesheet?week=${week}`) });
export const useWeeks = () => useQuery({ queryKey: ['weeks'], queryFn: () => api('/api/timesheet/weeks') });
const timerQuery = (enabled) => ({ queryKey: ['timer'], queryFn: () => api('/api/timer'), refetchInterval: 30000, enabled });
export const useTimer = (enabled = true) => useQuery({ ...timerQuery(enabled), select: (r) => r?.timer || null });
/** Items recently timed, newest first, including the running one. */
export const useTimerList = (enabled = true) => useQuery({ ...timerQuery(enabled), select: (r) => r?.timers || [] });
/** The timer last paused rather than stopped ({ key, at }), or null. */
export const usePaused = (enabled = true) => useQuery({ ...timerQuery(enabled), select: (r) => r?.paused || null });

/** Recent signs of work on an item since `since` (pushes, Claude sessions, ADO updates), for the check-in prompt. */
export const useTimerActivity = (id, since, enabled) =>
  useQuery({
    queryKey: ['timer-activity', id, since],
    queryFn: () => api(`/api/timer/activity?id=${id}&since=${encodeURIComponent(since)}`),
    enabled: !!(enabled && id && since),
    staleTime: 60000,
  });

// Other open tabs hear about timer and timesheet changes made here, so they refetch and close a check-in
// that was already answered instead of asking again.
const timeChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sprint-desk-time') : null;
/** msg: { type: 'changed' } | { type: 'answered', checkInAt } | { type: 'slept' } */
export const announceTime = (msg) => timeChannel?.postMessage(msg);
export function onTimeMessage(fn) {
  if (!timeChannel) return () => {};
  const h = (e) => fn(e.data);
  timeChannel.addEventListener('message', h);
  return () => timeChannel.removeEventListener('message', h);
}

export const invalidateTime = (qc) => {
  qc.invalidateQueries({ queryKey: ['timesheet'] });
  qc.invalidateQueries({ queryKey: ['weeks'] });
  qc.invalidateQueries({ queryKey: ['timer'] });
  qc.invalidateQueries({ queryKey: ['entries'] });
};

function useInvalidateTime() {
  const qc = useQueryClient();
  return () => {
    invalidateTime(qc);
    announceTime({ type: 'changed' });
  };
}

/** A week's individual log entries (timer runs, quick logs, grid edits). */
export const useEntries = (week) => useQuery({ queryKey: ['entries', week], queryFn: () => api(`/api/timesheet/entries?week=${week}`) });

export function useEntryActions() {
  const invalidate = useInvalidateTime();
  const note = useMutation({ mutationFn: ({ id, note }) => post(`/api/timesheet/entries/${encodeURIComponent(id)}`, { note }, 'PATCH'), onSettled: invalidate });
  const hours = useMutation({ mutationFn: ({ id, hours }) => post(`/api/timesheet/entries/${encodeURIComponent(id)}`, { hours }, 'PATCH'), onSettled: invalidate });
  const remove = useMutation({ mutationFn: (id) => api(`/api/timesheet/entries/${encodeURIComponent(id)}`, { method: 'DELETE' }), onSettled: invalidate });
  const restore = useMutation({ mutationFn: (entry) => post('/api/timesheet/entries/restore', { entry }), onSettled: invalidate });
  const update = useMutation({ mutationFn: ({ id, ...body }) => post(`/api/timesheet/entries/${encodeURIComponent(id)}`, body, 'PATCH'), onSettled: invalidate });
  return { note, hours, update, remove, restore };
}

/** Sets a cell to an absolute value, updating the open week immediately. */
export function useSetCell() {
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  return useMutation({
    mutationFn: (b) => post('/api/timesheet/cell', b, 'PUT'),
    onMutate: ({ week, key, slot, hours, meta }) => {
      qc.setQueryData(['timesheet', week], (old) => {
        if (!old) return old;
        const rows = old.rows.some((r) => r.key === key) ? old.rows : [...old.rows, { key, meta: meta || null, hours: {}, total: 0 }];
        return {
          ...old,
          rows: rows.map((r) => {
            if (r.key !== key) return r;
            const h = { ...r.hours };
            if (hours > 0) h[slot] = hours;
            else delete h[slot];
            return { ...r, hours: h, total: Object.values(h).reduce((a, b) => a + b, 0) };
          }),
        };
      });
    },
    onSettled: invalidate,
  });
}

export function useAdjust() {
  const invalidate = useInvalidateTime();
  return useMutation({ mutationFn: (b) => post('/api/timesheet/adjust', b), onSettled: invalidate });
}
export function useAddRow() {
  const invalidate = useInvalidateTime();
  return useMutation({ mutationFn: (b) => post('/api/timesheet/row', b), onSettled: invalidate });
}
/**
 * Hides a suggested row for the rest of its week (on: false brings it back), with Undo in the toast. `name` is what
 * the toast calls it.
 */
export function useDismissSuggestion() {
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const m = useMutation({
    mutationFn: (b) => post('/api/timesheet/dismiss', b),
    onMutate: ({ week, key, on = true }) =>
      qc.setQueryData(['timesheet', week], (old) => {
        if (!old) return old;
        const list = new Set(old.dismissed || []);
        on ? list.add(key) : list.delete(key);
        return { ...old, dismissed: [...list] };
      }),
    onSettled: invalidate,
  });
  return ({ week, key, name }) =>
    m.mutate(
      { week, key },
      {
        onSuccess: () => {
          const label = `${name ? `"${name}"` : 'Suggestion'} hidden for this week`;
          record(label, { undo: () => m.mutate({ week, key, on: false }), redo: () => m.mutate({ week, key }) }, { title: label });
        },
        onError: (e) => toast.error("Couldn't hide the suggestion", { description: e.message }),
      },
    );
}
const LABELS = ['timesheet', 'labels'];
/** Labels you've made rows for, most recently used first; `hidden` ones aren't suggested. */
export const useLabels = () => useQuery({ queryKey: LABELS, queryFn: () => api('/api/timesheet/labels') });
/** Stops suggesting a label when adding a row, with Undo in the toast. */
export function useHideLabel() {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (b) => post('/api/timesheet/labels/hide', b),
    onMutate: ({ key, on = true }) => qc.setQueryData(LABELS, (old) => old?.map((l) => (l.key === key ? { ...l, hidden: on } : l))),
    onSuccess: (labels) => qc.setQueryData(LABELS, labels),
    onError: () => qc.invalidateQueries({ queryKey: LABELS }),
  });
  return ({ key, label }) =>
    m.mutate(
      { key },
      {
        onSuccess: () => record(`Stopped suggesting "${label}"`, { undo: () => m.mutate({ key, on: false }), redo: () => m.mutate({ key }) }, { title: `Stopped suggesting "${label}"` }),
        onError: (e) => toast.error("Couldn't remove the suggestion", { description: e.message }),
      },
    );
}
export function useRenameLabel() {
  const invalidate = useInvalidateTime();
  return useMutation({ mutationFn: (b) => post('/api/timesheet/label', b, 'PATCH'), onSettled: invalidate });
}
/** Starts a week with the rows another week had hours on, without the hours. */
export function useCopyRows() {
  const invalidate = useInvalidateTime();
  const copy = useMutation({ mutationFn: (b) => post('/api/timesheet/copy-rows', b), onSettled: invalidate });
  // Takes the copied rows off again, only those still empty.
  const undo = useMutation({ mutationFn: (b) => post('/api/timesheet/copy-rows/undo', b), onSettled: invalidate });
  return { copy, undo };
}
export function useRemoveRow() {
  const invalidate = useInvalidateTime();
  return useMutation({
    mutationFn: ({ week, key }) => api(`/api/timesheet/row?week=${week}&key=${encodeURIComponent(key)}`, { method: 'DELETE' }),
    onSettled: invalidate,
  });
}
/** Saves the week's row order ({ week, keys }), showing it at once. */
export function useReorderRows() {
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  return useMutation({
    mutationFn: (b) => post('/api/timesheet/rows/order', b),
    onMutate: ({ week, keys }) =>
      qc.setQueryData(['timesheet', week], (old) => {
        if (!old) return old;
        const at = new Map(keys.map((k, i) => [k, i]));
        return { ...old, rows: [...old.rows].sort((a, b) => (at.get(a.key) ?? 1e9) - (at.get(b.key) ?? 1e9)) };
      }),
    onSettled: invalidate,
  });
}
/** Reorders a week's rows as one undoable step. */
export function reorderUndoable(reorder, { week, before, after }) {
  const fail = (e) => toast.error("Couldn't reorder the rows", { description: e.message });
  const save = (keys) => reorder.mutateAsync({ week, keys }).catch(fail);
  save(after);
  record('Reordered the rows', { undo: () => save(before), redo: () => save(after) });
}
export function useRestoreRow() {
  const invalidate = useInvalidateTime();
  return useMutation({ mutationFn: (b) => post('/api/timesheet/row/restore', b), onSettled: invalidate });
}
export function useTimerActions() {
  const qc = useQueryClient();
  const invalidate = useInvalidateTime();
  const start = useMutation({
    mutationFn: (b) => post('/api/timer/start', b),
    onMutate: ({ key, meta, start }) =>
      qc.setQueryData(['timer'], (old) => ({
        ...old,
        paused: null,
        timer: { key, start: start || new Date().toISOString(), ...(old?.paused?.key === key && old.paused.carryMs ? { carryMs: old.paused.carryMs } : {}) },
        timers: [{ key, at: new Date().toISOString(), meta: meta || old?.timers?.find((t) => t.key === key)?.meta || null }, ...(old?.timers || []).filter((t) => t.key !== key)],
      })),
    onSettled: invalidate,
  });
  const stop = useMutation({
    mutationFn: (b = {}) => post('/api/timer/stop', b),
    onMutate: (b = {}) =>
      qc.setQueryData(['timer'], (old) => ({ ...old, timer: null, paused: b.pause && old?.timer ? { key: old.timer.key, at: new Date().toISOString() } : b.pause ? old?.paused : null })),
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: (key) => api(`/api/timer/list/${encodeURIComponent(key)}`, { method: 'DELETE' }),
    onMutate: (key) =>
      qc.setQueryData(
        ['timer'],
        (old) => old && { ...old, timer: old.timer?.key === key ? null : old.timer, timers: (old.timers || []).filter((t) => t.key !== key), paused: old.paused?.key === key ? null : old.paused },
      ),
    onSettled: invalidate,
  });
  const discard = useMutation({ mutationFn: () => post('/api/timer/discard', {}), onSettled: invalidate });
  // Undo for discard and for taking a timer off the list.
  const restore = useMutation({ mutationFn: (timer) => post('/api/timer/restore', { timer }), onSettled: invalidate });
  const restoreListed = useMutation({ mutationFn: (removed) => post('/api/timer/list/restore', removed), onSettled: invalidate });
  const snooze = useMutation({ mutationFn: () => post('/api/timer/snooze', {}), onSettled: invalidate });
  const shift = useMutation({ mutationFn: (ms) => post('/api/timer/shift', { ms }), onSettled: invalidate });
  // Moves the running timer's start; `restore` (Undo) puts back a run the move had trimmed.
  const startAt = useMutation({
    mutationFn: (b) => post('/api/timer/start-at', b),
    onMutate: ({ start }) => qc.setQueryData(['timer'], (old) => (old?.timer ? { ...old, timer: { ...old.timer, start } } : old)),
    onSettled: invalidate,
  });
  return { start, stop, discard, restore, restoreListed, snooze, shift, remove, startAt };
}

/** Hours logged this week per row key, for chips on the tray. */
export function useWeekTotals() {
  const q = useWeek(weekOf());
  const m = new Map();
  for (const r of q.data?.rows || []) m.set(r.key, r.total);
  return m;
}

/**
 * Records hours just logged as one undoable step: undo takes them back off (removing the entry), redo logs
 * them again. mutateAsync, because the undo can run after the screen that logged them has gone.
 */
export function recordLogged(adjust, { key, meta, changes, entryId }, label, notice) {
  let id = entryId;
  const fail = (e) => toast.error("Couldn't change the logged time", { description: e.message });
  record(
    label,
    {
      undo: () => adjust.mutateAsync({ key, changes: changes.map((c) => ({ ...c, delta: -c.delta })), undoOf: id }).catch(fail),
      redo: () =>
        adjust
          .mutateAsync({ key, meta, changes })
          .then((r) => (id = r?.entryId))
          .catch(fail),
    },
    notice,
  );
}

/** Sets a grid cell as one undoable step. */
/**
 * Sets a cell, with an Undo step. `quiet` leaves the step to the caller, which gets it back (with the cell's day and
 * row title) to make one step of several cells, as moving hours by dragging does.
 */
/** Adds a row to a week with Undo, which takes it off again only while it's still empty. */
export function addRowUndoable(add, removeEmpty, { week, row }) {
  const name = row.meta?.title || row.meta?.label || row.key;
  add.mutateAsync({ week, ...row }).then(
    () =>
      record(
        `Added ${name} to the week`,
        { undo: () => removeEmpty.mutate({ week, keys: [row.key] }), redo: () => add.mutate({ week, ...row }) },
        { title: 'Row added', description: name },
      ),
    (e) => toast.error("Couldn't add row", { description: e.message }),
  );
}

/** Removes a row from a week with Undo, which puts it back with its hours and entries. */
export function removeRowUndoable(remove, restore, { week, row }) {
  const fail = (what) => (e) => toast.error(`Couldn't ${what} the row`, { description: e.message });
  let removed = null;
  const run = () => remove.mutateAsync({ week, key: row.key }).then((r) => void (removed = r.removed), fail('remove'));
  // Undo waits for the removal, so a quick click still has what to put back.
  let pending = run();
  record(`Removed ${rowTitle(row)}`, {
    undo: () => pending.then(() => removed && restore.mutateAsync({ removed }).catch(fail('restore'))),
    redo: () => (pending = run()),
  });
}

export function setCellUndoable(setCell, { week, row, slot, hours }, { quiet = false } = {}) {
  const before = row.hours[slot] || 0;
  const meta = row.ghost ? row.meta : undefined;
  const fail = (e) => toast.error("Couldn't save hours", { description: e.message });
  const set = (h) => setCell.mutateAsync({ week, key: row.key, slot, hours: h, meta }).catch(fail);
  set(hours);
  const step = { undo: () => set(before), redo: () => set(hours), day: DAY_LABELS[slot] || slot, title: rowTitle(row) };
  if (!quiet) record(`Set ${step.day} to ${fmtHours(hours)}h on ${step.title} (was ${fmtHours(before)}h)`, step);
  return step;
}
