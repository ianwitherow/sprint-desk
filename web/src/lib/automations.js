// Automations (Settings > Automations): state changes made for you when work moves around the Desk or a timer starts.
// The dashboard and the MCP both use these, so pinning through Claude follows the same rules.
//
// A rule names a state, or STARTED for each type's started state (Settings > Workflow). Rules only change work that
// hasn't been started (its state is in the Not started category, like New or Ready), and only forward: New can go to
// Ready or In Progress, but Ready never goes back to New, and nothing in progress or finished is touched. The one
// exception is taking work out of Up next, which undoes what going into Up next did (see returnedState).
import { startState } from './workflow.js';

/** A rule's target meaning each type's started state. */
export const STARTED = '@started';
/** The "put it back" choice meaning the state it had before it went into Up next. */
export const BEFORE = '@before';

/**
 * The rules as set: a state name, STARTED, or BEFORE (leaveNext only); null when off. The older "Starting a timer
 * starts the work" switch counts as the timer rule until that rule is set here.
 */
export function automations(config) {
  const a = config?.automations || {};
  return {
    timerStart: a.timerStart !== undefined ? a.timerStart || null : config?.timerStartsWork ? STARTED : null,
    intoNow: a.intoNow || null,
    intoNext: a.intoNext || null,
    leaveNext: a.leaveNext || null,
    // When Claude starts work on an item (the MCP's start_work): set its state (a rule like the ones above, off unless
    // set), pin it to Now (on unless turned off), start a timer (off unless turned on). Pinning and the timer still
    // follow intoNow and timerStart, which leave alone work this already started.
    claudeStart: a.claudeStart || null,
    // Finished work (done or removed) comes off Now and Up next. Off unless turned on.
    finishedOff: a.finishedOff === true,
    claudePin: a.claudePin !== false,
    claudeTimer: a.claudeTimer === true,
  };
}

/** What a rule's target means for a type: its started state for STARTED, else the named state if the type has it. */
export function ruleStateFor(config, types, target, type) {
  if (!target || target === BEFORE) return null;
  if (target === STARTED) return startState(config, types, type);
  return types?.[type]?.states?.[target] ? target : null;
}

/** The state `rule` ('timerStart', 'intoNow', 'intoNext' or 'claudeStart') moves the item to, or null when it leaves it alone. */
export function automatedState(config, types, rule, item) {
  const states = types?.[item?.type]?.states;
  const now = states?.[item?.state];
  if (!now || now.category !== 'Proposed') return null;
  const to = ruleStateFor(config, types, automations(config)[rule], item.type);
  if (!to || to === item.state) return null;
  // Within Not started, only onward in the type's own order (New to Ready, never Ready to New).
  if (states[to].category === 'Proposed') {
    const order = Object.keys(states);
    if (order.indexOf(to) < order.indexOf(item.state)) return null;
  }
  return to;
}

/**
 * For work taken out of Up next without going into Now: the state to put it back to, or null. Only when going into
 * Up next moved it (`moved` is what that recorded, { from, to }) and it's still in that state, so anything started or
 * finished since is left alone.
 */
export function returnedState(config, types, item, moved) {
  const back = automations(config).leaveNext;
  if (!back || !moved || !item?.state || item.state !== moved.to) return null;
  const state = back === BEFORE ? moved.from : ruleStateFor(config, types, back, item.type);
  return state && state !== item.state && types?.[item.type]?.states?.[state] ? state : null;
}
