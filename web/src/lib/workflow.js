// Workflow columns: an ordered list of { name, states }. They drive the board's columns and the state menu's shortlist.
// A column's states are in preference order; moving an item there sets the first one its type supports, which is how
// one "Done" column can hold Done for stories and Closed for tasks.

const CATEGORY_COLUMNS = [
  ['To do', 'Proposed'],
  ['In progress', 'InProgress'],
  ['Resolved', 'Resolved'],
  ['Done', 'Completed'],
];

/** Defaults for a team that hasn't set columns: one per ADO state category, holding each type's states in that category. */
export function defaultColumns(types) {
  const cols = CATEGORY_COLUMNS.map(([name, category]) => {
    const states = [];
    for (const t of Object.values(types || {})) {
      for (const [s, v] of Object.entries(t.states || {})) if (v.category === category && !states.includes(s)) states.push(s);
    }
    return { name, states };
  });
  return cols.filter((c) => c.states.length);
}

export function workflowColumns(config, types) {
  const custom = (config?.boardColumns || []).filter((c) => c.name && c.states?.length);
  return custom.length ? custom : defaultColumns(types);
}

const stateOf = (types, type, state) => types?.[type]?.states?.[state];

/** The state an item gets when moved into a column, or null when none of the column's states apply to its type. */
export function targetState(column, item, types) {
  return column.states.find((s) => stateOf(types, item.type, s)) || null;
}

/**
 * The state that means finished for a type: the one picked for it in Settings > Workflow, else the first of the old
 * finish column's states (or the last column's) that the type has. The Now card's Mark done and the MCP both use it.
 */
export function finishState(config, types, type) {
  const picked = config?.finishStates?.[type];
  if (picked && stateOf(types, type, picked)) return picked;
  const cols = workflowColumns(config, types);
  const col = cols.find((c) => c.name === config?.focusFinishColumn) || cols.at(-1);
  return col ? targetState(col, { type }, types) : null;
}

/** "Mark done", or "Move to Resolved" when the type's finished state isn't a completed one, so it says what it does. */
export function finishLabel(config, types, type) {
  const finish = finishState(config, types, type);
  return !finish || stateOf(types, type, finish)?.category === 'Completed' ? 'Mark done' : `Move to ${finish}`;
}

// Usual names for "being worked on". A process can list its in-progress states in any order (QA Candidate before
// In Progress, say), so one of these wins over simply the first.
const START_NAMES = ['in progress', 'active', 'doing', 'committed', 'started'];

/**
 * The state a type's work goes to when started: the one picked for it in Settings > Workflow, else an in-progress
 * state with one of the usual names, else its first in-progress state.
 */
export function startState(config, types, type) {
  const states = types?.[type]?.states || {};
  const picked = config?.startStates?.[type];
  if (picked && states[picked]) return picked;
  const inProgress = Object.keys(states).filter((s) => states[s].category === 'InProgress' && !states[s].parked);
  for (const name of START_NAMES) {
    const hit = inProgress.find((s) => s.toLowerCase() === name);
    if (hit) return hit;
  }
  return inProgress[0] || null;
}

/** The state Park moves a type's work to: the one picked in Settings > Workflow, else the first parked state it has. */
export function parkState(config, types, type) {
  const states = types?.[type]?.states || {};
  const picked = config?.parkTo?.[type];
  if (picked && states[picked]?.parked) return picked;
  return Object.keys(states).find((s) => states[s].parked) || null;
}

/** For an item that hasn't been started (its state is in the Proposed category, e.g. New), the state that starts it; else null. */
export function startFor(config, types, item) {
  if (!item?.state || stateOf(types, item.type, item.state)?.category !== 'Proposed') return null;
  return startState(config, types, item.type);
}

/** Index of the column an item sits in: the first that lists its state, else the last one holding its state's category. */
export function columnIndex(columns, item, types) {
  const direct = columns.findIndex((c) => c.states.includes(item.state));
  if (direct >= 0) return direct;
  const category = stateOf(types, item.type, item.state)?.category;
  if (category === 'Removed') return -1;
  let match = -1;
  columns.forEach((c, i) => {
    if (c.states.some((s) => stateOf(types, item.type, s)?.category === category)) match = i;
  });
  return match;
}

/** One state per column for this type: the state menu's shortlist. */
export function quickStates(columns, types, type) {
  const out = [];
  for (const c of columns) {
    const s = c.states.find((x) => stateOf(types, type, x));
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * What an item's state menu offers: one state per column (short), then the extra states picked in Settings > Workflow
 * that its type has (more). Until some are picked, the extras are the parked states.
 */
export function menuStates(config, types, type) {
  const short = quickStates(workflowColumns(config, types), types, type);
  const pick = new Set(extraMenuStates(config, types));
  return { short, more: Object.keys(types?.[type]?.states || {}).filter((s) => !short.includes(s) && pick.has(s)) };
}

export function extraMenuStates(config, types) {
  if (config?.menuStates) return config.menuStates;
  const parked = new Set();
  for (const t of Object.values(types || {})) for (const [s, v] of Object.entries(t.states || {})) if (v.parked) parked.add(s);
  return [...parked];
}

/** A column's dot color: the ADO color of its first state. */
export function columnColor(column, types) {
  for (const t of Object.values(types || {})) {
    const s = t.states?.[column.states[0]];
    if (s) return s.color;
  }
  return '#8a8f98';
}
