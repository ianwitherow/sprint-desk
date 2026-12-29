// MCP tools for changing work items, attaching files, logging time, and reading pull requests and wiki pages.
import { changeTags, joinTags, sameTags, splitTags } from './tags.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Ado, FINISH_DATE, PRIORITY, REPRO_STEPS, parseWikiUrl } from './ado.js';
import { htmlToText } from './links.js';
import { describeImages, findLocalImages, uploadLocalImages } from './inline-images.js';
import { loadConfig } from './config.js';
import { unifiedDiff } from './diff.js';
import * as timesheet from './timesheet.js';
import { finishState } from '../web/src/lib/workflow.js';

const PENDING_TTL_MS = 30 * 60 * 1000;
const MAX_ATTACH_BYTES = 60 * 1024 * 1024;
const plain = (html) => htmlToText(html || '').replace(/\s+/g, ' ').trim();
const clip = (s, n = 300) => (s.length > n ? `${s.slice(0, n)}...` : s) || '(empty)';
const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
const token = () => randomBytes(4).toString('hex').toUpperCase();
const day = (iso) => (iso ? iso.slice(0, 10) : '');
const localDay = (iso) => new Date(iso).toLocaleDateString('en-CA');

function sweep(map) {
  for (const [t, p] of map) if (Date.now() - p.at > PENDING_TTL_MS) map.delete(t);
}

const HOURS = {
  remainingHours: ['Microsoft.VSTS.Scheduling.RemainingWork', 'Remaining'],
  completedHours: ['Microsoft.VSTS.Scheduling.CompletedWork', 'Completed'],
  originalEstimateHours: ['Microsoft.VSTS.Scheduling.OriginalEstimate', 'Original estimate'],
};
const PARENT_REL = 'System.LinkTypes.Hierarchy-Reverse';
const relId = (url) => Number(String(url).split('/').pop());

/** The state that means finished for a type, as set per type in the dashboard's Settings > Workflow. */
async function finishedState(ado, type) {
  return finishState(loadConfig(), await ado.workItemTypes(), type);
}

/** Works out one item's field changes against its current values. Returns null when nothing would change. */
async function planChange(ado, c, me) {
  const wi = await ado.workItem(c.id);
  const f = wi.fields;
  const fields = {};
  const rows = [];
  const set = (ref, label, before, after, value = after) => {
    fields[ref] = value;
    rows.push({ label, before, after });
  };
  if (c.title !== undefined && c.title.trim() !== f['System.Title']) set('System.Title', 'Title', f['System.Title'], c.title.trim());
  if (c.description !== undefined && c.description !== (f['System.Description'] || '')) {
    set('System.Description', 'Description', clip(plain(f['System.Description'])), clip(plain(c.description), 1200), c.description);
  }
  // Repro Steps (Bugs) is its own field, changed only when asked; never a copy of the description.
  if (c.reproSteps !== undefined && c.reproSteps !== (f[REPRO_STEPS] || '')) {
    if (!(await ado.typeFields(f['System.WorkItemType'])).has(REPRO_STEPS)) throw new Error(`#${c.id}: a ${f['System.WorkItemType']} has no Repro Steps`);
    set(REPRO_STEPS, 'Repro steps', clip(plain(f[REPRO_STEPS])), clip(plain(c.reproSteps), 1200), c.reproSteps);
  }
  let state = c.state?.trim();
  if (state && state.toLowerCase() === 'finished') {
    const type = f['System.WorkItemType'];
    state = await finishedState(ado, type);
    if (!state) throw new Error(`#${c.id}: Sprint Desk's Settings > Workflow has no finished state for a ${type}.`);
  }
  if (state !== undefined && state !== f['System.State']) set('System.State', 'State', f['System.State'], state);
  // Finish Date: the given day (noon UTC keeps it on that date in US time zones), or today when the item is being
  // closed and the field is empty, because some processes refuse to close a Task or Story without one.
  if (c.finishDate !== undefined) {
    const type = f['System.WorkItemType'];
    if (!(await ado.typeFields(type)).has(FINISH_DATE)) throw new Error(`#${c.id}: a ${type} has no Finish Date field`);
    if (day(f[FINISH_DATE]) !== c.finishDate) set(FINISH_DATE, 'Finish date', day(f[FINISH_DATE]) || '(not set)', c.finishDate, `${c.finishDate}T12:00:00Z`);
  } else if (fields['System.State']) {
    const auto = (await ado.finishFields(c.id, fields['System.State'], wi))[FINISH_DATE];
    if (auto) set(FINISH_DATE, 'Finish date', '(not set)', `${localDay(auto)} (today)`, auto);
  }
  if (c.priority !== undefined) {
    const type = f['System.WorkItemType'];
    if (!(await ado.typeFields(type)).has(PRIORITY)) throw new Error(`#${c.id}: a ${type} has no Priority field`);
    if (Number(f[PRIORITY]) !== c.priority) set(PRIORITY, 'Priority', f[PRIORITY] ?? '(not set)', c.priority);
  }
  if (c.assignTo !== undefined) {
    const w = c.assignTo.trim();
    const isMe = w.toLowerCase() === 'me';
    const value = w.toLowerCase() === 'unassigned' ? '' : isMe ? me.uniqueName : w;
    const current = f['System.AssignedTo']?.uniqueName || '';
    if (value.toLowerCase() !== current.toLowerCase()) {
      set('System.AssignedTo', 'Assigned to', f['System.AssignedTo']?.displayName || 'Unassigned', !value ? 'Unassigned' : isMe ? `${me.displayName} (you)` : value, value);
    }
  }
  for (const [arg, [ref, label]] of Object.entries(HOURS)) {
    if (c[arg] === undefined) continue;
    const now = f[ref] ?? null;
    if (Number(now ?? 0) !== c[arg]) set(ref, label, now == null ? '(not set)' : `${now}h`, `${c[arg]}h`, c[arg]);
  }
  // Tags merge with what the item has unless `tags` replaces them all.
  if (c.tags !== undefined || c.addTags?.length || c.removeTags?.length) {
    const now = splitTags(f['System.Tags']);
    const known = await ado.projectTags().catch(() => []);
    const next = changeTags(now, { set: c.tags, add: c.addTags, remove: c.removeTags }, known);
    if (!sameTags(now, next)) set('System.Tags', 'Tags', now.join(', ') || '(none)', next.join(', ') || '(none)', joinTags(next));
  }
  let parent = null;
  let parentProblem = null;
  if (c.parent !== undefined) {
    const rels = wi.relations || [];
    const from = rels.findIndex((r) => r.rel === PARENT_REL);
    const oldId = from >= 0 ? relId(rels[from].url) : null;
    if (oldId !== c.parent) {
      const [oldP, newP] = await ado.summaries([oldId, c.parent].filter(Boolean)).then((list) => [list.find((x) => x.id === oldId), list.find((x) => x.id === c.parent)]);
      if (!newP) throw new Error(`Parent #${c.parent} does not exist`);
      // Only under what the team's backlog allows, as Azure's own backlog does.
      parentProblem = await ado.childTypeProblem(loadConfig().team, newP.type, f['System.WorkItemType']);
      parent = { from: from >= 0 ? from : null, to: c.parent };
      rows.push({ label: 'Parent', before: oldP ? `${oldP.type} #${oldP.id} ${oldP.title}` : '(none)', after: `${newP.type} #${newP.id} ${newP.title}` });
    }
  }
  const comment = c.comment?.trim() || '';
  if (!rows.length && !comment) return null;
  // Local screenshots in the new description or comment, uploaded when the change is applied.
  const images = {
    description: 'System.Description' in fields ? findLocalImages(c.description) : [],
    repro: REPRO_STEPS in fields ? findLocalImages(c.reproSteps) : [],
    comment: findLocalImages(comment),
  };
  let invalid = parentProblem;
  if (rows.length && !invalid) {
    try {
      await ado.updateWorkItem(c.id, fields, { validateOnly: true, parent });
    } catch (e) {
      invalid = e.message;
    }
  }
  return { id: c.id, type: f['System.WorkItemType'], title: f['System.Title'], fields, parent, rows, comment, images, invalid };
}

export function registerExtraTools(server, { run, TYPE_ICON, DASH }) {
  const icon = (t) => TYPE_ICON[t] || '•';
  const pendingUpdates = new Map();
  const pendingAttach = new Map();

  const changeSchema = z.object({
    id: z.number().int(),
    title: z.string().optional(),
    reproSteps: z
      .string()
      .optional()
      .describe('Bugs only: Repro Steps, its own field. Only real steps to reproduce; never a copy of the description. "." when the user wants it cleared but the process requires it'),
    description: z.string().optional().describe('Replaces the whole description. Keep it short. Plain text or simple HTML; read the current one with work_item first when editing part of it. To show a screenshot inline, put <img src="/absolute/path.png"> where it belongs (the source path of a pasted image works); the file is uploaded when the change is applied'),
    state: z
      .string()
      .optional()
      .describe('"finished" to mark the work finished (resolves per type to the team\'s finished state, set in Sprint Desk Settings > Workflow), or a state name the process allows, e.g. "Active"'),
    finishDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe('YYYY-MM-DD the work was finished (Finish Date, on types that have it). When an item is closed without this and its Finish Date is empty, today is filled in'),
    priority: z.number().int().min(1).max(4).optional().describe('1 (most urgent) to 4 (nice to have). Only when the user gives or asks for a priority'),
    assignTo: z.string().optional().describe('"me", "unassigned", or an email address'),
    parent: z.number().int().optional().describe("Move the item under this existing work item. It must be a type the team's backlog takes directly above this item's type; the preview checks it"),
    remainingHours: z.number().min(0).optional(),
    completedHours: z.number().min(0).optional(),
    originalEstimateHours: z.number().min(0).optional(),
    addTags: z.array(z.string()).optional().describe('Tags to add, e.g. ["Monday"]. The item keeps the tags it has'),
    removeTags: z.array(z.string()).optional().describe('Tags to take off (case ignored)'),
    tags: z.array(z.string()).optional().describe('Replaces all of the item\'s tags ([] clears them). Prefer addTags/removeTags'),
    comment: z.string().optional().describe('Adds a discussion comment, short (plain text or simple HTML). To show a screenshot inline, put <img src="/absolute/path.png"> where it belongs (the source path of a pasted image works); the file is uploaded when the change is applied'),
  });

  server.registerTool(
    'update_work_items',
    {
      description:
        'Change existing work items: title, description, state, finish date, priority, assignee, parent, hours (remaining, completed, original estimate), tags (add, remove or replace), and/or add a discussion comment. Several items can change in one call. ALWAYS two steps: the first call (no confirmToken) only previews and validates; show the preview to the user, and call again with the returned confirmToken only after the user confirms. Only use when the user asked for the change.',
      inputSchema: {
        changes: z.array(changeSchema).min(1).max(50),
        confirmToken: z.string().optional().describe('From the preview, after the user confirmed'),
      },
    },
    ({ changes, confirmToken }) =>
      run(async () => {
        const ado = new Ado();
        sweep(pendingUpdates);
        if (confirmToken) {
          const plan = pendingUpdates.get(confirmToken);
          if (!plan) return 'That confirmation has expired or was already used. Call update_work_items again without confirmToken to get a fresh preview.';
          if (plan.items.some((p) => p.invalid)) return 'This preview failed validation, so nothing was changed. Fix the changes and preview again.';
          pendingUpdates.delete(confirmToken);
          const out = [];
          for (const p of plan.items) {
            try {
              if (p.images.description.length) p.fields['System.Description'] = await uploadLocalImages(ado, p.fields['System.Description'], p.images.description);
              if (p.images.repro.length) p.fields[REPRO_STEPS] = await uploadLocalImages(ado, p.fields[REPRO_STEPS], p.images.repro);
              if (p.rows.length) await ado.updateWorkItem(p.id, p.fields, { parent: p.parent });
              if (p.comment) await ado.addComment(p.id, await uploadLocalImages(ado, p.comment, p.images.comment));
              const what = [...p.rows.map((r) => r.label), ...(p.comment ? ['comment added'] : [])];
              out.push(`- ${icon(p.type)} #${p.id} ${p.title}: ${what.join(', ')} - ${DASH}${p.id}`);
            } catch (e) {
              out.push(`- ❌ #${p.id} ${p.title}: failed (${e.message})`);
            }
          }
          return ['## Updated', ...out].join('\n');
        }

        const ids = changes.map((c) => c.id);
        if (new Set(ids).size !== ids.length) throw new Error('Each item may appear only once; combine its changes into one entry');
        const me = await ado.me();
        const items = [];
        const unchanged = [];
        for (const c of changes) {
          const p = await planChange(ado, c, me);
          if (p) items.push(p);
          else unchanged.push(c.id);
        }
        if (!items.length) return `Nothing to change: ${unchanged.map((i) => `#${i}`).join(', ')} already match.`;
        const t = token();
        pendingUpdates.set(t, { at: Date.now(), items });

        const out = [`### Changes to ${items.length} work item${items.length > 1 ? 's' : ''} (preview, nothing changed yet)`, ''];
        for (const p of items) {
          out.push(`**${icon(p.type)} #${p.id} ${p.title}**`, '');
          if (p.rows.length) {
            out.push('| Field | Now | After |', '|---|---|---|');
            for (const r of p.rows) out.push(`| ${r.label} | ${cell(r.before)} | ${cell(r.after)} |`);
            out.push('');
          }
          if (p.comment) out.push(`New comment: "${clip(plain(p.comment), 600)}"`, '');
          const pics = [...p.images.description, ...p.images.repro, ...p.images.comment];
          if (pics.length) out.push(`Inline images (uploaded when applied): ${describeImages(pics)}`, '');
          if (p.invalid) out.push(`❌ Azure DevOps would reject this: ${p.invalid}`, '');
        }
        if (unchanged.length) out.push(`Already as asked, so left alone: ${unchanged.map((i) => `#${i}`).join(', ')}`, '');
        const bad = items.some((p) => p.invalid);
        out.push(bad ? 'Want me to adjust it?' : '✅ Passes Azure DevOps validation (checked without saving)', '', bad ? '' : 'Apply this? Say yes, or tell me what to change.');
        return [
          out.join('\n').trim(),
          `[For Claude, not the user] Show the preview above to the user as-is. Only after they confirm, call update_work_items again with the same changes and confirmToken "${t}" (valid 30 minutes). If they want changes, call update_work_items again without a token for a new preview.`,
        ];
      }),
  );

  server.registerTool(
    'attach_file',
    {
      description:
        'Attach a local file (screenshot, document, export) to a work item. ALWAYS two steps: the first call (no confirmToken) previews; show it to the user and call again with the confirmToken only after they confirm. Use the file path you were given, e.g. a pasted image\'s source path.',
      inputSchema: {
        id: z.number().int(),
        filePath: z.string().describe('Absolute path of the file on this machine'),
        name: z.string().optional().describe('File name to show in Azure DevOps. Defaults to the file\'s own name'),
        comment: z.string().optional().describe('Short note shown with the attachment'),
        confirmToken: z.string().optional(),
      },
    },
    (args) =>
      run(async () => {
        const ado = new Ado();
        sweep(pendingAttach);
        if (args.confirmToken) {
          const plan = pendingAttach.get(args.confirmToken);
          if (!plan) return 'That confirmation has expired or was already used. Call attach_file again without confirmToken to get a fresh preview.';
          pendingAttach.delete(args.confirmToken);
          const buf = fs.readFileSync(plan.filePath);
          if (buf.length !== plan.size) return 'The file changed since the preview, so nothing was attached. Preview again.';
          await ado.uploadAttachment(plan.id, plan.name, buf, plan.comment);
          return `Attached ${plan.name} to ${icon(plan.type)} #${plan.id} ${plan.title}. ${DASH}${plan.id}`;
        }
        const filePath = path.resolve(args.filePath);
        const st = fs.statSync(filePath, { throwIfNoEntry: false });
        if (!st?.isFile()) throw new Error(`No file at ${filePath}`);
        if (st.size > MAX_ATTACH_BYTES) throw new Error(`${path.basename(filePath)} is ${(st.size / 1048576).toFixed(1)} MB; the limit is 60 MB`);
        const [item] = await ado.summaries([args.id]);
        if (!item) throw new Error(`Work item #${args.id} was not found`);
        const name = (args.name || path.basename(filePath)).replace(/[\\/:*?"<>|]/g, '-');
        const t = token();
        pendingAttach.set(t, { at: Date.now(), id: item.id, type: item.type, title: item.title, filePath, name, size: st.size, comment: args.comment || '' });
        const size = st.size > 1048576 ? `${(st.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(st.size / 1024))} KB`;
        return [
          [
            '### Attachment (preview, nothing uploaded yet)',
            '',
            `| | |`,
            `|---|---|`,
            `| Work item | ${icon(item.type)} #${item.id} ${cell(item.title)} |`,
            `| File | ${cell(name)} (${size}) |`,
            ...(args.comment ? [`| Note | ${cell(args.comment)} |`] : []),
            '',
            'Attach it? Say yes, or tell me what to change.',
          ].join('\n'),
          `[For Claude, not the user] Show the preview above to the user as-is. Only after they confirm, call attach_file again with the same id and filePath and confirmToken "${t}" (valid 30 minutes).`,
        ];
      }),
  );

  server.registerTool(
    'log_time',
    {
      description:
        "Log hours on the user's private Desk timesheet (the dashboard's My week), against a work item or a free-text label. Never written to Azure DevOps. Negative hours take time off. Only when the user asks to log time; say what was logged so they can correct it.",
      inputSchema: {
        id: z.number().int().optional().describe('Work item id'),
        label: z.string().optional().describe('Free-text row instead of a work item, e.g. "Team meeting"'),
        hours: z.number().min(-24).max(24),
        date: z.string().optional().describe('YYYY-MM-DD; defaults to today'),
        note: z.string().optional().describe('Short note shown in the Log view'),
      },
    },
    (args) =>
      run(async () => {
        if (loadConfig().timeTracking === false) return 'Time tracking is turned off in Sprint Desk (Settings > Time tracking), so hours can\'t be logged.';
        if (!args.id === !args.label) throw new Error('Give either a work item id or a label');
        if (!args.hours) throw new Error('Hours must not be 0');
        const date = args.date ? new Date(`${args.date}T12:00:00`) : new Date();
        if (Number.isNaN(date.getTime())) throw new Error(`"${args.date}" is not a date (use YYYY-MM-DD)`);
        const week = timesheet.weekOf(date);
        const slot = timesheet.slotOf(date);
        let key;
        let meta;
        let name;
        if (args.id) {
          const [s] = await new Ado().summaries([args.id]);
          if (!s) throw new Error(`Work item #${args.id} was not found`);
          key = `wi:${s.id}`;
          meta = timesheet.itemMeta(s);
          name = `${icon(s.type)} #${s.id} ${s.title}`;
        } else {
          const label = args.label.trim().slice(0, 80);
          key = timesheet.labelKeyFor(label);
          // An existing row keeps the name the user gave it.
          meta = timesheet.getMeta(key) ? undefined : { kind: 'label', label };
          name = `"${label}"`;
        }
        const r = timesheet.adjust({ key, meta, changes: [{ week, slot, delta: args.hours }], source: 'quick' });
        if (args.note && r.entryId) timesheet.setEntryNote(r.entryId, args.note.slice(0, 200));
        const row = timesheet.getWeek(week).rows.find((x) => x.key === key);
        const dayTotal = row?.hours?.[slot];
        const verb = args.hours > 0 ? `Logged ${args.hours}h on` : `Took ${-args.hours}h off`;
        return `${verb} ${name} for ${slot[0].toUpperCase()}${slot.slice(1)} ${timesheet.ymd(date)}.${row ? ` This week on it: ${row.total}h${dayTotal != null ? ` (${dayTotal}h that day)` : ''}.` : ''} It shows in My week and the Log view, where it can be edited or deleted.`;
      }),
  );

  const VOTE = { 10: 'approved', 5: 'approved with suggestions', 0: 'no vote', '-5': 'waiting for author', '-10': 'rejected' };
  const prStatus = (pr) => (pr.isDraft && pr.status === 'active' ? 'draft' : pr.status);
  const branch = (r) => (r || '').replace(/^refs\/heads\//, '');
  const prLink = (pr) => `${pr.repository?.webUrl || ''}/pullrequest/${pr.pullRequestId}`;

  server.registerTool(
    'pull_request',
    {
      description:
        'Read pull requests in Azure Repos, for reviews. Without id: lists pull requests (active by default), filtered by query (title, author, repo or branch). With id: details, reviewers and votes, linked work items, changed files and comment threads. With id and file: the unified diff of that file (file "all" diffs every changed file). Read-only.',
      inputSchema: {
        id: z.union([z.number().int(), z.string()]).optional().describe('Pull request id or a pull request link'),
        query: z.string().optional(),
        status: z.enum(['active', 'completed', 'abandoned', 'all']).optional(),
        file: z.string().optional().describe('Changed file path from the file list, or "all"'),
      },
    },
    (args) =>
      run(async () => {
        const ado = new Ado();
        if (args.id === undefined) {
          const q = (args.query || '').toLowerCase();
          const prs = (await ado.pullRequests({ status: args.status || 'active', top: 200 })).filter(
            (p) => !q || [p.title, p.createdBy?.displayName, p.repository?.name, branch(p.sourceRefName)].some((s) => (s || '').toLowerCase().includes(q)),
          );
          if (!prs.length) return `No ${args.status || 'active'} pull requests${q ? ` matching "${args.query}"` : ''}.`;
          return [
            `${prs.length} ${args.status || 'active'} pull request(s)${q ? ` matching "${args.query}"` : ''}:`,
            ...prs.slice(0, 30).map((p) => `- PR ${p.pullRequestId} [${prStatus(p)}] ${p.title} (${p.repository?.name}: ${branch(p.sourceRefName)} -> ${branch(p.targetRefName)}) by ${p.createdBy?.displayName}, ${day(p.creationDate)}`),
            '',
            'Call pull_request with an id for details and changed files.',
          ].join('\n');
        }

        const id = typeof args.id === 'number' ? args.id : Number(String(args.id).match(/pullrequest\/(\d+)/i)?.[1] || args.id);
        if (!Number.isInteger(id)) throw new Error(`"${args.id}" is not a pull request id or link`);
        const d = await ado.pullRequest(id);
        const { pr } = d;

        if (args.file) {
          const wanted = args.file === 'all' ? d.changes : d.changes.filter((c) => c.path === args.file || c.path.endsWith(`/${args.file.replace(/^\/+/, '')}`));
          if (!wanted.length) return `PR ${id} has no changed file matching "${args.file}". Changed files:\n${d.changes.map((c) => `- ${c.path}`).join('\n')}`;
          const out = [];
          let size = 0;
          for (const c of wanted) {
            if (size > 80000) {
              out.push(`(stopped after ${out.length} files to keep this readable; ask for the rest by file)`);
              break;
            }
            const type = String(c.changeType);
            const [before, after] = await Promise.all([
              type.includes('add') ? null : ado.fileAt(d.repo, c.originalPath || c.path, d.baseCommit),
              type.includes('delete') ? null : ado.fileAt(d.repo, c.path, d.sourceCommit),
            ]);
            let body;
            if (before?.binary || after?.binary) body = '(binary file)';
            else body = unifiedDiff(before?.text || '', after?.text || '') || '(no text changes)';
            const block = `### ${c.path} (${type})${c.originalPath && c.originalPath !== c.path ? ` from ${c.originalPath}` : ''}\n\`\`\`diff\n${body}\n\`\`\``;
            size += block.length;
            out.push(block);
          }
          return out.join('\n\n');
        }

        const out = [];
        out.push(`# PR ${id}: ${pr.title}`);
        out.push(`${prStatus(pr)} | ${pr.repository?.name}: ${branch(pr.sourceRefName)} -> ${branch(pr.targetRefName)} | by ${pr.createdBy?.displayName}, ${day(pr.creationDate)}${pr.closedDate ? ` | closed ${day(pr.closedDate)}` : ''} | ${d.iterations} update(s)`);
        out.push(`Link: ${prLink(pr)}`);
        if (pr.mergeStatus && pr.status === 'active') out.push(`Merge status: ${pr.mergeStatus}`);
        const reviewers = (pr.reviewers || []).map((r) => `${r.displayName}${r.isRequired ? ' (required)' : ''}: ${VOTE[r.vote] || r.vote}`);
        if (reviewers.length) out.push(`Reviewers: ${reviewers.join('; ')}`);
        if (d.workItemIds.length) out.push(`Work items: ${d.workItemIds.map((w) => `#${w}`).join(', ')}`);
        if (pr.description) out.push('', '## Description', pr.description.trim());
        out.push('', `## Changed files (${d.changes.length})`);
        for (const c of d.changes.slice(0, 300)) out.push(`- ${c.path} (${c.changeType})${c.originalPath && c.originalPath !== c.path ? ` from ${c.originalPath}` : ''}`);
        if (d.changes.length > 300) out.push(`- ...and ${d.changes.length - 300} more`);
        if (d.threads.length) {
          const open = d.threads.filter((t) => t.status === 'active' || t.status === 'pending').length;
          const people = new Map();
          for (const u of [pr.createdBy, ...(pr.reviewers || []), ...d.threads.flatMap((t) => (t.comments || []).map((c) => c.author))]) if (u?.id) people.set(u.id.toLowerCase(), u.displayName);
          const names = (text) => text.replace(/@<([0-9a-f-]{36})>/gi, (m, gid) => (people.has(gid.toLowerCase()) ? `@${people.get(gid.toLowerCase())}` : m));
          out.push('', `## Comment threads (${d.threads.length}, ${open} open)`);
          for (const t of d.threads.slice(0, 60)) {
            const where = t.threadContext?.filePath ? `${t.threadContext.filePath}${t.threadContext.rightFileStart ? `:${t.threadContext.rightFileStart.line}` : t.threadContext.leftFileStart ? `:${t.threadContext.leftFileStart.line} (old)` : ''}` : 'general';
            const comments = (t.comments || []).filter((c) => c.commentType !== 'system' && !c.isDeleted);
            out.push(`- [${t.status || 'unknown'}] ${where}`);
            for (const c of comments.slice(0, 6)) out.push(`    ${c.author?.displayName}: ${clip(names((c.content || '').replace(/\s+/g, ' ').trim()), 500)}`);
          }
        }
        out.push('', 'Call pull_request again with this id and a file path (or file "all") for the diff.');
        return out.join('\n');
      }),
  );

  server.registerTool(
    'wiki',
    {
      description:
        "Read the project's Azure DevOps wiki. With query: finds pages by title and content. With page (a wiki link, or a page path like /Guides/Creating a new page): returns that page's markdown. Read-only.",
      inputSchema: {
        query: z.string().optional(),
        page: z.string().optional().describe('Wiki page link or path'),
        wiki: z.string().optional().describe('Wiki name when the project has several and page is a path'),
      },
    },
    (args) =>
      run(async () => {
        const ado = new Ado();
        if (args.page) {
          const ref = /^https?:/i.test(args.page) ? { url: args.page } : null;
          let target = ref && parseWikiUrl(args.page) ? ref : null;
          if (!target) {
            const want = args.page.replace(/\.md$/, '').replace(/-/g, ' ').replace(/\/+$/, '').toLowerCase();
            const pages = (await ado.wikiPages()).filter((p) => !args.wiki || p.wiki.toLowerCase() === args.wiki.toLowerCase());
            const hit = pages.find((p) => p.path.toLowerCase() === want) || pages.find((p) => p.path.toLowerCase().endsWith(want.startsWith('/') ? want : `/${want}`));
            if (!hit) return `No wiki page at "${args.page}". Try wiki with a query to find it.`;
            target = { wiki: hit.wiki, path: hit.path };
          }
          const p = await ado.wikiPage(target);
          const content = p.content.length > 60000 ? `${p.content.slice(0, 60000)}\n\n(page truncated at 60,000 characters)` : p.content;
          const kids = (await ado.wikiPages().catch(() => [])).filter((x) => x.wiki === p.wiki && x.path.startsWith(`${p.path}/`) && !x.path.slice(p.path.length + 1).includes('/'));
          return [`# ${p.path} (${p.wiki})`, p.url ? `Link: ${p.url}` : '', '', content || '(empty page)', ...(kids.length ? ['', '## Subpages', ...kids.map((k) => `- ${k.path}`)] : [])].join('\n');
        }
        if (!args.query) throw new Error('Give a query to search, or a page to read');
        const q = args.query.toLowerCase();
        const team = (loadConfig().team || '').toLowerCase();
        const mine = (p) => (team && p.path.toLowerCase().startsWith(`/${team}/`) ? 0 : 1);
        const byTitle = (await ado.wikiPages())
          .filter((p) => p.path.toLowerCase().includes(q))
          .sort((a, b) => mine(a) - mine(b))
          .slice(0, 15);
        const byContent = (await ado.searchWiki(args.query)).filter((r) => !byTitle.some((t) => t.path.toLowerCase() === (r.path || '').toLowerCase()));
        if (!byTitle.length && !byContent.length) return `No wiki pages match "${args.query}".`;
        const out = [];
        if (byTitle.length) out.push('Pages with matching titles:', ...byTitle.map((p) => `- ${p.path} (${p.wiki})`));
        if (byContent.length) out.push(...(out.length ? [''] : []), 'Pages mentioning it:', ...byContent.slice(0, 10).map((r) => `- ${r.path} (${r.wiki})${r.hits.length ? `: "${clip(r.hits[0], 160)}"` : ''}`));
        out.push('', 'Call wiki with page set to one of these paths to read it.');
        return out.join('\n');
      }),
  );
}
