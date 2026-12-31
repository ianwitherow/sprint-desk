import { useEffect, useState } from 'react';
import { announceChange } from './notify.js';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { forget, record } from './undo.js';
import { isDone, readyToClose, stateInfo } from './workitems.js';
import { finishState } from './workflow.js';
import { noteBuild } from './update.js';

export const ALL_REPOS = '*';
export const FAVORITE_REPOS = '*favorites';
// Several repos shown together are one value, their names joined with "|" (never part of an Azure DevOps repo name),
// sorted so the same set is always the same value.
export const repoSet = (value) => (value && value.includes('|') ? value.split('|') : null);
export const joinRepos = (names) => [...new Set(names)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })).join('|');

export async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  noteBuild(res.headers.get('X-Build'));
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
/** The open items of these types in the team's area (the parents a new item can go under), newest changes first. */
export const useOpenItems = (team, types, enabled) =>
  useQuery({
    queryKey: ['open-items', team, types],
    queryFn: () => api(`/api/open-items?team=${encodeURIComponent(team)}&types=${encodeURIComponent(types.join(','))}`),
    staleTime: 60 * 1000,
    enabled: !!(enabled && team && types.length),
  });
/** Everyone on the team in Azure DevOps (for assigning, and Settings > My team). */
export const useTeamMembers = (team, enabled = true) =>
  useQuery({ queryKey: ['team-members', team], queryFn: () => api(`/api/team-members?team=${encodeURIComponent(team)}`), enabled: !!(enabled && team), staleTime: 30 * 60 * 1000 });
/** What can go directly under each work item type in the team's backlog, as Azure's own + offers (Add child). */
export const useChildTypes = (team) =>
  useQuery({ queryKey: ['child-types', team], queryFn: () => api(`/api/child-types?team=${encodeURIComponent(team)}`), staleTime: 5 * 60 * 1000, enabled: !!team });

// Which sprint is current changes overnight: a page left open across that (a weekend, say) picks it up when you come
// back to the tab, or within half an hour on screen.
export const useIterations = (team) =>
  useQuery({
    queryKey: ['iterations', team],
    queryFn: () => api(`/api/iterations?team=${enc(team)}`),
    enabled: !!team,
    staleTime: 5 * MIN,
    refetchOnWindowFocus: true,
    refetchInterval: 30 * MIN,
  });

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

/** Open work left in the team's recently finished sprints: { target, sprints: [{ id, name, path, n }], items }. */
export const useCarryover = (team, enabled = true) =>
  useQuery({
    queryKey: ['carryover', team],
    queryFn: () => api(`/api/carryover?team=${enc(team)}`),
    enabled: !!team && enabled,
    refetchOnWindowFocus: true,
    staleTime: MIN,
  });

/** A work item's history for its card's Activity section (lib/itemactivity.js); asked again when the item changes. */
export const useItemActivity = (id, changed, enabled = true) =>
  useQuery({ queryKey: ['item-activity', id, changed], queryFn: () => api(`/api/workitem/${id}/activity`), enabled: !!id && enabled, staleTime: MIN, placeholderData: keepPreviousData });

/**
 * What the saved token can do (lib/capabilities.js), for hiding what needs a scope it lacks. Each flag is false until
 * the answer is in, and true when the token couldn't be checked (as before there was a check). write is true until a
 * check says otherwise, so editing never flickers off; readOnly is its opposite, only once a check has said so.
 * dev: Settings > Developer's developer features (branches, pull requests, work log, Claude sessions, pushes); pushes
 *   also needs the Code scope.
 * time: Settings > Time tracking's Track time (timers, logged hours, the Week page).
 */
export function useCan() {
  const q = useQuery({ queryKey: ['capabilities'], queryFn: () => api('/api/capabilities'), staleTime: 10 * MIN, retry: 1 });
  const cfg = useConfig().data;
  const dev = cfg?.devFeatures !== false;
  const time = cfg?.timeTracking !== false;
  const known = q.isSuccess || q.isError;
  const can = q.data?.can;
  const has = (k) => known && (can ? !!can[k] : true);
  const code = has('code');
  // deploys: a pipeline's deployments can be read, classic (Release) or YAML (Build).
  return { known, checked: !!can, write: can ? !!can.write : true, readOnly: !!can && !can.write, code, release: has('release'), deploys: has('release') || has('build'), wiki: has('wiki'), dev, time, pushes: code && dev };
}

/** Why a feature is off when the token lacks its scope, for greyed-out settings. */
export const NEEDS_SCOPE = {
  code: 'Needs the Code (Read) scope on your token.',
  release: 'Needs the Release (Read) scope on your token.',
  deploys: 'Needs the Release (Read) or Build (Read) scope on your token.',
  wiki: 'Needs the Wiki (Read) scope on your token.',
  write: 'Needs the Work Items (Read & Write) scope on your token.',
};

export const useRepos = (enabled) => {
  const { pushes } = useCan();
  return useQuery({ queryKey: ['repos'], queryFn: () => api('/api/repos'), staleTime: 10 * MIN, enabled: enabled !== false && pushes });
};

export const usePushes = (repo, favKey, top = 60) => {
  const { known, pushes } = useCan();
  const qc = useQueryClient();
  const key = ['pushes', repo, repo === FAVORITE_REPOS ? favKey : null];
  const q = useQuery({
    queryKey: [...key, ...(top === 60 ? [] : [top])],
    queryFn: () => api(`/api/pushes?repo=${enc(repo)}&top=${top}`),
    enabled: !!repo && pushes,
    refetchInterval: 2 * MIN,
    // A longer list starts from the usual 60 when they're loaded, so it grows at the end instead of redrawing.
    placeholderData: top === 60 ? undefined : () => qc.getQueryData(key),
  });
  // Waiting on the scope check is still loading, so feeds show skeletons rather than flashing "nothing here" first.
  return known || !repo || q.data ? q : { ...q, isLoading: true, isPending: true };
};

/** What linked pull requests are (open, draft, merged, abandoned), by id: one request for all of them. */
export const usePrStatus = (ids) => {
  const { code } = useCan();
  const key = [...new Set(ids || [])].sort((a, b) => a - b).join(',');
  return useQuery({ queryKey: ['prs', key], queryFn: () => api(`/api/prs?ids=${key}`), enabled: !!key && code, staleTime: MIN, refetchInterval: 2 * MIN, placeholderData: keepPreviousData });
};

/** The Shipped page's list (lib/shipped.js): merged ({ events, reached, items }) or deployed ({ releases, items }). */
export const useShipped = (mode, days, team, enabled = true) =>
  useQuery({
    queryKey: ['shipped', mode, days, team],
    queryFn: () => api(`/api/shipped?mode=${mode}&days=${days}${team ? `&team=${encodeURIComponent(team)}` : ''}`),
    enabled,
    staleTime: MIN,
    refetchInterval: 5 * MIN,
    placeholderData: keepPreviousData,
    retry: (n, e) => e?.code !== 'release_scope' && n < 1,
  });

/** How far items' work has gone (lib/stages.js): { [id]: { [stage id]: info } }, for Settings > Shipping's stages. */
export const useStages = (ids, enabled = true) => {
  const { code } = useCan();
  const key = [...new Set(ids || [])].sort((a, b) => a - b).join(',');
  return useQuery({ queryKey: ['stages', key], queryFn: () => api(`/api/stages?ids=${key}`), enabled: !!key && code && enabled, staleTime: MIN, refetchInterval: 2 * MIN, placeholderData: keepPreviousData });
};

/** Which test environment (Settings > Shipping) items' work is deployed to right now: { [id]: [{ test, at, branch, ... }] }. */
export const useOnTest = (ids, enabled = true) => {
  const { code, deploys } = useCan();
  const key = [...new Set(ids || [])].sort((a, b) => a - b).join(',');
  return useQuery({ queryKey: ['on-test', key], queryFn: () => api(`/api/on-test?ids=${key}`), enabled: !!key && code && deploys && enabled, staleTime: MIN, refetchInterval: 2 * MIN, placeholderData: keepPreviousData });
};

export const useWorkItem = (id) => {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['workitem', id],
    queryFn: () =>
      api(`/api/workitem/${id}`).catch((e) => {
        // Deleted in Azure DevOps since the lists loaded: out of them now, and they load again (the server has
        // dropped its copies), rather than showing it until their next refresh.
        if (e.status === 404) {
          dropItems(qc, [Number(id)]);
          for (const key of ['sprint', 'items', 'carryover']) qc.invalidateQueries({ queryKey: [key] });
        }
        throw e;
      }),
    enabled: !!id,
    staleTime: MIN,
    refetchOnWindowFocus: true,
    retry: (n, e) => e?.status !== 404 && e?.status !== 401 && e?.code !== 'scope_missing' && n < 1,
  });
};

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
    onSuccess: (c, patch) => {
      qc.setQueryData(['config'], (old) => ({ ...old, ...c }));
      // Your repositories narrow what these read.
      if (patch.favoriteRepos) for (const key of ['pipeline-envs', 'branch-names', 'stages', 'shipped', 'release-definitions']) qc.invalidateQueries({ queryKey: [key] });
      // Pipelines moved to other environments.
      if (patch.shipping) for (const key of ['pipeline-envs', 'shipped', 'stages', 'on-test']) qc.invalidateQueries({ queryKey: [key] });
    },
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

/**
 * Uploads a picture for a description, the way Azure DevOps keeps one pasted into its editor (in the project's
 * attachments, not on the item's list). Returns { url } for the image to point at.
 */
export const uploadImage = (file) => api(`/api/workitems/upload?fileName=${enc(file.name)}`, { method: 'POST', body: file });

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
  const restore = useMutation({
    mutationFn: ({ id, name }) => api('/api/textures/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, name }) }),
    onSettled: done,
  });
  return { add, remove, restore };
}

export function useSetIteration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to, team }) =>
      api(`/api/workitem/${id}/iteration`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to, team }) }),
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem', id] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['carryover'] });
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

/**
 * Moves items to a new place in Azure DevOps' Order (dragging in the Tree). `guess` ([{ id, order }]) moves them in the
 * tree right away; Azure DevOps' own numbers replace it when they come back.
 */
export function useReorder() {
  const qc = useQueryClient();
  // The new Order values on each loaded sprint, and the Order column's numbering re-sorted to match.
  const apply = (orders) => {
    const by = new Map(orders.map((o) => [o.id, o.order]));
    qc.setQueriesData({ queryKey: ['sprint'] }, (old) => {
      if (!old?.items) return old;
      const items = old.items.map((i) => (by.has(i.id) ? { ...i, order: by.get(i.id) } : i));
      if (!old.ordered?.ids?.length) return { ...old, items };
      const order = new Map(items.map((i) => [i.id, i.order ?? Infinity]));
      const ids = old.ordered.ids.map((id, n) => [id, n]).sort(([a, x], [b, y]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || x - y).map(([id]) => id);
      return { ...old, items, ordered: { ...old.ordered, ids } };
    });
  };
  return useMutation({
    mutationFn: ({ guess, ...body }) => api('/api/workitems/reorder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    onMutate: async ({ guess }) => {
      await qc.cancelQueries({ queryKey: ['sprint'] });
      const sprints = qc.getQueriesData({ queryKey: ['sprint'] });
      if (guess?.length) apply(guess);
      return { sprints };
    },
    onSuccess: (orders) => Array.isArray(orders) && orders.length && apply(orders),
    onError: (_e, _v, ctx) => ctx?.sprints?.forEach(([key, data]) => qc.setQueryData(key, data)),
    onSettled: () => {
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

/**
 * Saves a title and/or description edited on the card ({ id, title?, description?, format?, rev? }). A new title shows
 * everywhere at once; rev makes the server refuse to save over a change made meanwhile (409).
 */
export function useSetText() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }) => api(`/api/workitem/${id}/text`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    // `field`: Repro Steps' reference name to edit that in place of the description.
    onMutate: async ({ id, title, description, format, field }) => {
      await qc.cancelQueries({ queryKey: ['sprint'] });
      const sprints = qc.getQueriesData({ queryKey: ['sprint'] });
      const detail = qc.getQueryData(['workitem', id]);
      const repro = field === 'Microsoft.VSTS.TCM.ReproSteps';
      if (title != null) qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (i.id === id ? { ...i, title } : i)) } : old));
      const text = description == null ? {} : repro ? { reproSteps: description, reproFormat: format || detail?.reproFormat } : { description, descriptionFormat: format || detail?.descriptionFormat };
      if (detail) qc.setQueryData(['workitem', id], { ...detail, ...(title != null && { title }), ...text });
      return { sprints, detail };
    },
    // The new revision, so another edit straight after isn't refused as stale.
    onSuccess: (res, { id }) => {
      const d = qc.getQueryData(['workitem', id]);
      if (d) qc.setQueryData(['workitem', id], { ...d, rev: res.rev, title: res.title, description: res.description, descriptionFormat: res.descriptionFormat, reproSteps: res.reproSteps, reproFormat: res.reproFormat });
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
      // The state it had, so finishing it can offer to finish its parent (offerClose), but not on a move between two
      // finished states.
      let from = null;
      for (const [, data] of sprints) {
        const hit = data?.items?.find((i) => i.id === id);
        if (hit) {
          from = hit.state;
          break;
        }
      }
      const apply = (i) => (i.id === id ? { ...i, state } : i);
      qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map(apply) } : old));
      if (detail) qc.setQueryData(['workitem', id], { ...detail, state });
      // Children lists inside other open details show this item too.
      qc.setQueriesData({ queryKey: ['workitem'] }, (old) => (old?.children ? { ...old, children: old.children.map(apply) } : old));
      return { sprints, detail, from };
    },
    // Here rather than in mutate() callbacks, so it still runs when the menu that asked has closed.
    onSuccess: (_d, { id }, ctx) => (offerClose(qc, [{ id, from: ctx?.from }]), offerCloseKids(qc, [{ id, from: ctx?.from }])),
    onError: (_e, { id }, ctx) => {
      ctx?.sprints?.forEach(([key, data]) => qc.setQueryData(key, data));
      if (ctx?.detail) qc.setQueryData(['workitem', id], ctx.detail);
    },
    onSettled: (_d, _e, { id }) => {
      qc.invalidateQueries({ queryKey: ['workitem', id] });
      qc.invalidateQueries({ queryKey: ['sprint'] });
      qc.invalidateQueries({ queryKey: ['items'] });
      qc.invalidateQueries({ queryKey: ['carryover'] });
    },
  });
}

/** Each item in the loaded sprints once, its freshest copy. */
function loadedItems(qc) {
  const seen = new Map();
  const loaded = qc.getQueryCache().findAll({ queryKey: ['sprint'] }).filter((q) => q.state.data?.items).sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const q of loaded) for (const i of q.state.data.items) if (!seen.has(i.id)) seen.set(i.id, i);
  return seen;
}

function refreshItems(qc) {
  for (const key of ['sprint', 'items', 'carryover', 'workitem']) qc.invalidateQueries({ queryKey: [key] });
}

/** Takes items out of the loaded lists: sprints, search results and cards' children. */
function dropItems(qc, ids) {
  const gone = new Set(ids);
  const keep = (i) => !gone.has(i.id);
  qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old?.items ? { ...old, items: old.items.filter(keep) } : old));
  qc.setQueriesData({ queryKey: ['items'] }, (old) => (Array.isArray(old) ? old.filter(keep) : old));
  qc.setQueriesData({ queryKey: ['workitem'] }, (old) => (old?.children ? { ...old, children: old.children.filter(keep) } : old));
}

/**
 * Deletes items into Azure DevOps' Recycle Bin, taking them out of the loaded lists straight away. Resolves with the
 * ids deleted and the first error, if any failed.
 */
export async function deleteItems(qc, ids) {
  dropItems(qc, ids);
  const results = await Promise.allSettled(ids.map((id) => api(`/api/workitem/${id}`, { method: 'DELETE' })));
  refreshItems(qc);
  return { done: ids.filter((_, i) => results[i].status === 'fulfilled'), error: results.find((r) => r.status === 'rejected')?.reason };
}

/** Every tag in the project, for suggestions. */
export const useProjectTags = (enabled) => useQuery({ queryKey: ['tags'], queryFn: () => api('/api/tags'), staleTime: 5 * MIN, enabled });

/** Replaces an item's tags, shown straight away, as one undoable step. */
export async function saveTags(qc, item, tags) {
  const before = item.tags || [];
  const show = (list) => {
    const apply = (i) => (i.id === item.id ? { ...i, tags: list } : i);
    qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old?.items ? { ...old, items: old.items.map(apply) } : old));
    qc.setQueriesData({ queryKey: ['items'] }, (old) => (Array.isArray(old) ? old.map(apply) : old));
    qc.setQueryData(['workitem', item.id], (d) => (d ? { ...d, tags: list } : d));
  };
  const put = async (list) => {
    show(list);
    try {
      const r = await api(`/api/workitem/${item.id}/tags`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: list }) });
      show(r.tags);
    } catch (e) {
      toast.error(`Couldn't change the tags on #${item.id}`, { description: e.message });
      throw e;
    } finally {
      qc.invalidateQueries({ queryKey: ['tags'] });
    }
  };
  try {
    await put(tags);
  } catch {
    return show(before);
  }
  const label = `Tags on #${item.id}`;
  record(label, { undo: () => put(before).catch(() => {}), redo: () => put(tags).catch(() => {}) }, { title: `Tagged #${item.id}`, description: tags.join(', ') || 'No tags' });
}

/** Brings deleted items back from the Recycle Bin. */
export async function restoreItems(qc, ids) {
  const results = await Promise.allSettled(ids.map((id) => api(`/api/workitem/${id}/restore`, { method: 'POST' })));
  refreshItems(qc);
  return { done: ids.filter((_, i) => results[i].status === 'fulfilled'), error: results.find((r) => r.status === 'rejected')?.reason };
}

/** Sets a state outside a component (a toast's button): shown right away, then read back from Azure DevOps. */
async function postState(qc, id, state) {
  qc.setQueriesData({ queryKey: ['sprint'] }, (old) => (old ? { ...old, items: old.items.map((i) => (i.id === id ? { ...i, state } : i)) } : old));
  qc.setQueryData(['workitem', id], (d) => (d ? { ...d, state } : d));
  try {
    await api(`/api/workitem/${id}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state }) });
  } finally {
    for (const key of ['sprint', 'items', 'carryover']) qc.invalidateQueries({ queryKey: [key] });
    qc.invalidateQueries({ queryKey: ['workitem', id] });
  }
}

/**
 * After work is finished: offers to finish the parents it leaves with nothing open under them (readyToClose), in a
 * toast whose button moves them to their finished state (Settings > Workflow) as one undoable step. changed: [{ id,
 * from }], the items that just changed and the state each had; ones already finished before are skipped.
 */
export function offerClose(qc, changed) {
  const types = qc.getQueryData(['types']);
  const config = qc.getQueryData(['config']);
  if (!types) return;
  const pool = loadedItems(qc);
  const parents = new Map();
  for (const { id, from } of changed) {
    const item = pool.get(id);
    if (!item || !isDone(types, item) || (from && isDone(types, { type: item.type, state: from }))) continue;
    const p = pool.get(item.parentId);
    if (p) parents.set(p.id, p);
  }
  if (!parents.size) return;
  const ready = readyToClose([...pool.values()], types, config);
  const list = [...parents.values()].filter((p) => ready.has(p.id)).map((item) => ({ item, to: finishState(config, types, item.type) })).filter((x) => x.to);
  if (!list.length) return;
  const one = list.length === 1 ? list[0] : null;
  const same = list.every((x) => x.to === list[0].to) ? list[0].to : null;
  toast(one ? `Everything under #${one.item.id} is done` : `Everything under ${list.length} items is done`, {
    description: one ? one.item.title : list.map((x) => `#${x.item.id}`).join(', '),
    duration: 12000,
    action: { label: one ? `Move to ${one.to}` : same ? `Move ${list.length} to ${same}` : `Finish ${list.length}`, onClick: () => finishParents(qc, list) },
  });
}

// The open work CloseKidsDialog asks about: { parents, open: [{ item, to }] }, or null.
let kidsAsk = null;
const kidsSubs = new Set();
export const closeKidsAsk = {
  get: () => kidsAsk,
  subscribe: (f) => (kidsSubs.add(f), () => kidsSubs.delete(f)),
  set: (v) => ((kidsAsk = v), kidsSubs.forEach((f) => f())),
};

/**
 * After work is finished: asks (CloseKidsDialog) whether to finish what's still open under it too, each in its type's
 * finished state (Settings > Workflow). changed: [{ id, from }], as for offerClose; moves into Removed don't ask.
 */
export async function offerCloseKids(qc, changed) {
  const types = qc.getQueryData(['types']);
  const config = qc.getQueryData(['config']);
  if (!types) return;
  const pool = loadedItems(qc);
  const parents = [];
  const kidIds = new Set();
  for (const { id, from } of changed) {
    const detail = qc.getQueryData(['workitem', id]);
    const item = pool.get(id) || detail;
    if (!item || stateInfo(types, item).category !== 'done' || (from && isDone(types, { type: item.type, state: from }))) continue;
    const ids = item.childIds || detail?.children?.map((c) => c.id) || [];
    if (!ids.length) continue;
    parents.push(item);
    ids.forEach((k) => kidIds.add(k));
  }
  if (!kidIds.size) return;
  // Read fresh: lists leave closed children out, and may be a beat behind.
  const kids = await api(`/api/items?ids=${[...kidIds].join(',')}`).catch(() => null);
  const open = (kids || [])
    .filter((k) => !isDone(types, k))
    .map((item) => ({ item, to: finishState(config, types, item.type) }))
    .filter((x) => x.to && x.to !== x.item.state);
  if (open.length) closeKidsAsk.set({ parents, open });
}

/** Finishes items ([{ item, to }]) as one undoable step, then offers to finish the parents that leaves with nothing open. */
export const finishItems = (qc, list) => finishParents(qc, list);

async function finishParents(qc, list) {
  const from = new Map(list.map((x) => [x.item.id, x.item.state]));
  const go = (items, pick) => Promise.allSettled(items.map((x) => postState(qc, x.item.id, pick(x))));
  const results = await go(list, (x) => x.to);
  const done = list.filter((_, i) => results[i].status === 'fulfilled');
  const failed = results.find((r) => r.status === 'rejected');
  if (!done.length) return toast.error(`Couldn't move ${list.length === 1 ? `#${list[0].item.id}` : `${list.length} items`}`, { description: failed?.reason?.message });
  const label = done.length === 1 ? `Moved #${done[0].item.id} to ${done[0].to}` : `Finished ${done.length} items`;
  record(
    label,
    { undo: () => go(done, (x) => from.get(x.item.id)), redo: () => go(done, (x) => x.to) },
    {
      title: done.length === 1 ? `#${done[0].item.id} moved to ${done[0].to}` : label,
      description: failed ? `Some couldn't move: ${failed.reason?.message}` : done.length === 1 ? done[0].item.title : undefined,
    },
  );
  // Finishing these can leave their own parents with nothing open: a Feature whose last story this was.
  offerClose(qc, done.map((x) => ({ id: x.item.id, from: from.get(x.item.id) })));
}

/**
 * Moves an item to a state as one undoable step; `notice` replaces the usual toast. Waits on the request's promise
 * rather than mutate() callbacks, which React Query drops once the component that asked (a closed menu) unmounts.
 */
export function useChangeState() {
  const setState = useSetState();
  return (item, state, notice) => {
    const from = item.state;
    const first = setState.mutateAsync({ id: item.id, state });
    // Undo and Redo wait for the request before them, so the last one asked is the one that lands.
    let last = first;
    const set = (s) =>
      (last = last
        .catch(() => {})
        .then(() => setState.mutateAsync({ id: item.id, state: s }))
        .catch((e) => toast.error(`Couldn't move #${item.id} to ${s}`, { description: e.message })));
    // Recorded straight away, as the new state shows straight away, so Ctrl+Z works before Azure DevOps answers.
    const entry = record(
      `Moved #${item.id} to ${state}`,
      { undo: () => set(from), redo: () => set(state) },
      notice ?? { title: `#${item.id} moved to ${state}`, description: `was ${from}` },
    );
    return first.then(
      () => {},
      (e) => {
        forget(entry);
        toast.error(`Couldn't move #${item.id} to ${state}`, { description: e.message });
      },
    );
  };
}

// Refetched so items Claude pins through the MCP show up without a reload.
export const useFocus = (enabled) => useQuery({ queryKey: ['focus'], queryFn: () => api('/api/focus'), refetchInterval: 15000, enabled });

/** Project-wide title search (any sprint), debounced by the caller. */
/** Project search, limited to the selected team's area paths (an exact id finds anything). */
/**
 * Searches the project. The server answers at once from the items it has seen, then Azure DevOps' full search
 * replaces that answer when it comes back; isFetching stays on until it has. `fastQ`: newer text for the quick answer,
 * which is cheap enough to ask sooner (the palette debounces it less). No text, no answer: nothing lingers.
 */
export const useFind = (q, team, fastQ = q) => {
  const params = (text) => `q=${encodeURIComponent(text)}${team ? `&team=${encodeURIComponent(team)}` : ''}`;
  // Each answer carries the text it answers (`q`), so a caller can tell an old one from the current.
  const quick = useQuery({ queryKey: ['find-quick', fastQ, team], queryFn: () => api(`/api/find?quick=1&${params(fastQ)}`).then((d) => ({ ...d, q: fastQ })), enabled: fastQ.trim().length >= 3, staleTime: 15 * 1000, placeholderData: keepPreviousData });
  const full = useQuery({ queryKey: ['find', q, team], queryFn: () => api(`/api/find?${params(q)}`).then((d) => ({ ...d, q })), enabled: q.trim().length >= 3, staleTime: 60 * 1000, placeholderData: keepPreviousData });
  // This search's full answer, else the quick one for the newest text, else the last full one while both load.
  const current = (r) => r.data && !r.isPlaceholderData;
  const data =
    fastQ.trim().length < 3 ? undefined : current(full) && fastQ === q ? full.data : current(quick) ? quick.data : current(full) ? full.data : (full.data ?? quick.data);
  return { ...full, data, isFetching: full.isFetching || quick.isFetching };
};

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
  // The last save still on its way: only it writes the server's answer, so an earlier one can't undo a later one.
  const last = () => qc.isMutating({ mutationKey: ['focus'] }) === 1;
  return useMutation({
    mutationKey: ['focus'],
    mutationFn: (lanes) => api('/api/focus', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lanes) }),
    onMutate: async (lanes) => {
      await qc.cancelQueries({ queryKey: ['focus'] });
      const prev = qc.getQueryData(['focus']);
      const at = new Date().toISOString();
      const keep = (lane) =>
        (lanes[lane] || prev?.[lane]?.map((e) => e.id) || []).map((id) => {
          const e = prev?.[lane]?.find((x) => x.id === id) || { id, since: lanes.since?.[id] || at };
          return lanes.moved?.[id] ? { ...e, moved: lanes.moved[id] } : e;
        });
      qc.setQueryData(['focus'], { ...prev, now: keep('now'), next: keep('next') });
      return { prev };
    },
    // Put back as it was, and say so: a move that silently snaps back looks like the drop never happened.
    onError: (e, _l, ctx) => {
      if (ctx?.prev) qc.setQueryData(['focus'], ctx.prev);
      toast.error("Couldn't save Now and Next", { description: e.message });
    },
    onSuccess: (data) => last() && qc.setQueryData(['focus'], data),
    // A poll sent while the save was on its way may answer with the old lanes: ask again once the last save is in.
    onSettled: () => last() && qc.invalidateQueries({ queryKey: ['focus'] }),
  });
}

/** Saved branches, the work log and your notes per item (lib/worklog.js). Claude writes them from its sessions, so this polls. */
export const useWorklog = (enabled = true) => {
  const { dev } = useCan();
  return useQuery({ queryKey: ['worklog'], queryFn: () => api('/api/worklog'), refetchInterval: 20000, enabled: enabled && dev });
};

const NO_WORK = { branches: [], log: [], notes: [] };
/** One item's saved branches, log (newest first) and notes (oldest first: { id, text, at, updated?, done?, remindAt? }). */
export function useItemWork(id) {
  const rec = useWorklog().data?.items?.[id];
  return rec ? { ...NO_WORK, ...rec, log: [...(rec.log || [])].sort((a, b) => b.start.localeCompare(a.start)) } : NO_WORK;
}

/** Changes to an item's branches, log and notes. Each resolves to the item's record, or rejects after showing what failed. */
export function useWorklogActions() {
  const qc = useQueryClient();
  const send = (method, path, body) => api(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const put = (rec) => {
    qc.setQueryData(['worklog'], (d) => ({ items: { ...d?.items, [rec.id]: { title: rec.title, type: rec.type, branches: rec.branches, log: rec.log, notes: rec.notes } } }));
    return rec;
  };
  const fail = (what) => (e) => {
    toast.error(`Couldn't ${what}`, { description: e.message });
    throw e;
  };
  return {
    addNote: (item, text, remindAt) => send('POST', `/api/worklog/${item.id}/notes`, { text, remindAt, title: item.title, type: item.type }).then(put, fail('add the note')),
    restoreNote: (item, note) => send('POST', `/api/worklog/${item.id}/notes`, { note, title: item.title, type: item.type }).then(put, fail('put the note back')),
    editNote: (item, noteId, patch) =>
      send('PATCH', `/api/worklog/${item.id}/notes/${noteId}`, patch).then(
        put,
        fail(patch.done === true ? 'check off the note' : patch.done === false ? 'reopen the note' : patch.text === undefined && 'remindAt' in patch ? 'set the reminder' : 'save the note'),
      ),
    removeNote: (item, noteId) => send('DELETE', `/api/worklog/${item.id}/notes/${noteId}`).then(put, fail('delete the note')),
    setBranches: (item, branches) => send('PUT', `/api/worklog/${item.id}/branches`, { branches, title: item.title, type: item.type }).then(put, fail('save the branches')),
    addEntry: (item, entry) => send('POST', `/api/worklog/${item.id}/log`, { ...entry, title: item.title, type: item.type }).then(put, fail('add to the log')),
    restoreEntry: (item, entry) => send('POST', `/api/worklog/${item.id}/log`, { entry, title: item.title, type: item.type }).then(put, fail('put the entry back')),
    editEntry: (id, entryId, patch) => send('PATCH', `/api/worklog/${id}/log/${entryId}`, patch).then(put, fail('save the entry')),
    removeEntry: (id, entryId) => send('DELETE', `/api/worklog/${id}/log/${entryId}`).then(put, fail('remove the entry')),
  };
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
  // Your pull requests, merged and deployed (lib/prwatch.js).
  const prs = useMutation({
    mutationFn: ({ force } = {}) => post('/api/feed/prs', { force }),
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
  return { check, prs, seen, dismiss };
}
