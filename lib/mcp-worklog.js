// MCP tools for what Sprint Desk keeps about work on an item (lib/worklog.js): its saved git branches and its work log.
import { z } from 'zod';
import { Ado } from './ado.js';
import { findBranch, itemWork, logWork, recentEntries, removeBranch, removeEntry, saveBranch, editEntry } from './worklog.js';
import { linkItems, linkedSince, sessionId } from './session-agent.js';

const clock = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const dayKey = (iso) => new Date(iso).toLocaleDateString('en-CA');

function dayName(iso) {
  const k = dayKey(iso);
  if (k === dayKey(new Date())) return 'today';
  if (k === dayKey(new Date(Date.now() - 86400000))) return 'yesterday';
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

/** "today 9:10 AM-12:45 PM" */
export function span(e) {
  const sameDay = dayKey(e.start) === dayKey(e.end);
  return `${dayName(e.start)} ${clock(e.start)}-${sameDay ? '' : `${dayName(e.end)} `}${clock(e.end)}`;
}

const oneLine = (note) => note.split('\n').map((l) => l.trim()).filter(Boolean).join(' / ');
export const entryLine = (e) => `- [${e.id}] ${span(e)}${e.by === 'you' ? ' (written by the user)' : ''}: ${oneLine(e.note)}`;
export const branchText = (b) => (b.label ? `${b.label}: \`${b.name}\`` : `\`${b.name}\``);
export const branchesText = (list) => list.map(branchText).join('; ');

/**
 * Lines for other tools' output about one item: its saved branches and latest log entries. Empty when there are none.
 * `entries`: how many log entries (0 for none).
 */
export function workNotes(id, { entries = 1, indent = '' } = {}) {
  let w;
  try {
    w = itemWork(id);
  } catch {
    return [];
  }
  const out = [];
  if (w.branches.length) out.push(`${indent}saved branches: ${branchesText(w.branches)}`);
  if (entries && w.log.length) {
    const shown = w.log.slice(0, entries);
    if (entries === 1) out.push(`${indent}last logged ${span(shown[0])}: ${oneLine(shown[0].note)}`);
    else out.push(`${indent}work log (newest first${w.log.length > entries ? `, ${entries} of ${w.log.length}` : ''}):`, ...shown.map((e) => `${indent}${entryLine(e)}`));
  }
  return out;
}

/** The item's title and type from Azure DevOps, or {} when it can't be reached (saving doesn't need them). */
async function metaOf(id) {
  try {
    const [item] = await new Ado().summaries([id]);
    return item ? { title: item.title, type: item.type } : {};
  } catch {
    return {};
  }
}

/** Long notes get a nudge to tidy them. */
const LONG_NOTE_LINES = 6;

export function registerWorklogTools(server, { run }) {
  server.registerTool(
    'save_branch',
    {
      description:
        "Save the git branch a work item's work is on, in Sprint Desk (kept in the app, not Azure DevOps), so the user can find it on the item later. Call it as soon as you create or check out a branch or worktree for an item, with the exact name, and again if the branch changes. An item holds one branch per label, e.g. Backend and Frontend when the work spans repos; saving under a label it already has replaces that branch. It shows in the user's feed.",
      inputSchema: {
        id: z.number().int().describe('Work item id'),
        branch: z.string().describe('The exact branch name, e.g. feature/1234-export-fix'),
        label: z
          .string()
          .optional()
          .describe("Which part of the work it's for when the item spans repos, e.g. Backend or Frontend. Reuse the item's existing label for the same repo (the result lists them). Leave it out for work in one repo."),
        created: z.boolean().optional().describe('True when you just created the branch, rather than checking out one that existed'),
        remove: z.boolean().optional().describe('Forget this branch instead (deleted, or saved by mistake)'),
      },
    },
    ({ id, branch, label, created, remove }) =>
      run(async () => {
        if (remove) {
          const r = removeBranch(id, { name: branch, label });
          return `${r.removed ? `Removed \`${branch}\` from #${id}.` : `#${id} had no saved branch \`${branch}\`${label ? ` under ${label}` : ''}.`} Saved now: ${r.branches.length ? branchesText(r.branches) : 'none'}.`;
        }
        // Saved even when Azure DevOps can't be reached; the title is only for the feed and listings.
        const meta = await metaOf(id);
        const r = saveBranch(id, { name: branch, label, by: 'claude', session: sessionId(), created: !!created, ...meta });
        linkItems([{ id, title: meta.title || r.title }], { how: 'linked' });
        const what = r.unchanged ? 'was already saved' : r.previous ? `replaced \`${r.previous}\`${label ? ` under ${label}` : ''}` : 'saved';
        return `\`${branch}\` ${what} on #${id}${r.title ? ` "${r.title}"` : ''}. Its branches: ${branchesText(r.branches)}.`;
      }),
  );

  server.registerTool(
    'log_work',
    {
      description:
        "Keep a work item's log in Sprint Desk (kept in the app, not Azure DevOps): when it was worked on and what was done, so the user can look back later. It shows on the item and in the user's feed. While working on an item, call it at meaningful points: a piece done or committed, a decision made, stopping for now; not for lookups or reading. Keep the log tidy: by default a note continues the item's entry from earlier today (its end moves to now and the note is added as a line), so a day's work stays one entry. Set separate only for clearly different work. Notes are short plain lines on what changed and where it stands, without times or ids. When an entry's note gets long or repetitive, rewrite it whole with entry and note. Fix times with start and end. Not for hours: that's log_time.",
      inputSchema: {
        id: z.number().int().describe('Work item id'),
        note: z.string().optional().describe('One short line on what was done. Continuing an entry adds it as a line; with entry, it replaces the whole note'),
        entry: z.string().optional().describe("An entry's id (from an earlier result or work_log), to edit or remove that entry"),
        start: z
          .string()
          .optional()
          .describe("When the work began: HH:MM (local time, on today or the entry's day) or an ISO date-time. A new entry starts when this session began on the item today, else now"),
        end: z.string().optional().describe('When it ended, in the same forms. Defaults to now'),
        separate: z.boolean().optional().describe("Start a new entry instead of continuing today's"),
        remove: z.boolean().optional().describe('Delete the entry given by entry'),
      },
    },
    ({ id, note, entry, start, end, separate, remove }) =>
      run(async () => {
        if (remove) {
          if (!entry) return 'Say which entry to remove (its id, from work_log).';
          const r = removeEntry(id, entry);
          return `Removed entry ${entry} (${span(r.removed)}) from #${id}'s log.`;
        }
        let r;
        if (entry) {
          r = editEntry(id, entry, { note, start, end });
        } else {
          if (!note?.trim()) return 'Write a note: one short line on what was done.';
          const meta = await metaOf(id);
          r = logWork(id, { note, start, end, separate: !!separate, by: 'claude', session: sessionId(), began: linkedSince(id), ...meta });
          linkItems([{ id, title: meta.title || r.title }], { how: 'linked' });
        }
        const e = r.entry;
        const verb = entry ? 'Updated' : r.continued ? 'Continued' : 'Started';
        const lines = e.note.split('\n');
        const out = [`${verb} entry ${e.id} on #${id}${r.title ? ` "${r.title}"` : ''} (${span(e)}). Its note:`, e.note];
        if (lines.length > LONG_NOTE_LINES) out.push(`(${lines.length} lines: rewrite it shorter with entry "${e.id}" and a whole note when it suits.)`);
        return out.join('\n');
      }),
  );

  server.registerTool(
    'work_log',
    {
      description:
        "Sprint Desk's own record of work on items (kept in the app): saved branches and log entries with times. Pass id for one item's branches and whole log; branch to find which item a branch belongs to (e.g. the current git branch, when resuming); or neither for everything logged recently across items, by day.",
      inputSchema: {
        id: z.number().int().optional().describe('Work item id'),
        branch: z.string().optional().describe('A branch name, or part of one'),
        days: z.number().int().optional().describe('With neither: how many days back (default 7)'),
      },
    },
    ({ id, branch, days }) =>
      run(async () => {
        if (id) {
          const w = itemWork(id);
          if (!w.branches.length && !w.log.length) return `Nothing saved for #${id} yet: no branches, no log entries.`;
          const out = [`# #${id}${w.title ? ` ${w.title}` : ''}`];
          out.push(w.branches.length ? `Saved branches: ${branchesText(w.branches)}` : 'No saved branches.');
          out.push('', w.log.length ? `## Log (newest first)\n${w.log.map(entryLine).join('\n')}` : 'No log entries.');
          return out.join('\n');
        }
        if (branch) {
          const hits = findBranch(branch);
          if (!hits.length) return `No item has a saved branch matching "${branch}". Branch names often hold the item id; try find_work or work_item with it.`;
          return hits.map((h) => `- #${h.id}${h.title ? ` ${h.title}` : ''}: ${branchText(h.branch)}${h.exact ? '' : ' (partial match)'}`).join('\n');
        }
        const list = recentEntries({ days: days || 7 });
        if (!list.length) return `Nothing logged in the last ${days || 7} days.`;
        const byDay = new Map();
        for (const x of list) {
          const k = dayName(x.entry.end);
          if (!byDay.has(k)) byDay.set(k, []);
          byDay.get(k).push(x);
        }
        const out = [];
        for (const [d, xs] of byDay) {
          out.push(`## ${d}`);
          for (const x of xs) out.push(`- #${x.id}${x.title ? ` ${x.title}` : ''} [${x.entry.id}] ${clock(x.entry.start)}-${clock(x.entry.end)}${x.entry.by === 'you' ? ' (by the user)' : ''}: ${oneLine(x.entry.note)}`);
          out.push('');
        }
        return out.join('\n').trim();
      }),
  );
}
