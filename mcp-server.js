import { cleanTags, joinTags, spellLike } from './lib/tags.js';
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CACHE_DIR, loadConfig } from './lib/config.js';
import { describeImages, findLocalImages, uploadLocalImages } from './lib/inline-images.js';
import { MAX_IMAGE_BYTES, describeImage, itemImages, loadImage } from './lib/item-images.js';
import { Ado, PRIORITY, branchName } from './lib/ado.js';
import { htmlToText } from './lib/links.js';
import { randomBytes } from 'node:crypto';
import { registerExtraTools } from './lib/mcp-extra.js';
import { branchesText, entryLine, registerWorklogTools, span, workNotes } from './lib/mcp-worklog.js';
import { itemWork, recentEntries, saveBranch } from './lib/worklog.js';
import { loadFocus, pinItem, unpinItem } from './lib/focus.js';
import { automatedState, automations, returnedState } from './web/src/lib/automations.js';
import * as timesheet from './lib/timesheet.js';
import { currentLinks, linkItems, sessionAvailable, sessionId, unlinkItems } from './lib/session-agent.js';

const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.json', '.xml', '.sql', '.yml', '.yaml', '.html', '.log', '.cs', '.js', '.ts']);
const MAX_INLINE = 200 * 1024;

const CFG = loadConfig();
// Links in tool output point at the dashboard; setup records where it runs.
const DASH_BASE = (CFG.dashboardUrl || `http://sprint.localhost:${CFG.port || 5179}`).replace(/\/+$/, '');
const DASH = `${DASH_BASE}/#item=`;
// Some processes require a category field on new tasks; config names the field and its values.
const CATEGORY = CFG.taskCategoryField && CFG.taskCategories?.length ? { field: CFG.taskCategoryField, values: CFG.taskCategories } : null;

const INSTRUCTIONS = `Azure DevOps work tracking for org ${CFG.org || '(not set up yet)'}, project ${CFG.project || '(not set up yet)'}${CFG.team ? ` (the user's team is ${CFG.team})` : ''}.
- When the user names a feature or topic ("checkout page", "billing export", "login page"), call work_status with that text as the query. It finds the topmost matching Feature/Epic and returns the whole hierarchy across all sprints: progress, outstanding work by person, recently finished items, pull requests, branches, Drive files still missing, and recent discussion. Use it before answering "where are we" or "what's left".
- If work_status reports several candidate roots, or the name is ambiguous, call find_work to see all matches and their parent paths, then call work_status with the right id.
- Before creating, naming or suggesting a git branch for a work item, call branch_name and follow what it returns. Reuse an existing branch for the item when there is one (including one saved in Sprint Desk). Say which name you chose and why in one line.
- For full requirements of a specific item (description, acceptance criteria, comments), call work_item. Requirements may live in Google Drive links, which cannot be fetched directly. If a link shows ATTACHED, read it with get_attachment. Pictures in the text show as [image N]: call get_image to see one when it matters (a bug's screenshot, a mockup). If it shows NOT ATTACHED and the file matters for what you are doing (requirements, a template or spec you need), ask the user to attach it, naming the file and giving the dashboard link ${DASH}<id>; don't ask about files that aren't relevant to the task.
- The user pins what they are actively working on in the dashboard (a "Now" lane, plus "Next" for what is queued). When they say "let's continue", "what was I doing", "what am I working on", or ask for a standup or status update, call my_focus first and start from those items.
- The user logs hours per work item in the dashboard's "My week" timesheet. For the weekly hours report ("write my weekly summary", "how many hours on X"), call timesheet; it returns the ready-to-paste summary.
- When this session starts implementing a work item (creating or checking out its branch or a worktree for it, or the user saying "start on #1234"), call start_work with its id. It links the session and does what the user set up for this in the dashboard: pin the item to Now, start a timer, move its state. Say in one line what it reports.
- Sprint Desk keeps its own record of work on each item (in the app, not Azure DevOps), and the user relies on it to find branches and see what was done when. Keep it current without being asked: as soon as you create or check out a branch or worktree for an item, call save_branch with its exact name (with a label like Backend or Frontend when the work spans repos). While working on an item, call log_work at meaningful points (a piece done or committed, a decision, stopping for now) with one short line; it continues today's entry rather than adding new ones, so the log stays tidy. Don't log lookups. work_log reads it all back: an item's branches and log, which item a branch belongs to, or what was done recently.
- For other work on specific items, such as planning, reviewing requirements, investigating or reviewing code ("start planning #1234"), call link_session once with those ids and a short note of what the session is doing. The dashboard then shows this session on those items so the user can find and resume it. Looking items up records a weaker link on its own; only call link_session for actual work, and again if the focus moves to different items.
- The user's Desk is their Now/Next lanes in the dashboard. pin_item adds an item (it may be outside the sprint). For requests like "add the most recent relevant checkout item to my Desk", use find_work, pick the best open item (prefer the most recently changed), pin it, and say which one you picked and why so the user can correct you.
- Never create work items unless the user explicitly asked you to create them. If they describe work that might already exist, search with find_work first and ask whether to use an existing item. create_work_items always returns a preview first: show that preview to the user exactly as returned, and only call it again with the confirmToken after the user confirms. ${CATEGORY ? `Pick taskCategory deliberately (${CATEGORY.values.slice(0, 3).join('; ')}...). ` : ''}New items default to the team backlog; after creating, offer to move them into the current sprint with move_to_sprint.
- To change existing items (title, description, state, assignee, parent, hours, tags, or add a comment), use update_work_items only when the user asked for that change; several items can go in one call. To mark work finished, pass state "finished" rather than picking a completed state yourself: the team sets which state that is per type in Settings > Workflow. attach_file adds a local file (e.g. a pasted screenshot) to an item. Both preview first: show the preview as returned and confirm before applying. When the user shares screenshots for a new or existing item, offer to attach them.
- Keep what you write on work items short and sweet: a sentence or two on what's wrong or wanted (and why, if it isn't obvious), then a few acceptance criteria bullets. Just enough for someone to pick it up; no background they don't need, no restating the title, and at most one line on a likely cause. The same goes for comments.
- To show a screenshot inside a description or comment, put <img src="/absolute/path.png"> where it belongs (a pasted image's source path works). The file is uploaded when the change is applied and shows inline, as when pasting into Azure DevOps. Use attach_file for files that aren't meant to be read inline.
- log_time logs hours on the user's private Desk timesheet when they ask ("log 2h on the scaffold review").
- For code reviews, pull_request lists pull requests, shows one's details, files and comment threads, and returns file diffs. It is read-only: the user posts review comments themselves.
- wiki searches and reads the project's Azure DevOps wiki, e.g. team how-to pages and standards.
- sprint_items shows the current sprint; recent_pushes shows who pushed what recently.`;

const server = new McpServer({ name: 'sprint-desk', version: '1.1.0' }, { instructions: INSTRUCTIONS });

const text = (s) => ({ content: [{ type: 'text', text: s }] });

/** Searches the user's team's area paths first; widens to the whole project only when nothing matches there. */
async function findScoped(ado, query, top) {
  const team = loadConfig().team;
  const scoped = await ado.findWork(query, top, { team });
  if (scoped.matches.length || !team) return { ...scoped, widened: false };
  return { ...(await ado.findWork(query, top)), widened: true };
}
const WIDENED = (team) => `(Nothing matched in ${team}'s areas, so these are from the whole project.)`;

async function run(fn) {
  try {
    const r = await fn();
    // Tools may return several text blocks, e.g. a user-facing preview plus a note meant only for Claude.
    return Array.isArray(r) ? { content: r.map((t) => ({ type: 'text', text: t })) } : text(r);
  } catch (e) {
    return { ...text(`Error: ${e.message}`), isError: true };
  }
}

function line(i) {
  const who = i.assignedTo ? i.assignedTo.displayName : 'Unassigned';
  const ctx = i.inSprint === false ? ' [context - not in sprint]' : '';
  const links = i.driveLinks?.length
    ? ` [drive links: ${i.driveLinks.filter((l) => l.attachments.length).length}/${i.driveLinks.length} attached]`
    : '';
  const tags = i.tags?.length ? ` [tags: ${i.tags.join(', ')}]` : '';
  return `#${i.id} ${i.type} (${i.state}, ${who}) ${i.title}${ctx}${links}${tags}`;
}

function renderTree(items) {
  const byParent = new Map();
  for (const i of items) {
    const k = i.parentId ?? 0;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(i);
  }
  for (const list of byParent.values()) list.sort((a, b) => (a.order ?? 1e15) - (b.order ?? 1e15) || a.id - b.id);
  const out = [];
  const walk = (pid, depth) => {
    for (const i of byParent.get(pid) || []) {
      out.push(`${'  '.repeat(depth)}- ${line(i)}`);
      walk(i.id, depth + 1);
    }
  };
  walk(0, 0);
  return out.join('\n');
}

server.registerTool(
  'sprint_items',
  {
    description:
      'List work items in a sprint as a parent/child tree. Ancestors that are not themselves in the sprint are included and marked [context] so you know what each item belongs to.',
    inputSchema: {
      iteration: z.string().optional().describe('"current" (default), "previous", "next", or an iteration name/path'),
      team: z.string().optional().describe('Team name; defaults to the team chosen in the dashboard'),
      assignedToMe: z.boolean().optional().describe('Only items assigned to the PAT owner (plus their ancestors)'),
    },
  },
  ({ iteration, team, assignedToMe }) =>
    run(async () => {
      const ado = new Ado();
      let { iteration: it, items } = await ado.sprint(team, iteration);
      if (assignedToMe) {
        const me = await ado.me();
        const byId = new Map(items.map((i) => [i.id, i]));
        const keep = new Set();
        for (const i of items) {
          if (i.inSprint && i.assignedTo && (i.assignedTo.id === me.id || i.assignedTo.uniqueName === me.uniqueName)) {
            for (let cur = i; cur && !keep.has(cur.id); cur = byId.get(cur.parentId)) keep.add(cur.id);
          }
        }
        items = items.filter((i) => keep.has(i.id));
      }
      const dates = it.startDate ? ` (${it.startDate.slice(0, 10)} to ${it.finishDate?.slice(0, 10)})` : '';
      return `Sprint: ${it.name}${dates}\nPath: ${it.path}\n\n${renderTree(items) || '(no items)'}`;
    }),
);

server.registerTool(
  'work_item',
  {
    description:
      'Get a work item\'s full requirements: description, acceptance criteria, repro steps, comments, parent chain, children, attachments, and Google Drive links. Drive links cannot be fetched directly; if a link shows an attached copy, read it with get_attachment.',
    inputSchema: { id: z.number().int().describe('Work item id') },
  },
  ({ id }) =>
    run(async () => {
      const ado = new Ado();
      const d = await ado.detail(id);
      linkItems([{ id: d.id, title: d.title }], { how: 'viewed' });
      const cfg = loadConfig();
      const saved = itemWork(d.id);
      const parts = [];
      parts.push(`# #${d.id} ${d.title}`);
      parts.push(
        [
          `Type: ${d.type}`,
          `State: ${d.state}`,
          `Assigned: ${d.assignedTo?.displayName || 'Unassigned'}`,
          `Iteration: ${d.iterationPath}`,
          `Area: ${d.areaPath}`,
          // Only for teams that use it (Settings > Board); otherwise it's a default nobody set.
          cfg.usePriority && d.priority != null ? `Priority: ${d.priority}` : null,
          d.tags.length ? `Tags: ${d.tags.join(', ')}` : null,
          cfg.useStoryPoints && d.effort != null ? `Story points: ${d.effort}` : null,
          d.remainingWork != null ? `Remaining: ${d.remainingWork}h` : null,
          `URL: ${d.url}`,
          saved.branches.length
            ? `Saved branches (Sprint Desk): ${branchesText(saved.branches)}`
            : `Suggested branch: ${branchName(cfg, d)} (call branch_name before creating one, then save_branch)`,
        ]
          .filter(Boolean)
          .join('\n'),
      );
      if (d.ancestors.length) {
        parts.push('## Parent chain\n' + d.ancestors.map((a, i) => `${'  '.repeat(i)}- ${line(a)}`).join('\n'));
      }
      // Pictures are [image N] here (get_image shows one), never their data: URIs.
      const images = itemImages(d);
      const asText = (html) => htmlToText(html, { image: (src) => `[image ${images.numberOf(src) ?? '?'}]` });
      if (d.description) parts.push('## Description\n' + asText(d.description));
      if (d.acceptanceCriteria) parts.push('## Acceptance Criteria\n' + asText(d.acceptanceCriteria));
      if (d.reproSteps) parts.push('## Repro Steps\n' + asText(d.reproSteps));
      if (d.children.length) parts.push('## Children\n' + d.children.map((c) => `- ${line(c)}`).join('\n'));
      if (d.driveLinks.length) {
        parts.push(
          '## Google Drive links\n' +
            d.driveLinks
              .map((l) => {
                const status = l.attachments.length
                  ? `ATTACHED as ${l.attachments.map((a) => `"${a.name}"`).join(', ')} - use get_attachment`
                  : `NOT ATTACHED - if you need it, ask the user to attach it at ${DASH}${d.id}`;
                return `- ${l.label || l.kind} (${l.url}) [found in ${l.sources.join(', ')}]: ${status}`;
              })
              .join('\n'),
        );
      }
      const other = d.attachments.filter((a) => !a.driveFileId);
      if (other.length) parts.push('## Other attachments\n' + other.map((a) => `- ${a.name}`).join('\n'));
      if (d.related.length) parts.push('## Links\n' + d.related.map((r) => `- ${r.rel}: ${r.url}`).join('\n'));
      if (saved.log.length) {
        const older = saved.log.length > 5 ? `\n(${saved.log.length - 5} older: work_log with id ${d.id})` : '';
        parts.push(`## Work log (Sprint Desk, newest first)\n${saved.log.slice(0, 5).map(entryLine).join('\n')}${older}`);
      }
      if (d.comments.length) {
        parts.push(
          '## Comments (newest first)\n' +
            d.comments.map((c) => `### ${c.author} - ${c.date?.slice(0, 10)}\n${asText(c.html)}`).join('\n\n'),
        );
      }
      if (images.list.length) {
        parts.push(
          `## Images\nTo see one, call get_image with workItemId ${d.id} and its number.\n` + images.list.map((i) => `${i.n}. ${i.where} (${describeImage(i.src)})`).join('\n'),
        );
      }
      return parts.join('\n\n');
    }),
);

/**
 * The repos branch_name lists branches from: the one asked for, else the default repo setting, which may name several
 * ("a|b") or the favorites. "All repos" lists none (too many to be useful).
 */
function branchRepos(repo, cfg) {
  const key = (repo || cfg.defaultRepo || '').trim();
  if (!key || key === '*') return [];
  if (key === '*favorites') return (cfg.favoriteRepos || []).slice(0, 6);
  return key.split('|').map((n) => n.trim()).filter(Boolean);
}

server.registerTool(
  'branch_name',
  {
    description:
      "Everything needed to name a git branch for a work item: the name from the user's Sprint Desk format and folder rules, the item's parent chain, existing branches that already mention the item, the user's branch guidelines and linked wiki page, and current branch names in the repo as examples of the team's convention.",
    inputSchema: {
      id: z.number().int().describe('Work item id'),
      repo: z.string().optional().describe("Repository name (defaults to the user's default repo)"),
    },
  },
  ({ id, repo }) =>
    run(async () => {
      const ado = new Ado();
      const cfg = loadConfig();
      const repoNames = branchRepos(repo, cfg);
      const [d, lists, wiki] = await Promise.all([
        ado.detail(id),
        Promise.all(repoNames.map((name) => ado.branches(name).then((branches) => ({ name, branches }), (e) => ({ name, error: e.message })))),
        cfg.branchWiki ? ado.wikiPage(cfg.branchWiki).catch((e) => ({ error: e.message })) : null,
      ]);
      linkItems([{ id: d.id, title: d.title }], { how: 'viewed' });
      const parts = [`# Branch for #${d.id} ${d.title}`];
      const saved = itemWork(d.id).branches;
      if (saved.length) parts.push(`## Saved in Sprint Desk\n${saved.map((b) => `- ${b.label ? `${b.label}: ` : ''}\`${b.name}\``).join('\n')}\nThe work is already on ${saved.length === 1 ? 'this branch' : 'these branches'}: use ${saved.length === 1 ? 'it' : 'them'} unless the user wants a new one.`);
      const rules = (cfg.branchRules || []).map((r) => `\`${r.pattern}\` -> \`${r.folder}\``);
      parts.push(
        [
          `Sprint Desk suggests: \`${branchName(cfg, d)}\``,
          `Format: \`${cfg.branchFormat}\` (words joined with ${cfg.branchSeparator === '_' ? 'underscores' : 'dashes'}, ${cfg.branchCase === 'keep' ? 'title casing kept' : 'lowercase'})`,
          /\{folder\}/i.test(cfg.branchFormat || '')
            ? `Folder rules: ${rules.length ? rules.join('; ') : 'none'}; fallback folder: ${cfg.branchFolder ? `\`${cfg.branchFolder}\`` : 'none (folder left out)'}`
            : null,
          `Type: ${d.type}`,
          d.ancestors.length ? `Parent chain: ${d.ancestors.map((a) => `${a.type} #${a.id} ${a.title}`).join(' > ')}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
      );
      if (!repoNames.length) parts.push('No repository to list branches from: the default repo is "all repos". Pass repo to see its branches.');
      // Fewer examples each when there are several repos, so the list stays readable.
      const perRepo = Math.max(20, Math.floor(60 / Math.max(1, lists.length)));
      for (const { name, branches, error } of lists) {
        if (error) {
          parts.push(`Could not list branches in ${name}: ${error}`);
          continue;
        }
        const mine = branches.filter((b) => b.includes(String(d.id)));
        parts.push(
          mine.length
            ? `## Existing branches for #${d.id} in ${name}\n${mine.map((b) => `- ${b}`).join('\n')}\nReuse one of these unless the user wants a new branch.`
            : `No branch in ${name} mentions #${d.id} yet.`,
        );
        const examples = branches.filter((b) => b.includes('/') && !mine.includes(b)).slice(-perRepo);
        if (examples.length) parts.push(`## Current branches in ${name} (the team's actual convention)\n${examples.map((b) => `- ${b}`).join('\n')}`);
      }
      if (cfg.branchGuidelines?.trim()) parts.push(`## The user's branch guidelines (these take priority)\n${cfg.branchGuidelines.trim()}`);
      if (wiki?.error) parts.push(`Could not read the linked wiki page: ${wiki.error}`);
      else if (wiki) {
        const body = wiki.content.length > 6000 ? wiki.content.slice(0, 6000) + '\n...(truncated)' : wiki.content;
        parts.push(`## Wiki: ${wiki.path}\n${wiki.url}\n\n${body}`);
      }
      parts.push(
        "When these disagree, follow the user's guidelines first, then the team's current branches, then the wiki. Sprint Desk's suggestion is a mechanical starting point, not a rule.",
      );
      parts.push(`When you create or check out this branch (or a worktree for it) to start working on #${d.id}, call start_work with id ${d.id} and the branch name, which saves it in Sprint Desk (or call save_branch).`);
      return parts.join('\n\n');
    }),
);

server.registerTool(
  'get_image',
  {
    description:
      "See a picture from a work item's description, acceptance criteria, repro steps or comments: work_item shows them as [image N]. Returns the image (and saves a copy, whose path it gives). Fetch one when it matters to the task, such as a screenshot of a bug or a mockup.",
    inputSchema: {
      workItemId: z.number().int(),
      image: z.number().int().describe('N, from [image N] in work_item'),
    },
  },
  async ({ workItemId, image }) => {
    try {
      const ado = new Ado();
      const d = await ado.detail(workItemId);
      const { list } = itemImages(d);
      const img = list.find((i) => i.n === image);
      if (!img) return text(list.length ? `#${workItemId} has ${list.length} image${list.length === 1 ? '' : 's'} (1-${list.length}).` : `#${workItemId} has no images.`);
      const { buffer, mime, name } = await loadImage(ado, img.src, image);
      const dir = path.join(CACHE_DIR, 'images', String(workItemId));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      fs.writeFileSync(file, buffer);
      const note = `Image ${image} of #${workItemId}, from ${img.where}. Saved to: ${file}`;
      // SVGs and very large pictures go back as the saved file, to open with the Read tool.
      if (mime === 'image/svg+xml' || buffer.length > MAX_IMAGE_BYTES) return text(`${note}\n\nIt's too large (or not a picture format) to return here; read the saved file instead.`);
      return { content: [{ type: 'text', text: note }, { type: 'image', data: buffer.toString('base64'), mimeType: mime }] };
    } catch (e) {
      return { ...text(`Error: ${e.message}`), isError: true };
    }
  },
);

server.registerTool(
  'get_attachment',
  {
    description:
      'Download a work item attachment (including attached copies of Google Drive files) to a local cache and return its path. Small text files are returned inline. Use the Read tool on the returned path for PDFs, images, and other files.',
    inputSchema: {
      workItemId: z.number().int(),
      name: z.string().optional().describe('Attachment file name (case-insensitive, partial match ok)'),
      driveUrl: z.string().optional().describe('The Google Drive link whose attached copy you want'),
    },
  },
  ({ workItemId, name, driveUrl }) =>
    run(async () => {
      const ado = new Ado();
      const d = await ado.detail(workItemId);
      linkItems([{ id: d.id, title: d.title }], { how: 'viewed' });
      let matches = d.attachments;
      if (driveUrl) {
        const link = d.driveLinks.find((l) => l.url === driveUrl || driveUrl.includes(l.fileId));
        if (!link) return `No Drive link matching ${driveUrl} on #${workItemId}.`;
        matches = link.attachments;
        if (!matches.length) return `The Drive link is not attached yet. Ask the user to attach it from the dashboard (work item #${workItemId}).`;
      }
      if (name) matches = matches.filter((a) => a.name.toLowerCase().includes(name.toLowerCase()));
      if (!matches.length) {
        return `No matching attachment. Attachments on #${workItemId}: ${d.attachments.map((a) => a.name).join(', ') || '(none)'}`;
      }
      const results = [];
      for (const a of matches) {
        const { buffer } = await ado.downloadAttachment(a.url);
        const dir = path.join(CACHE_DIR, 'attachments', String(workItemId));
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, path.basename(a.name).replace(/[<>:"|?*]/g, '_'));
        fs.writeFileSync(file, buffer);
        const ext = path.extname(file).toLowerCase();
        if (TEXT_EXT.has(ext) && buffer.length <= MAX_INLINE) {
          results.push(`File: ${file}\n\n${buffer.toString('utf8')}`);
        } else {
          results.push(`Saved ${a.name} (${buffer.length} bytes) to: ${file}`);
        }
      }
      return results.join('\n\n---\n\n');
    }),
);

server.registerTool(
  'search_work_items',
  {
    description: "Search work items by id, title text, or description words, and/or by tag, in the user's team's areas first.",
    inputSchema: {
      query: z.string().optional().describe('Id, title text or description words. Can be left out when tag is given'),
      tag: z.string().optional().describe('Only items with this tag, e.g. "Monday"'),
      top: z.number().int().optional(),
    },
  },
  ({ query, tag, top }) =>
    run(async () => {
      const ado = new Ado();
      const team = loadConfig().team;
      let items = await ado.search(query, top || 25, { team, tag });
      let note = '';
      if (!items.length && team) {
        items = await ado.search(query, top || 25, { tag });
        if (items.length) note = WIDENED(team) + '\n';
      }
      return items.length ? note + items.map((i) => `- ${line(i)}`).join('\n') : 'No matches.';
    }),
);

server.registerTool(
  'recent_pushes',
  {
    description: 'Recent pushes (any branch) to a repository, with who pushed, the branch, and the commits.',
    inputSchema: {
      repo: z.string().optional().describe('Repository name, or "*" for all recently active repos; defaults to the dashboard default'),
      top: z.number().int().optional(),
    },
  },
  ({ repo, top }) =>
    run(async () => {
      const { repo: r, pushes } = await new Ado().pushes(repo, top || 20);
      const out = [`Repository: ${r.name}`];
      for (const p of pushes) {
        const refs = p.refs.map((x) => `${x.name}${x.created ? ' (new)' : ''}${x.deleted ? ' (deleted)' : ''}`).join(', ');
        out.push(`\n${p.date.slice(0, 16).replace('T', ' ')} ${p.pushedBy.displayName} -> ${refs}`);
        for (const c of p.commits) out.push(`  ${c.id.slice(0, 8)} ${c.message.split('\n')[0]}`);
        const m = p.movement;
        if (m?.kind === 'created') out.push(`  (new branch at ${m.head.id.slice(0, 8)} ${m.head.message.split('\n')[0]})`);
        else if (m && m.kind !== 'same') {
          out.push(`  (no new commits: branch moved +${m.ahead}/-${m.behind}, ${m.files} file${m.files === 1 ? '' : 's'}; now includes:)`);
          for (const c of m.commits.slice(0, 10)) out.push(`    ${c.id.slice(0, 8)} ${c.message.split('\n')[0]}`);
        }
      }
      return out.join('\n');
    }),
);

const day = (iso) => (iso ? iso.slice(0, 10) : '');
const who = (i) => i.assignedTo?.displayName || 'Unassigned';
const iterName = (p) => (p || '').split('\\').pop();

function pathText(path) {
  return path.map((a) => `${a.type} #${a.id} ${a.title}`).join(' > ');
}

server.registerTool(
  'find_work',
  {
    description:
      `Search work items by title in the user's team's areas (any sprint, any state except Removed; falls back to description words, then to the whole project). Returns the topmost matches ("roots") and every match with its parent path. Use it to resolve a feature or topic name to work item ids.`,
    inputSchema: {
      query: z.string().describe('Text to look for, e.g. "checkout page", or a work item id'),
      top: z.number().int().optional().describe('Max matches (default 60)'),
    },
  },
  ({ query, top }) =>
    run(async () => {
      const { matches, roots, widened } = await findScoped(new Ado(), query, top || 60);
      if (!matches.length) return `No work items match "${query}".`;
      const out = [`${matches.length} match(es) for "${query}". Topmost matches (call work_status on one of these):`];
      if (widened) out.unshift(WIDENED(loadConfig().team));
      for (const r of roots.slice(0, 15)) {
        out.push(`- ${r.type} #${r.id} "${r.title}" (${r.state}, ${who(r)}, ${iterName(r.iterationPath)})${r.path.length ? `\n    under: ${pathText(r.path)}` : ''}`);
      }
      const rest = matches.filter((m) => !roots.includes(m));
      if (rest.length) {
        out.push('', 'Other matches (descendants of the items above):');
        for (const m of rest.slice(0, 40)) out.push(`- ${m.type} #${m.id} "${m.title}" (${m.state}, ${who(m)})`);
      }
      return out.join('\n');
    }),
);

function renderStatus(s) {
  const { root, ancestors, items, prs, branches, commitLinks, comments } = s;
  const live = items.filter((i) => i.category !== 'removed');
  const count = (c) => live.filter((i) => i.category === c).length;
  const kids = new Map();
  for (const i of live) {
    if (i.id === root.id) continue;
    if (!kids.has(i.parentId)) kids.set(i.parentId, []);
    kids.get(i.parentId).push(i);
  }
  for (const l of kids.values()) l.sort((a, b) => (a.order ?? 1e15) - (b.order ?? 1e15) || a.id - b.id);

  const out = [];
  out.push(`# ${root.type} #${root.id}: ${root.title}`);
  out.push(`State: ${root.state} | Owner: ${who(root)} | Iteration: ${root.iterationPath}`);
  if (ancestors.length) out.push(`Part of: ${pathText(ancestors)}`);
  out.push(`Link: ${root.url}`);

  const remaining = live.filter((i) => i.category !== 'done').reduce((a, i) => a + (i.remainingWork || 0), 0);
  out.push('', '## Progress');
  out.push(`${live.length - 1} item${live.length === 2 ? '' : 's'} under this ${root.type}: ${count('done')} done, ${count('doing')} in progress, ${count('todo')} not started${remaining ? `, ${remaining}h remaining` : ''}.`);
  const byType = {};
  for (const i of live) if (i.id !== root.id) (byType[i.type] ||= { done: 0, total: 0 }), byType[i.type].total++, i.category === 'done' && byType[i.type].done++;
  out.push(Object.entries(byType).map(([t, v]) => `${t}: ${v.done}/${v.total} done`).join(' | '));

  // Outstanding work as a tree: keep done items only when they have outstanding descendants.
  const hasOpen = new Map();
  const open = (i) => {
    if (hasOpen.has(i.id)) return hasOpen.get(i.id);
    const v = i.category !== 'done' || (kids.get(i.id) || []).some(open);
    hasOpen.set(i.id, v);
    return v;
  };
  out.push('', '## Outstanding');
  const lines = [];
  const walk = (pid, depth) => {
    for (const i of kids.get(pid) || []) {
      if (!open(i)) continue;
      const extra = [i.state, who(i), iterName(i.iterationPath), i.remainingWork ? `${i.remainingWork}h left` : null, i.category === 'done' ? 'done, has open children' : null]
        .filter(Boolean)
        .join(', ');
      const drive = i.driveLinks.filter((l) => !l.attachments.length).length;
      lines.push(`${'  '.repeat(depth)}- ${i.type} #${i.id} ${i.title} (${extra})${drive ? ` [${drive} Drive file(s) not attached]` : ''}`);
      walk(i.id, depth + 1);
    }
  };
  walk(root.id, 0);
  out.push(lines.length ? lines.join('\n') : 'Nothing outstanding - every item is done.');

  const people = {};
  for (const i of live) if (i.category !== 'done' && i.id !== root.id) people[who(i)] = (people[who(i)] || 0) + 1;
  if (Object.keys(people).length) out.push('', 'Open items by person: ' + Object.entries(people).sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p} (${n})`).join(', '));

  const recent = live
    .filter((i) => i.category === 'done' && i.id !== root.id)
    .sort((a, b) => (b.closedDate || b.changedDate).localeCompare(a.closedDate || a.changedDate))
    .slice(0, 10);
  if (recent.length) {
    out.push('', '## Recently finished');
    for (const i of recent) out.push(`- ${day(i.closedDate || i.changedDate)} ${i.type} #${i.id} ${i.title} (${who(i)})`);
  }

  if (prs.length || branches.length || commitLinks) {
    out.push('', '## Development');
    for (const p of prs) {
      out.push(`- PR ${p.id} [${p.status}] ${p.title || ''}${p.repo ? ` (${p.repo}: ${p.source} -> ${p.target})` : ''}${p.author ? ` by ${p.author}` : ''}, ${day(p.closed || p.created)}; items ${p.items.map((x) => '#' + x).join(', ')}`);
    }
    if (branches.length) out.push(`- Linked branches: ${branches.map((b) => `${b.repo}/${b.name}`).join(', ')}`);
    if (commitLinks) out.push(`- ${commitLinks} commit link(s) on these items`);
  }

  const missing = live.flatMap((i) => i.driveLinks.filter((l) => !l.attachments.length).map((l) => ({ i, l })));
  const attached = live.flatMap((i) => i.driveLinks.filter((l) => l.attachments.length).map((l) => ({ i, l })));
  if (missing.length || attached.length) {
    out.push('', '## Google Drive files');
    for (const { i, l } of attached) out.push(`- ATTACHED on #${i.id}: ${l.label || l.kind} -> ${l.attachments.map((a) => a.name).join(', ')} (read with get_attachment)`);
    for (const { i, l } of missing) out.push(`- NOT ATTACHED on #${i.id}: ${l.label || l.kind} (${l.url}) - user can attach at ${DASH}${i.id}`);
  }

  if (comments.length) {
    out.push('', '## Recent discussion');
    for (const c of comments) out.push(`- ${day(c.date)} ${c.author} on #${c.itemId} "${c.itemTitle}": ${htmlToText(c.html).replace(/\s+/g, ' ').replace(/\s*\(http:\/\/aka\.ms\/split\)/g, '').slice(0, 500)}`);
  }
  out.push('', 'For full requirements of any item, call work_item with its id.');
  return out.join('\n');
}

server.registerTool(
  'work_status',
  {
    description:
      'Status report for a feature, epic, or any work item and everything under it, across all sprints: progress, outstanding items (tree with state, owner, sprint, remaining hours), open items by person, recently finished items, linked pull requests and branches, Google Drive files still needing a copy, and recent discussion. Pass an id, or a query like "checkout page" to resolve the topmost matching Feature/Epic.',
    inputSchema: {
      id: z.number().int().optional().describe('Work item id of the feature/epic/story to report on'),
      query: z.string().optional().describe('Name to search for when the id is not known, e.g. "checkout page"'),
    },
  },
  ({ id, query }) =>
    run(async () => {
      const ado = new Ado();
      let rootId = id;
      let preface = '';
      if (!rootId) {
        if (!query) return 'Pass an id or a query.';
        const { roots, matches, widened } = await findScoped(ado, query, 60);
        if (!roots.length) return `No work items match "${query}". Try find_work with a broader term.`;
        if (widened) preface = WIDENED(loadConfig().team) + '\n';
        rootId = roots[0].id;
        if (roots.length > 1) {
          preface +=
            `Matched "${query}" to ${roots[0].type} #${roots[0].id} "${roots[0].title}". Other top-level matches (${matches.length} matches total):\n` +
            roots.slice(1, 8).map((r) => `- ${r.type} #${r.id} "${r.title}" (${r.state})${r.path.length ? ` under ${pathText(r.path)}` : ''}`).join('\n') +
            '\nIf the user meant one of these, call work_status again with its id.\n\n';
        }
      }
      const s = await ado.status(rootId);
      linkItems([{ id: s.root.id, title: s.root.title }], { how: 'viewed' });
      return preface + renderStatus(s);
    }),
);


function fmtDuration(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

server.registerTool(
  'my_focus',
  {
    description:
      'What the user is actively working on: items pinned to the "Now" lane in the dashboard (with requirements summary, state, parent, Drive status) and the queued "Next" lane, plus a per-day log of what was in Now recently. Use for "let\'s continue", "what am I working on", and standup summaries.',
    inputSchema: {
      days: z.number().int().optional().describe('How many days of the Now log to include (default 7)'),
    },
  },
  ({ days }) =>
    run(async () => {
      const focus = loadFocus();
      const cutoff = Date.now() - (days || 7) * 86400000;
      const log = focus.log.filter((e) => new Date(e.end).getTime() >= cutoff);
      const ids = [...new Set([...focus.now, ...focus.next, ...log].map((e) => e.id))];
      if (!ids.length) return `Nothing is pinned. The user can pin items in the Now lane of the dashboard (${DASH_BASE}).`;
      const ado = new Ado();
      const items = new Map((await ado.summaries(ids)).map((i) => [i.id, i]));
      const label = (id) => {
        const i = items.get(id);
        return i ? `${i.type} #${i.id} "${i.title}" (${i.state}, ${who(i)}, ${iterName(i.iterationPath)})` : `#${id} (not found)`;
      };
      const out = [];

      out.push('## Now (actively working on)');
      if (!focus.now.length) out.push('Nothing pinned to Now.');
      for (const e of focus.now) {
        const i = items.get(e.id);
        out.push(`- ${label(e.id)} - pinned ${day(e.since)}, ${fmtDuration(Date.now() - new Date(e.since).getTime())} ago`);
        if (!i) continue;
        if (i.path?.length) out.push(`    under: ${pathText(i.path)}`);
        out.push(...workNotes(i.id, { entries: 1, indent: '    ' }));
        const d = await ado.detail(i.id);
        const desc = htmlToText(d.description || '').replace(/\[image: [^\]]+\]/g, '[image]').replace(/\s+/g, ' ').trim();
        if (desc) out.push(`    description: ${desc.slice(0, 400)}${desc.length > 400 ? '...' : ''}`);
        const ac = htmlToText(d.acceptanceCriteria || '').replace(/\s+/g, ' ').trim();
        if (ac) out.push(`    acceptance criteria: ${ac.slice(0, 300)}${ac.length > 300 ? '...' : ''}`);
        for (const l of d.driveLinks) {
          out.push(`    drive: ${l.label || l.kind} - ${l.attachments.length ? `ATTACHED as ${l.attachments.map((a) => a.name).join(', ')}` : `NOT ATTACHED (user can attach at ${DASH}${i.id})`}`);
        }
        if (d.children.length) {
          const open = d.children.filter((c) => !/^(done|closed|removed)$/i.test(c.state));
          out.push(`    children: ${d.children.length - open.length}/${d.children.length} done${open.length ? `; open: ${open.map((c) => `#${c.id} ${c.title} (${c.state})`).join('; ')}` : ''}`);
        }
      }

      out.push('', '## Next (queued)');
      out.push(focus.next.length ? focus.next.flatMap((e) => [`- ${label(e.id)}`, ...workNotes(e.id, { entries: 0, indent: '    ' })]).join('\n') : 'Nothing queued.');

      if (log.length) {
        out.push('', `## Worked on (Now lane history, last ${days || 7} days)`);
        const byDay = new Map();
        for (const e of log) {
          const k = day(e.end);
          if (!byDay.has(k)) byDay.set(k, new Map());
          const m = byDay.get(k);
          m.set(e.id, (m.get(e.id) || 0) + (new Date(e.end) - new Date(e.start)));
        }
        for (const [d, m] of [...byDay].sort((a, b) => b[0].localeCompare(a[0]))) {
          out.push(`- ${d}: ${[...m].map(([id, ms]) => `${label(id)} for ${fmtDuration(ms)}`).join('; ')}`);
        }
        out.push('Items still in Now are not in this history yet; they appear under Now above.');
      }
      const logged = recentEntries({ days: days || 7 });
      if (logged.length) {
        out.push('', `## Work log (what was done, last ${days || 7} days, newest first)`);
        for (const x of logged.slice(0, 40)) out.push(`- #${x.id}${x.title ? ` ${x.title}` : ''}, ${span(x.entry)}: ${x.entry.note.split('\n').map((l) => l.trim()).filter(Boolean).join(' / ')}`);
      }
      out.push('', 'Call work_item for full requirements of any item, or work_status for its whole feature.');
      return out.join('\n');
    }),
);


const quarter = (h) => Math.round(h * 4) / 4;
const hoursWord = (h) => `${Math.round(h * 100) / 100} ${h === 1 ? 'hour' : 'hours'}`;

function weekSummary(rows, groupBy, sprintName) {
  const totals = new Map();
  for (const r of rows) {
    if (!r.total) continue;
    const m = r.meta || {};
    let key = r.key;
    let label;
    if (m.kind === 'label' || r.key.startsWith('label:')) label = m.label || r.key.slice(6);
    else if (groupBy === 'feature' && m.group) {
      key = `g:${m.group.id}`;
      label = m.group.title;
    } else label = `#${m.id || r.key.slice(3)} ${m.title || ''}`.trim();
    const t = totals.get(key) || { label, hours: 0 };
    t.hours += r.total;
    totals.set(key, t);
  }
  const lines = [...totals.values()]
    .map((t) => ({ ...t, hours: quarter(t.hours) }))
    .filter((t) => t.hours > 0)
    .sort((a, b) => b.hours - a.hours)
    .map((t) => `${hoursWord(t.hours)}: ${t.label}`);
  return [sprintName, ...lines].filter(Boolean).join('\n');
}

server.registerTool(
  'timesheet',
  {
    description:
      'The user\'s logged hours for a week (Monday-based), per work item or label, with per-day breakdown and the ready-to-paste weekly report (by item and by feature). Set history to list past weeks with totals instead.',
    inputSchema: {
      week: z.string().optional().describe('Any date in the week, YYYY-MM-DD. Defaults to this week. "last" for last week.'),
      history: z.boolean().optional().describe('List past weeks with totals and top items'),
    },
  },
  ({ week, history }) =>
    run(async () => {
      if (loadConfig().timeTracking === false) return TIME_OFF;
      if (history) {
        const weeks = timesheet.listWeeks();
        if (!weeks.length) return 'No hours logged yet.';
        return weeks
          .map((w) => `- Week of ${w.week}: ${w.total}h. ${w.items.map((i) => `${i.title} ${i.hours}h`).join('; ')}`)
          .join('\n');
      }
      const base = week === 'last' ? new Date(Date.now() - 7 * 86400000) : week ? new Date(`${week}T12:00:00`) : new Date();
      const monday = timesheet.weekOf(base);
      const { rows, timer } = timesheet.getWeek(monday);
      const cfg = loadConfig();
      let sprintName = '';
      try {
        const its = await new Ado().iterations(cfg.team);
        const days = [0, 1, 2, 3, 4].map((n) => new Date(new Date(`${monday}T12:00:00`).getTime() + n * 86400000));
        let best = 0;
        for (const it of its) {
          if (!it.startDate) continue;
          const s = new Date(it.startDate.slice(0, 10) + 'T00:00:00');
          const e = new Date(it.finishDate.slice(0, 10) + 'T23:59:59');
          const n = days.filter((d) => d >= s && d <= e).length;
          if (n > best) (best = n), (sprintName = it.name);
        }
      } catch {}
      const out = [`# Week of ${monday}`];
      const logged = rows.filter((r) => r.total > 0);
      if (!logged.length) out.push('No hours logged this week.');
      else {
        const total = logged.reduce((a, r) => a + r.total, 0);
        out.push(`Total: ${Math.round(total * 100) / 100}h`, '', '## By row (hours per day; "any" = not tied to a day)');
        for (const r of logged.sort((a, b) => b.total - a.total)) {
          const name = r.meta?.label || `#${r.meta?.id || r.key.slice(3)} ${r.meta?.title || ''}`;
          const days = Object.entries(r.hours).map(([d, h]) => `${d} ${h}`).join(', ');
          out.push(`- ${name}: ${r.total}h (${days})${r.meta?.group ? ` [feature: ${r.meta.group.title}]` : ''}`);
        }
        out.push('', '## Weekly report (by item)', weekSummary(rows, 'item', sprintName), '', '## Weekly report (by feature)', weekSummary(rows, 'feature', sprintName));
        // The user's own notes on individual entries say what the time went to.
        const noted = timesheet.listEntries(monday).entries.filter((e) => e.note?.trim());
        if (noted.length) {
          out.push('', "## The user's notes on logged time");
          for (const e of noted) {
            const name = e.meta?.label || `#${e.meta?.id || e.key.slice(3)} ${e.meta?.title || ''}`.trim();
            const day = e.changes.find((c) => c.week === monday)?.slot || '';
            out.push(`- ${day} ${name} (${e.hours}h): ${e.note.trim()}`);
          }
        }
      }
      // What was done on items this week, from Sprint Desk's work log (Claude's and the user's notes with times).
      const weekEnd = new Date(new Date(`${monday}T00:00:00`).getTime() + 7 * 86400000);
      const worked = recentEntries({ from: new Date(`${monday}T00:00:00`), to: weekEnd }).reverse();
      if (worked.length) {
        out.push('', '## Work log this week (oldest first)');
        for (const x of worked) out.push(`- #${x.id}${x.title ? ` ${x.title}` : ''}, ${span(x.entry)}: ${x.entry.note.split('\n').map((l) => l.trim()).filter(Boolean).join(' / ')}`);
      }
      if (timer) out.push('', `Timer running on ${timer.key} since ${timer.start} (not included above until stopped).`);
      return out.join('\n');
    }),
);


server.registerTool(
  'link_session',
  {
    description:
      'Tell the Sprint Desk dashboard that this Claude Code session is working on the given work items, so the user sees the session on those items and can jump back to it or resume it later.',
    inputSchema: {
      workItemIds: z.array(z.number().int()).min(1).describe('Work item ids this session is working on'),
      note: z.string().optional().describe('A few words on what this session is doing, e.g. "Implementing input validation changes"'),
    },
  },
  ({ workItemIds, note }) =>
    run(async () => {
      if (!sessionAvailable()) return 'This MCP is not running inside a Claude Code session, so there is nothing to link.';
      const items = await new Ado().summaries(workItemIds).catch(() => []);
      const titles = new Map(items.map((i) => [i.id, i.title]));
      linkItems(workItemIds.map((id) => ({ id, title: titles.get(id) || null })), { how: 'linked', note });
      return `Linked this session to ${workItemIds.map((id) => `#${id}${titles.get(id) ? ` (${titles.get(id)})` : ''}`).join(', ')}. It now shows on those items in the dashboard.`;
    }),
);

server.registerTool(
  'unlink_session',
  {
    description: 'Remove work items from this session\'s links in the dashboard (e.g. a lookup that turned out unrelated).',
    inputSchema: { workItemIds: z.array(z.number().int()).min(1) },
  },
  ({ workItemIds }) =>
    run(async () => {
      unlinkItems(workItemIds);
      const left = currentLinks();
      return `Unlinked ${workItemIds.map((id) => `#${id}`).join(', ')}. Still linked: ${left.length ? left.map((i) => `#${i.id}`).join(', ') : 'nothing'}.`;
    }),
);


const TYPE_ICON = { Epic: '👑', Feature: '🏆', 'User Story': '📘', Task: '📋', Bug: '🐞' };
const pending = new Map();
const PENDING_TTL_MS = 30 * 60 * 1000;

async function resolveIteration(ado, sel) {
  const cfg = loadConfig();
  const s = (sel || 'backlog').trim();
  if (s.toLowerCase() === 'backlog') {
    const ts = await ado.teamSettings(cfg.team);
    return { path: ts.backlogIteration, label: `${ts.backlogIteration} (team backlog, no sprint)` };
  }
  if (s.includes('\\')) return { path: s, label: s };
  const { iteration } = await ado.resolveIteration(cfg.team, s);
  return { path: iteration.path, label: `${iteration.name}${iteration.timeFrame === 'current' ? ' (current sprint)' : ''}` };
}

server.registerTool(
  'pin_item',
  {
    description:
      "Add a work item to the user's Desk (the Now or Next lane in the dashboard). Works for items outside the current sprint. If the user set up Settings > Automations, this may also move the item's state; the result says so.",
    inputSchema: { id: z.number().int(), lane: z.enum(['now', 'next']).optional().describe('Default now') },
  },
  ({ id, lane }) =>
    run(async () => {
      const ado = new Ado();
      const [item] = await ado.summaries([id]);
      if (!item) return `Work item #${id} was not found.`;
      const into = lane === 'next' ? 'next' : 'now';
      const r = await pinToDesk(ado, item, into);
      if (r.covered) return `#${id} is already covered on the Desk by its pinned parent #${r.covered.id} "${r.covered.title}" (pinning a parent covers everything under it).`;
      const where = item.iterationPath?.split('\\').pop();
      return `Pinned ${item.type} #${id} "${item.title}" to ${into === 'next' ? 'Next' : 'Now'} on the Desk${item.path.length ? `, under ${pathText(item.path)}` : ''}. Iteration: ${where}.${r.moved}`;
    }),
);

/**
 * Pins an item (an Ado summary) to a Desk lane. Going into Now or Next can move its state along (Settings >
 * Automations), as it does in the dashboard. Returns `covered` (the pinned parent) when one already covers it, else
 * whether it was already in that lane, what moved in words, and its state now.
 */
async function pinToDesk(ado, item, into) {
  const focus = loadFocus();
  const pinned = new Set([...focus.now, ...focus.next].map((e) => e.id));
  const covered = item.path.find((a) => pinned.has(a.id));
  if (covered) return { covered, state: item.state };
  const already = focus[into].some((e) => e.id === item.id);
  const state = already ? null : automatedState(loadConfig(), await ado.workItemTypes(), into === 'now' ? 'intoNow' : 'intoNext', item);
  let moved = '';
  if (state) {
    try {
      await ado.setState(item.id, state);
      moved = ` Moved it from ${item.state} to ${state} (Settings > Automations).`;
    } catch (e) {
      moved = ` Settings > Automations would move it to ${state}, but that failed: ${e.message}`;
    }
  }
  const didMove = moved.startsWith(' Moved');
  pinItem(item.id, into, into === 'next' && didMove ? { from: item.state, to: state } : null);
  return { already, moved, state: didMove ? state : item.state };
}

// As in the dashboard: a timer running longer than this was probably left on, so switching away (which logs it) waits
// for the user.
const LONG_TIMER_HOURS = 10;

/** Starts the timer on an item (an Ado summary with its current state). The timer rule may move its state. */
// What the time tools say with time tracking turned off.
const TIME_OFF = 'Time tracking is turned off in Sprint Desk (Settings > Time tracking), so there are no hours to read or log.';

async function startTimerOn(ado, cfg, item) {
  const key = `wi:${item.id}`;
  const running = timesheet.getTimer();
  if (running?.key === key) return 'Its timer was already running.';
  const nameOf = (k) => {
    const m = timesheet.getMeta(k);
    return m?.kind === 'item' ? `#${m.id} "${m.title}"` : m?.label ? `"${m.label}"` : k;
  };
  if (running) {
    const hours = (Date.now() - new Date(running.start).getTime()) / 3600000;
    if (hours > LONG_TIMER_HOURS) {
      return `Didn't start a timer: the one on ${nameOf(running.key)} has been running ${Math.round(hours)}h and may have been left on. The user can stop it and start this one in the dashboard.`;
    }
  }
  const r = timesheet.startTimer({ key, meta: timesheet.itemMeta(item), checkInAt: timesheet.checkInFrom(new Date(), cfg) });
  let out = 'Started a timer on it.';
  if (r.stopped) out += ` That stopped the timer on ${nameOf(r.stopped.key)} and logged ${r.stopped.hours}h.`;
  const to = automatedState(cfg, await ado.workItemTypes(), 'timerStart', item);
  if (to) {
    try {
      await ado.setState(item.id, to);
      out += ` Moved it from ${item.state} to ${to} (Settings > Automations).`;
    } catch (e) {
      out += ` Settings > Automations would move it to ${to}, but that failed: ${e.message}`;
    }
  }
  return out;
}

server.registerTool(
  'start_work',
  {
    description:
      "Call when this session starts implementing a work item: creating or checking out its branch or worktree, or the user saying to start on it. It links this session to the item and does what the user set in Sprint Desk's Settings > Automations: pin it to Now, start a timer on it, and move its state along. Pass the branch once it exists, to save it on the item (or call save_branch later). The result says what changed and what was saved before (branches, the last log entry); pass it on in a line. Not for planning or reading requirements (use link_session for those). Call it once per item, for the one being worked on.",
    inputSchema: {
      id: z.number().int().describe('The work item being started'),
      note: z.string().optional().describe('A few words on what this session is doing, e.g. "Implementing the export fix"'),
      branch: z.string().optional().describe('The branch you created or checked out for it, exactly. Saved on the item in Sprint Desk'),
      branchLabel: z.string().optional().describe('With branch, when the work spans repos: which part it is for, e.g. Backend or Frontend'),
      branchCreated: z.boolean().optional().describe('With branch: true when you just created it, rather than checking out one that existed'),
    },
  },
  ({ id, note, branch, branchLabel, branchCreated }) =>
    run(async () => {
      const ado = new Ado();
      const [item] = await ado.summaries([id]);
      if (!item) return `Work item #${id} was not found.`;
      const cfg = loadConfig();
      const rules = automations(cfg);
      const done = [];
      if (sessionAvailable()) {
        linkItems([{ id, title: item.title }], { how: 'linked', note });
        done.push('Linked this session to it.');
      }
      let state = item.state;
      // Its own state rule first, so pinning and the timer (which only move work that hasn't started) see the result.
      const to = automatedState(cfg, await ado.workItemTypes(), 'claudeStart', item);
      if (to) {
        try {
          await ado.setState(id, to);
          state = to;
          done.push(`Moved it from ${item.state} to ${to} (Settings > Automations).`);
        } catch (e) {
          done.push(`Settings > Automations would move it to ${to}, but that failed: ${e.message}`);
        }
      }
      if (rules.claudePin) {
        const r = await pinToDesk(ado, { ...item, state }, 'now');
        if (r.covered) done.push(`It's already on the Desk through its pinned parent #${r.covered.id} "${r.covered.title}".`);
        else done.push(`${r.already ? 'It was already in Now.' : 'Pinned it to Now.'}${r.moved}`);
        state = r.state;
      }
      // No timer with time tracking off (Settings > Time tracking).
      const timerOn = rules.claudeTimer && cfg.timeTracking !== false;
      if (timerOn) done.push(await startTimerOn(ado, cfg, { ...item, state }));
      if (!rules.claudePin && !timerOn && !to) done.push('Pinning, the timer and the state change are turned off for Claude in Settings > Automations, so nothing else changed.');
      const before = itemWork(id);
      const notes = [];
      if (branch) {
        try {
          const r = saveBranch(id, { name: branch, label: branchLabel, by: 'claude', session: sessionId(), created: !!branchCreated, title: item.title, type: item.type });
          notes.push(`Saved branch \`${branch}\` on it${r.previous ? ` (replacing \`${r.previous}\`)` : ''}.`);
          if (r.branches.length > 1) notes.push(`Its branches: ${branchesText(r.branches)}.`);
        } catch (e) {
          notes.push(`Couldn't save the branch: ${e.message}`);
        }
      } else if (before.branches.length) {
        notes.push(`Saved branches: ${branchesText(before.branches)}. If you use a different one, save it with save_branch.`);
      } else {
        notes.push('Once its branch exists, save it with save_branch.');
      }
      if (before.log.length) notes.push(`Last logged ${span(before.log[0])}: ${before.log[0].note.split('\n').at(-1)}`);
      notes.push('Log progress with log_work at meaningful points as you go.');
      return [`Started on ${item.type} #${id} "${item.title}". ${done.join(' ')}`, `[For Claude] ${notes.join(' ')}`];
    }),
);

server.registerTool(
  'unpin_item',
  { description: "Remove a work item from the user's Desk.", inputSchema: { id: z.number().int() } },
  ({ id }) =>
    run(async () => {
      const entry = loadFocus().next.find((e) => e.id === id);
      unpinItem(id);
      // Settings > Automations: taking something out of Next can undo the state change going into Next made.
      if (!entry?.moved) return `Removed #${id} from the Desk.`;
      const ado = new Ado();
      const f = (await ado.workItem(id)).fields;
      const state = returnedState(loadConfig(), await ado.workItemTypes(), { type: f['System.WorkItemType'], state: f['System.State'] }, entry.moved);
      if (!state) return `Removed #${id} from the Desk.`;
      try {
        await ado.setState(id, state);
        return `Removed #${id} from the Desk and put it back to ${state} (Settings > Automations).`;
      } catch (e) {
        return `Removed #${id} from the Desk. Settings > Automations would put it back to ${state}, but that failed: ${e.message}`;
      }
    }),
);

server.registerTool(
  'move_to_sprint',
  {
    description: 'Move work items to a sprint or back to the team backlog. Only when the user asks for it.',
    inputSchema: {
      ids: z.array(z.number().int()).min(1),
      iteration: z.string().describe('"current", "next", "previous", "backlog", or an iteration name/path'),
    },
  },
  ({ ids, iteration }) =>
    run(async () => {
      const ado = new Ado();
      const target = await resolveIteration(ado, iteration);
      const out = [];
      for (const id of ids) {
        const s = await ado.setIteration(id, target.path);
        out.push(`- ${TYPE_ICON[s.type] || '•'} #${s.id} ${s.title}`);
      }
      return `Moved to ${target.label}:\n${out.join('\n')}`;
    }),
);

/**
 * The preview the user reads: the tree's shape on its own (monospace so it lines up), the shared field
 * values once, then only what differs per new item, then checks. The confirm token is returned separately.
 */
function renderPlan(plan) {
  const lines = [];
  const kids = new Map();
  for (const n of plan.nodes) {
    const k = typeof n.parent === 'string' ? `new:${n.parent}` : n.parent ? `id:${n.parent}` : 'root';
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(n);
  }
  const deskKey = plan.desk?.key;
  const tag = (n) => (n.key === deskKey ? `   ← pinned to ${plan.deskLane === 'next' ? 'Next' : 'Now'}` : '');
  const walk = (key, depth) => {
    for (const n of kids.get(key) || []) {
      lines.push(`${'   '.repeat(depth - 1)}└─ ${TYPE_ICON[n.type] || '•'} NEW      ${n.title}${tag(n)}`);
      walk(`new:${n.key}`, depth + 1);
    }
  };
  for (const k of kids.keys()) {
    if (k.startsWith('new:')) continue;
    if (k === 'root') {
      for (const n of kids.get('root')) {
        lines.push(`${TYPE_ICON[n.type] || '•'} NEW      ${n.title}${tag(n)}`);
        walk(`new:${n.key}`, 1);
      }
      continue;
    }
    const parent = plan.parents.get(Number(k.slice(3)));
    const chain = [...(parent?.path || []), parent].filter(Boolean);
    chain.forEach((c, i) => lines.push(`${i ? `${'   '.repeat(i - 1)}└─ ` : ''}${TYPE_ICON[c.type] || '•'} #${c.id}  ${c.title}`));
    walk(k, chain.length);
    lines.push('');
  }

  while (lines.at(-1) === '') lines.pop();
  const out = ['### New work items (preview, nothing created yet)', '', '```', ...lines, '```', ''];
  out.push(`**All new items:** assigned to ${plan.assigneeLabel} · ${plan.iteration.label} · area ${plan.area} · state New`, '');
  const detail = plan.nodes.filter((n) => n.type === 'Task' || n.description || n.priority !== undefined || n.tags);
  if (detail.length) {
    out.push('| | New item | Details |', '|---|---|---|');
    for (const n of plan.nodes) {
      const bits = [];
      if (n.type === 'Task') bits.push(`Estimate ${n.estimate}h`, ...(n.category ? [`Category: ${n.category}`] : []));
      if (n.priority !== undefined) bits.push(`Priority ${n.priority}`);
      if (n.tags) bits.push(`Tags: ${n.tags.join(', ')}`);
      if (n.description) bits.push(`"${n.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)}"`);
      out.push(`| ${TYPE_ICON[n.type] || '•'} | ${n.title.replace(/\|/g, '/')} | ${bits.join(' · ').replace(/\|/g, '/') || 'n/a'} |`);
    }
    out.push('');
  }
  out.push(plan.invalid.length ? `❌ **Can't create these as they are:** ${plan.invalid.join('; ')}` : '✅ Passes Azure DevOps validation (checked without saving)');
  for (const w of plan.warnings) out.push(`⚠️ ${w}`);
  if (plan.similar.length) {
    out.push(`🔎 **Possibly already exists:** ${plan.similar.map((s) => `${TYPE_ICON[s.type] || '•'} #${s.id} ${s.title} (${s.state})`).join(' · ')}`);
  }
  out.push('', plan.invalid.length ? 'Want me to adjust it?' : 'Create these? Say yes, or tell me what to change.');
  return out.join('\n');
}

server.registerTool(
  'create_work_items',
  {
    description:
      'Create work items (Epic/Feature/User Story/Task/Bug) under existing parents, as a small tree. ALWAYS two steps: the first call (no confirmToken) only previews and validates; show the preview to the user, and call again with the returned confirmToken only after the user confirms. Only use when the user asked for items to be created.',
    inputSchema: {
      items: z
        .array(
          z.object({
            key: z.string().describe('Short label for this new item (e.g. "story", "task1") so other new items can name it as parent'),
            type: z.enum(['Epic', 'Feature', 'User Story', 'Task', 'Bug']),
            title: z.string(),
            reproSteps: z
              .string()
              .optional()
              .describe('Bugs only: steps to reproduce, when there are real ones. Leave it out otherwise: it is never a copy of the description, and a process that requires it gets "."'),
            description: z.string().optional().describe('What the item is about, short: a sentence or two, then a few acceptance criteria bullets. Plain text or simple HTML. To show a screenshot inline, put <img src="/absolute/path.png"> where it belongs (the source path of a pasted image works); the file is uploaded when the change is applied'),
            parent: z
              .union([z.number().int(), z.string()])
              .optional()
              .describe("Existing work item id, or the key of another new item in this request. It must be a type the team's backlog takes directly above this one (Feature under Epic, User Story under Feature, Task under User Story; where a Bug goes depends on the team's \"Working with bugs\" setting). The preview checks it"),
            priority: z.number().int().min(1).max(4).optional().describe('1 (most urgent) to 4 (nice to have). Only when the user gives or asks for a priority; otherwise the process default applies'),
            ...(CATEGORY ? { taskCategory: z.enum(CATEGORY.values).optional().describe(`Tasks only. Required by the process (${CATEGORY.field})`) } : {}),
            estimateHours: z.number().optional().describe('Tasks only, Original Estimate. Default 0'),
            tags: z.array(z.string()).optional().describe('Tags, e.g. ["Monday"]'),
          }),
        )
        .min(1),
      iteration: z.string().optional().describe('"backlog" (default), "current", "next", or an iteration path'),
      assignTo: z.string().optional().describe('"me" (default), "unassigned", or an email address'),
      addToDesk: z.enum(['now', 'next', 'none']).optional().describe('Pin the top new item to the Desk. Default now'),
      confirmToken: z.string().optional().describe('From the preview, after the user confirmed'),
    },
  },
  (args) =>
    run(async () => {
      const ado = new Ado();
      for (const [t, p] of pending) if (Date.now() - p.at > PENDING_TTL_MS) pending.delete(t);

      if (args.confirmToken) {
        const plan = pending.get(args.confirmToken);
        if (!plan) return 'That confirmation has expired or was already used. Call create_work_items again without confirmToken to get a fresh preview.';
        if (plan.invalid.length) return 'This preview failed validation, so nothing was created. Fix the items and preview again.';
        pending.delete(args.confirmToken);
        const created = new Map();
        const lines = [];
        const remaining = [...plan.nodes];
        while (remaining.length) {
          const i = remaining.findIndex((n) => typeof n.parent !== 'string' || created.has(n.parent));
          const n = remaining.splice(i, 1)[0];
          const parentId = typeof n.parent === 'string' ? created.get(n.parent).id : n.parent || null;
          const s = await ado.createWorkItem({
            type: n.type,
            title: n.title,
            description: await uploadLocalImages(ado, n.description, n.images),
            reproSteps: await uploadLocalImages(ado, n.reproSteps, n.reproImages),
            parentId,
            areaPath: plan.area,
            iterationPath: plan.iteration.path,
            assignedTo: plan.assignee,
            fields: n.fields,
          });
          created.set(n.key, s);
          lines.push(`- ${TYPE_ICON[n.type] || '•'} Created ${n.type} #${s.id} "${s.title}"${parentId ? ` under #${parentId}` : ''}: ${s.url}`);
        }
        if (plan.desk) {
          const top = created.get(plan.desk.key);
          pinItem(top.id, plan.deskLane);
          lines.push(`- Pinned #${top.id} to ${plan.deskLane === 'next' ? 'Next' : 'Now'} on the Desk.`);
        }
        const backlog = plan.iteration.label.includes('backlog');
        return [
          '## Created',
          ...lines,
          '',
          backlog ? 'These are in the team backlog. Offer to move them into the current sprint with move_to_sprint if the user wants.' : '',
          'If you go on to work on one of these (a branch or worktree for it), call start_work with its id.',
        ].join('\n');
      }

      // Preview: resolve defaults, check structure, validate without saving, look for duplicates.
      const cfg = loadConfig();
      const ts = await ado.teamSettings(cfg.team);
      const iteration = await resolveIteration(ado, args.iteration);
      const me = await ado.me();
      const who = (args.assignTo || 'me').trim();
      const assignee = who.toLowerCase() === 'unassigned' ? null : who.toLowerCase() === 'me' ? me.uniqueName : who;
      const assigneeLabel = !assignee ? 'Unassigned' : assignee === me.uniqueName ? `${me.displayName} (you)` : assignee;
      const keys = new Set();
      const warnings = [];
      for (const it of args.items) {
        if (keys.has(it.key)) throw new Error(`Duplicate key "${it.key}"`);
        keys.add(it.key);
      }
      const existingIds = [...new Set(args.items.map((i) => i.parent).filter((p) => typeof p === 'number'))];
      const parents = new Map((await ado.summaries(existingIds)).map((p) => [p.id, p]));
      for (const id of existingIds) if (!parents.has(id)) throw new Error(`Parent #${id} does not exist`);
      const knownTags = args.items.some((it) => it.tags?.length) ? await ado.projectTags().catch(() => []) : [];
      const nodes = args.items.map((it) => {
        if (typeof it.parent === 'string' && !keys.has(it.parent)) throw new Error(`Item "${it.key}" names parent "${it.parent}", which is not in this request`);
        const parentType = typeof it.parent === 'number' ? parents.get(it.parent).type : typeof it.parent === 'string' ? args.items.find((x) => x.key === it.parent).type : null;
        if (!it.parent && it.type !== 'Epic') warnings.push(`"${it.title}" has no parent, so it will float at the top level.`);
        const node = {
          key: it.key, type: it.type, title: it.title.trim(), description: it.description, images: findLocalImages(it.description),
          reproSteps: it.reproSteps, reproImages: findLocalImages(it.reproSteps), parent: it.parent ?? null, parentType, fields: {},
        };
        if (it.priority !== undefined) node.priority = it.priority;
        if (it.type === 'Task') {
          node.estimate = it.estimateHours ?? 0;
          node.fields = { 'Microsoft.VSTS.Scheduling.OriginalEstimate': node.estimate };
          if (CATEGORY) {
            node.category = it.taskCategory || CATEGORY.values[0];
            if (!it.taskCategory) warnings.push(`Task "${it.title}" uses the default category "${node.category}".`);
            node.fields[CATEGORY.field] = node.category;
          }
        }
        const tags = spellLike(cleanTags(it.tags), knownTags);
        if (tags.length) {
          node.tags = tags;
          node.fields['System.Tags'] = joinTags(tags);
        }
        return node;
      });
      for (const n of nodes) {
        if (n.priority === undefined) continue;
        if (!(await ado.typeFields(n.type)).has(PRIORITY)) throw new Error(`"${n.title}": a ${n.type} has no Priority field`);
        n.fields[PRIORITY] = n.priority;
      }
      const invalid = [];
      // Only what the team's backlog takes under the parent, as Azure's own + offers (Bugs follow "Working with bugs").
      for (const n of nodes) {
        const problem = n.parentType && (await ado.childTypeProblem(cfg.team, n.parentType, n.type));
        if (problem) invalid.push(`"${n.title}": ${problem}`);
      }
      for (const n of nodes) {
        try {
          await ado.createWorkItem(
            { type: n.type, title: n.title, description: n.description, reproSteps: n.reproSteps, parentId: typeof n.parent === 'number' ? n.parent : null, areaPath: ts.defaultArea, iterationPath: iteration.path, assignedTo: assignee, fields: n.fields },
            { validateOnly: true },
          );
        } catch (e) {
          invalid.push(`"${n.title}": ${e.message}`);
        }
      }
      const similar = [];
      for (const n of nodes) {
        for (const m of await ado.similarOpen(n.title).catch(() => [])) if (!similar.some((s) => s.id === m.id)) similar.push(m);
      }
      const lane = args.addToDesk || 'now';
      const tops = nodes.filter((n) => typeof n.parent !== 'string');
      const token = randomBytes(4).toString('hex').toUpperCase();
      const plan = {
        token, at: Date.now(), nodes, parents, iteration, area: ts.defaultArea, assignee, assigneeLabel,
        warnings, invalid, similar: similar.slice(0, 5), desk: lane === 'none' ? null : tops[0] || null, deskLane: lane,
      };
      pending.set(token, plan);
      const pictures = nodes.filter((n) => n.images.length + n.reproImages.length).map((n) => `- "${n.title}": ${describeImages([...n.images, ...n.reproImages])}`);
      return [
        renderPlan(plan) + (pictures.length ? `\n\n**Inline images** (uploaded when created):\n${pictures.join('\n')}` : ''),
        `[For Claude, not the user] Show the preview above to the user as-is. Only after they confirm, call create_work_items again with confirmToken "${token}" (valid 30 minutes). If they want changes, call create_work_items again without a token for a new preview.`,
      ];
    }),
);

registerExtraTools(server, { run, TYPE_ICON, DASH });
registerWorklogTools(server, { run });

await server.connect(new StdioServerTransport());
