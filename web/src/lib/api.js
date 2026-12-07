import { useEffect, useState } from 'react';
import { announceChange } from './notify.js';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { record } from './undo.js';

export const ALL_REPOS = '*';
export const FAVORITE_REPOS = '*favorites';
// Several repos shown together are one value, their names joined with "|" (never part of an Azure DevOps repo name),
// sorted so the same set is always the same value.
export const repoSet = (value) => (value && value.includes('|') ? value.split('|') : null);
export const joinRepos = (names) => [...new Set(names)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })).join('|');

export async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (!res.ok) throw Object.assign(new Error(body?.error || `${res.status} ${res.statusText}`), { status: res.status, code: body?.code });
  return body;
}

const enc = encodeURIComponent;
const MIN = 60 * 1000;

export const useConfig = () => useQuery({ queryKey: ['config'], queryFn: () => api('/api/config'), staleTime: Infinity, retry: false });
export const useTypes = (enabled) => useQuery({ queryKey: ['types'], queryFn: () => api('/api/types'), staleTime: Infinity, enabled });
export const useTeams = (enabled) => useQuery({ queryKey: ['teams'], queryFn: () => api('/api/teams'), staleTime: Infinity, enabled });
/** What can go directly under each work item type in the team's backlog, as Azure's own + offers (Add child). */
export const useChildTypes = (team) =>
  useQuery({ queryKey: ['child-types', team], queryFn: () => api(`/api/child-types?team=${encodeURIComponent(team)}`), staleTime: 5 * 60 * 1000, enabled: !!team });

export const useIterations = (team) =>
  useQuery({ queryKey: ['iterations', team], queryFn: () => api(`/api/iterations?team=${enc(team)}`), enabled: !!team, staleTime: 5 * MIN });

export const useSprint = (team, iterationId) =>
  useQuery({
    queryKey: ['sprint', team, iterationId],
    queryFn: () => api(`/api/sprint?team=${enc(team)}&iteration=${enc(iterationId)}`),
    enabled: !!team && !!iterationId,
    // Changes made elsewhere (Azure DevOps, Claude through the MCP) show up within a minute while the tab is
    // visible, and right away when you come back to the tab.
    refetchInterval: MIN,
    refetchOnWindowFocus: true,
    staleTime: 15 * 1000,
  });

export const useRepos = (enabled) => useQuery({ queryKey: ['repos'], queryFn: () => api('/api/repos'), staleTime: 10 * MIN, enabled });

export const usePushes = (repo, favKey) =>
  useQuery({
    queryKey: ['pushes', repo, repo === FAVORITE_REPOS ? favKey : null],
    queryFn: () => api(`/api/pushes?repo=${enc(repo)}&top=60`),
    enabled: !!repo,
    refetchInterval: 2 * MIN,
  });

export const useWorkItem = (id) =>
  useQuery({ queryKey: ['workitem', id], queryFn: () => api(`/api/workitem/${id}`), enabled: !!id, staleTime: MIN, refetchOnWindowFocus: true });

export function useSaveConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch) => api('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }),
    onMutate: (patch) => {
      const prev = qc.getQueryData(['config']);
      qc.setQueryData(['config'], (old) => ({ ...old, ...patch }));
      return { prev };
    },
    onError: (_e, _p, ctx) => ctx?.prev && qc.setQueryData(['config'], ctx.prev),
    onSuccess: (c) => qc.setQueryData(['config'], (old) => ({ ...old, ...c })),
  });
}

export function useAttach() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, file, driveId, driveUrl }) => {
      const params = new URLSearchParams({ fileName: file.name });
      if (driveId) {
        params.set('driveId', driveId);
        params.set('driveUrl', driveUrl);
      }
      return api(`/api/workitem/${id}/attach?${params}`, { method: 'POST', body: file });
    },
    onSuccess: (detail, { id }) => {
      qc.setQueryData(['workitem', id], detail);
      // Sprint rows only count links found in item fields, not in comments.
      const fieldLinks = detail.driveLinks.filter((l) => !l.sources.every((s) => s.startsWith('Comment')));
      qc.setQueriesData({ queryKey: ['sprint'] }, (old) =>
        old ? { ...old, items: old.items.map((i) => (i.id === id ? { ...i, driveLinks: fieldLinks } : i)) } : old,
      );
    },
  });
}

export function attachmentUrl(url, name) {
  return `/api/attachment?url=${enc(url)}${name ? `&name=${enc(name)}` : ''}`;
}

/** Changes a work item's state, updating cached sprint rows and the open detail right away and rolling back if ADO refuses. */
/** Moves an item to the current sprint, the backlog, or (for Undo) a given iteration path. */
/** Background textures the user added from a link or pasted CSS. */
export const useTextures = () => useQuery({ queryKey: ['textures'], queryFn: () => api('/api/textures'), staleTime: 10 * MIN });
export function useTextureActions() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['textures'] });
  const add = useMutation({
    mutationFn: ({ input, name }) => api('/api/textures', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, name }) }),
    onSettled: done,
  });
  const remove = useMutation({ mutationFn: (id) => api(`/api/textures/${id}`, { method: 'DELETE' }), onSettled: done });
  return { add, remove };
}

export function useSetIteration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to, team }) =>
      api(`/api/workitem/${id}/iteration`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, team }) }),
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem', id] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['items'] });
      qc.invalidateQueries({ queryKey: ['find'] });
    },
  });
}

/** person: { id, displayName, uniqueName }, or null to unassign. The row's avatar changes right away. */
export function useSetAssignee() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, person }) =>
      api(`/api/workitem/${id}/assignee`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to: person?.uniqueName || '' }) }),
    onMutate: async ({ id, person }) => {
      await qc.cancelQueries({ queryKey: ['sprint'] });
      const sprints = qc.getQueriesData({ queryKey: ['sprint'] });
      qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (i.id === id ? { ...i, assignedTo: person || null } : i)) } : old));
      return { sprints };
    },
    onError: (_e, _v, ctx) => ctx?.sprints?.forEach(([key, data]) => qc.setQueryData(key, data)),
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem', id] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
}

/** Changes Priority, showing it right away; the refetch settles anything that failed. */
/** Moves an item under another (`to`, or null for no parent), updating the sprint right away. */
export function useSetParent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to, team }) => api(`/api/workitem/${id}/parent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, team }) }),
    onMutate: async ({ id, to }) => {
      await qc.cancelQueries({ queryKey: ['sprint'] });
      const sprints = qc.getQueriesData({ queryKey: ['sprint'] });
      qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (i.id === id ? { ...i, parentId: to } : i)) } : old));
      return { sprints };
    },
    onError: (_e, _v, ctx) => ctx?.sprints?.forEach(([key, data]) => qc.setQueryData(key, data)),
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem'] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
}

/** Sets story points (null clears them), updating the sprint and the open item right away. */
export function useSetPoints() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, points }) => api(`/api/workitem/${id}/points`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ points }) }),
    onMutate: async ({ id, points }) => {
      await qc.cancelQueries({ queryKey: ['sprint'] });
      const sprints = qc.getQueriesData({ queryKey: ['sprint'] });
      const detail = qc.getQueryData(['workitem', id]);
      qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (i.id === id ? { ...i, effort: points } : i)) } : old));
      if (detail) qc.setQueryData(['workitem', id], { ...detail, effort: points });
      return { sprints, detail };
    },
    onError: (_e, { id }, ctx) => {
      ctx?.sprints?.forEach(([key, data]) => qc.setQueryData(key, data));
      if (ctx?.detail) qc.setQueryData(['workitem', id], ctx.detail);
    },
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem', id] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
}

export function useSetPriority() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, priority }) => api(`/api/workitem/${id}/priority`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ priority }) }),
    onMutate: async ({ id, priority }) => {
      await qc.cancelQueries({ queryKey: ['sprint'] });
      const sprints = qc.getQueriesData({ queryKey: ['sprint'] });
      const detail = qc.getQueryData(['workitem', id]);
      qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (i.id === id ? { ...i, priority } : i)) } : old));
      if (detail) qc.setQueryData(['workitem', id], { ...detail, priority });
      return { sprints, detail };
    },
    onError: (_e, { id }, ctx) => {
      ctx?.sprints?.forEach(([key, data]) => qc.setQueryData(key, data));
      if (ctx?.detail) qc.setQueryData(['workitem', id], ctx.detail);
    },
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem', id] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
}

export function useSetState() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, state }) => api(`/api/workitem/${id}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state }) }),
    onMutate: async ({ id, state }) => {
      await qc.cancelQueries({ queryKey: ['sprint'] });
      const sprints = qc.getQueriesData({ queryKey: ['sprint'] });
      const detail = qc.getQueryData(['workitem', id]);
      const apply = (i) => (i.id === id ? { ...i, state } : i);
      qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map(apply) } : old));
      if (detail) qc.setQueryData(['workitem', id], { ...detail, state });
      // Children lists inside other open details show this item too.
      qc.setQueriesData({ queryKey: ['workitem'] }, (old) => (old?.children ? { ...old, children: old.children.map(apply) } : old));
      return { sprints, detail };
    },
    onError: (_e, { id }, ctx) => {
      ctx?.sprints?.forEach(([key, data]) => qc.setQueryData(key, data));
      if (ctx?.detail) qc.setQueryData(['workitem', id], ctx.detail);
    },
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem', id] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
}

/**
 * Moves an item to a state as one undoable step; `notice` replaces the usual toast. Waits on the request's promise
 * rather than mutate() callbacks, which React Query drops once the component that asked (a closed menu) unmounts.
 */
export function useChangeState() {
  const setState = useSetState();
  return (item, state, notice) => {
    const from = item.state;
    return setState.mutateAsync({ id: item.id, state }).then(
      () =>
        record(
          `Moved #${item.id} to ${state}`,
          { undo: () => setState.mutate({ id: item.id, state: from }), redo: () => setState.mutate({ id: item.id, state }) },
          notice ?? { title: `#${item.id} moved to ${state}`, description: `was ${from}` },
        ),
      (e) => toast.error(`Couldn't move #${item.id} to ${state}`, { description: e.message }),
    );
  };
}

// Refetched so items Claude pins through the MCP show up without a reload.
export const useFocus = (enabled) => useQuery({ queryKey: ['focus'], queryFn: () => api('/api/focus'), refetchInterval: 15000, enabled });

/** Project-wide title search (any sprint), debounced by the caller. */
/** Project search, limited to the selected team's area paths (an exact id finds anything). */
export const useFind = (q, team) =>
  useQuery({
    queryKey: ['find', q, team],
    queryFn: () => api(`/api/find?q=${encodeURIComponent(q)}${team ? `&team=${encodeURIComponent(team)}` : ''}`),
    enabled: q.trim().length >= 3,
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });

/** Returns `value` once it has stopped changing for `ms`. */
export function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Summaries for pinned items that are not in the loaded sprint. */
export const useItems = (ids) =>
  useQuery({
    queryKey: ['items', [...ids].sort((a, b) => a - b).join(',')],
    queryFn: () => api(`/api/items?ids=${ids.join(',')}`),
    enabled: ids.length > 0,
    staleTime: MIN,
    refetchOnWindowFocus: true,
  });

/**
 * Saves the Now/Next lanes ({ now: [ids], next: [ids] }), showing the change immediately. `moved` ({ [id]: { from,
 * to } }) records what automations did going in; a lane left out stays as it is.
 */
export function useSaveFocus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (lanes) => api('/api/focus', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lanes) }),
    onMutate: async (lanes) => {
      await qc.cancelQueries({ queryKey: ['focus'] });
      const prev = qc.getQueryData(['focus']);
      const at = new Date().toISOString();
      const keep = (lane) =>
        (lanes[lane] || prev?.[lane]?.map((e) => e.id) || []).map((id) => {
          const e = prev?.[lane]?.find((x) => x.id === id) || { id, since: at };
          return lanes.moved?.[id] ? { ...e, moved: lanes.moved[id] } : e;
        });
      qc.setQueryData(['focus'], { ...prev, now: keep('now'), next: keep('next') });
      return { prev };
    },
    onError: (_e, _l, ctx) => ctx?.prev && qc.setQueryData(['focus'], ctx.prev),
    onSuccess: (data) => qc.setQueryData(['focus'], data),
  });
}

/** Items other people added to your team's sprint, until you dismiss them. Other tabs' changes arrive by broadcast. */
export const useFeed = (enabled) => useQuery({ queryKey: ['feed'], queryFn: () => api('/api/feed'), enabled, refetchInterval: 5 * MIN });

export function useFeedActions() {
  const qc = useQueryClient();
  const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const settle = (view) => {
    qc.setQueryData(['feed'], view);
    announceChange();
  };
  const check = useMutation({
    mutationFn: ({ team, force }) => post('/api/feed/check', { team, force }),
    onSuccess: (r) => qc.setQueryData(['feed'], r.feed),
  });
  const seen = useMutation({ mutationFn: () => post('/api/feed/seen'), onSuccess: settle });
  const dismiss = useMutation({
    mutationFn: ({ ids, undo }) => post('/api/feed/dismiss', { ids, undo }),
    onMutate: ({ ids, undo }) => {
      if (undo) return;
      const prev = qc.getQueryData(['feed']);
      if (prev) qc.setQueryData(['feed'], { ...prev, events: prev.events.filter((e) => !ids.includes(e.id)) });
    },
    onSuccess: settle,
  });
  return { check, seen, dismiss };
}
