# Sprint Desk

A personal desk for any Azure DevOps project: your sprint as a tree, board and focus page, a live feed of what teammates push, a Now/Next tray with time tracking, notifications for sprint changes and comments, and an MCP server so Claude Code can read requirements, attachments and status. Point it at your own organization and project; nothing is tied to one team.

![Sprint Desk](docs/screenshots/overview.png)

| | |
| --- | --- |
| ![Focus page](docs/screenshots/focus.png) | ![Choosing which Now item has focus](docs/screenshots/focus-switch.png) |
| **Focus**: the one thing you're on now with its clock, what's up next, the whole sprint by feature, and what the team is doing. | **Several things in Now**: the others stack behind the main card; click the stack to pick which one has your focus. |
| ![Work item panel with Google Drive files](docs/screenshots/item.png) | ![Updates panel](docs/screenshots/updates.png) |
| **Work items**: requirements, state, branch names, timer, and Google Drive files you can attach for Claude to read. | **Updates**: items added to or taken out of your sprint, comments that mention you or are on your items, and new attachments, with a browser notification. |
| ![My week timesheet](docs/screenshots/week.png) | ![Production release note composer](docs/screenshots/release-note.png) |
| **My week**: hours per item and day, suggestions from your pins and pushes, and a summary ready to paste. | **Release notes**: the roadmap blurb with `#` autocomplete for work items and release links, copied as rich text for Google Docs. |
| ![Dark mode, Tide scheme](docs/screenshots/dark.png) | ![Board in the Parchment scheme](docs/screenshots/parchment.png) |
| **Color schemes**, each with light and dark: Ember, Graphite, Chartreuse, Tide, Orchid, Parchment. | **Textures** for the page and panels: Cream pixels (the default), Fibers, Scratches and more. Here, the Board in Parchment. |

## What you need

- Windows 10 or 11, macOS, or Linux. Setup brings its own Node.js (running from source needs [Node.js](https://nodejs.org) 20 or newer).
- An Azure DevOps **personal access token** (create one at `https://dev.azure.com/<your-org>/_usersSettings/tokens`) with these scopes:

| Scope | Access | Needed? | Used for |
| --- | --- | --- | --- |
| Work Items | Read & Write | Yes (Read alone works, read only) | Sprint tree, item details, state changes, attaching Drive files, creating items through Claude |
| Project and Team | Read | Yes | Teams, sprints and team members |
| Code | Read | Optional | Push feed, repositories, branches, pull requests |
| Release | Read | Optional | Release links in production release notes |
| Wiki | Read | Optional | Branch guidelines from a wiki page |

Under "Scopes", choose **Custom defined** and then **Show all scopes** to find Release and Wiki.

The optional scopes are for developer features. Without one (left off the token, or not part of your access in Azure DevOps, e.g. Stakeholder access has no Repos), Sprint Desk hides what needs it instead of showing errors: no pushes or chips, no release note button, and the settings that need it are greyed out with the reason. The connect screen and Settings > Azure DevOps say which are missing and what's hidden; add a scope to the token any time and check again to turn its features on. What the token can do is checked once and kept in `capabilities.json` (gitignored), rechecked every 12 hours (hourly while something is missing) and whenever the scopes are checked.

A token with Work Items **Read** but not **Write** connects read only: everything shows, editing is hidden (state menus and buttons, assigning, moving between sprints, creating, tags, deleting, attaching, Board drags, carry-over, Settings > Automations), and a **Read only** marker in the top bar leads to the token's scopes. The server refuses edits from such a token with the same reason.

## Install

### Windows

Download **Sprint-Desk-Setup.exe** from the [latest release](https://github.com/ianwitherow/sprint-desk/releases/latest) and run it. Setup isn't signed yet, so Windows may say "Windows protected your PC": choose **More info**, then **Run anyway**.

Setup asks how Sprint Desk should run:

1. **When I sign in** (recommended). In the background for you, at http://sprint.localhost:5179. No admin rights needed.
2. **Windows service**. For everyone on the PC, from startup, at http://sprint.localhost:5179. Needs admin.
3. **IIS** (when IIS is installed). At **http://sprint.localhost**. Uses the ASP.NET Core Module if IIS has it, or installs Microsoft's [HttpPlatformHandler](https://www.iis.net/downloads/microsoft/httpplatformhandler). Needs admin. A site already called Sprint Desk (from `scripts/setup-iis.ps1`) is taken over with its bindings, and its folder's settings come along.
4. **Console window**. A Start menu entry starts it in a window; closing the window stops it.

When I sign in and Console window install for you alone and need no admin rights, so they work on a PC where you aren't an administrator. Under the choices, **Start menu shortcut** (on) and **Desktop shortcut** (off) set where Setup puts shortcuts, and **Install Sprint Desk MCP** (on) adds Sprint Desk's tools to Claude Code as the `sprint-desk` MCP when the `claude` CLI is installed for Windows. **Also in WSL** (on, when you have WSL) adds it in each WSL distro with Claude Code, run by that distro's Node (18 or later). Updates keep your choices, and the address an earlier version used (http://localhost:5179), so the browser keeps its saved theme and views; change it under More options.

Setup downloads the Node.js the release was built with from nodejs.org (checked against its SHA-256), adds the shortcuts, an Installed apps entry and the MCP, and opens the page. **More options** sets the address (`localhost` or any name ending in `.localhost`, and the port) and a folder to bring settings and data over from (an earlier source checkout). An `ado` MCP left by an earlier Sprint Desk is renamed; one that runs anything else is left alone.

| | When I sign in, Console | Windows service, IIS |
| --- | --- | --- |
| Program | `%LocalAppData%\Programs\Sprint Desk` | `%ProgramFiles%\Sprint Desk` |
| Settings and data | `%LocalAppData%\Sprint Desk` | `%ProgramData%\Sprint Desk` (open to administrators, you and Sprint Desk's own account only) |

The server's log is in `logs` in the data folder; Setup's own logs are in `%TEMP%\Sprint Desk Setup`.

To change how it runs (from a console window to IIS, say), run Setup again and choose **Advanced**, or **Modify** under Settings > Apps > Installed apps. Uninstall from either; settings and data stay unless you tick **Also delete settings and data**.

Without the window: `Sprint-Desk-Setup.exe /quiet /mode=signin|service|iis|console [/port=5179] [/host=sprint.localhost] [/no-mcp] [/no-wsl-mcp] [/shortcuts=start,desktop|none]`, and `Sprint-Desk-Setup.exe /quiet /uninstall [/delete-data]`.

### macOS and Linux

```sh
curl -fsSL https://github.com/ianwitherow/sprint-desk/releases/latest/download/install.sh | sh
```

It installs into `~/Library/Application Support/Sprint Desk` (macOS) or `~/.local/share/sprint-desk` (Linux) with its own Node.js, asks whether to start when you log in (a LaunchAgent, or a systemd user service) or only when you run it, adds Sprint Desk's tools to Claude Code (the `sprint-desk` MCP), and puts a `sprint-desk` command in `~/.local/bin`: `sprint-desk start`, `stop`, `restart`, `status`, `open`, `logs`, `update` and `uninstall`. Options go after `sh -s --`, e.g. `sh -s -- --yes --mode=login --port=5179`.

### First run

Open the page and it asks for your **organization** (or paste any link from your Azure DevOps project) and your token, then lists the **projects** the token can see to pick from (or fills it in when there's only one). Everything is checked against Azure DevOps before anything is saved; the token goes to `.env` in the data folder. The page asks again if the token expires or is revoked. To switch organization or project later, use Settings → Azure DevOps. The search box at the top of Settings (`/`) finds a setting by name and scrolls to it.

Browser notifications need a secure address. `localhost` and `sprint.localhost` count, so use the address Setup gives; a name like `sprintdesk.local` doesn't.

### Updating

Sprint Desk asks GitHub for a new release every few hours (Settings > Updates > **Check for updates**, on by default). When there is one, the Settings button gets a dot, a notice offers **What's new**, and a page in the background shows a browser notification.

- macOS, Linux, and Windows installs that run as you (When I sign in, Console): **Update now** in Settings > Updates downloads the release, checks it and restarts Sprint Desk; the page reloads itself when the new version answers.
- Windows service and IIS: **Download Setup**, run it and press **Update** (it needs an administrator). Setup remembers how Sprint Desk runs, so updating is that one button; **Advanced** is there to change it.

A page that was open across an update says "Sprint Desk was updated" with a Reload button (every answer from the server names the build it serves), and after an update the page says what version it's on now. If the page ever crashes, it shows a screen with Reload and Copy details instead of going blank.

### Releasing

See [docs/RELEASING.md](docs/RELEASING.md).

### Running from source

```sh
git clone <this repository's URL> SprintDesk
cd SprintDesk
npm run setup
```

`npm run setup` installs packages, builds the UI, registers the `sprint-desk` MCP with Claude Code (if the `claude` CLI is installed), and asks how to run it: at login (a hidden Startup entry on Windows, a LaunchAgent on macOS, a systemd user service on Linux; http://sprint.localhost:5179), IIS on Windows (http://sprint.localhost), or a console you start with `npm start`. Settings and data stay in the checkout (gitignored). Run it again to change how it runs; `npm run setup -- --remove-startup` removes the login entry, `scripts/remove-iis.ps1` (elevated) the IIS site; non-interactive: `npm run setup -- --yes --mode=login|iis|console`.

To update a checkout:

```sh
git pull
npm install
npm run build      # UI changes: refresh the page afterwards
npm run restart    # under IIS: restarts the server (no admin needed)
```

Under the login or console options, restart the server process instead (log out and in, `systemctl --user restart sprint-desk`, or stop and rerun `npm start`).

### Working on Sprint Desk

Keep the server running for the API, then `npm run dev` serves the UI with hot reload at http://localhost:5173 (with file polling, since WSL misses Windows file events). The frontend is React + Vite + Tailwind in `web/src`; the server is plain Node in `server.js` and `lib/`.

- Logs under IIS: `.cache/iis-node*.log`.
- `SPRINT_DESK_DATA=<dir>` keeps focus, timesheet, notes and sessions somewhere else, which is handy for a test instance on another `PORT`.

### Security

The server binds to 127.0.0.1 only and rejects requests whose Host or Origin isn't localhost, since it holds your token. Everything personal stays in the data folder (in a source checkout, the checkout itself, gitignored): `.env`, `config.json` (team, repo and branch settings), `focus.json`, `timesheet.json`, `feed.json`, `notes.json`, `worklog.json` and `sessions/`.

Shortcuts (on a Mac, Cmd stands in for Ctrl and Option for Alt, and the hints in the app say so): `Ctrl+K` command palette, `/` filter, `↑`/`↓` or `j`/`k` move, `←`/`→` fold, `Enter` open, `b` copy branch, `o` open in ADO, `n`/`Shift+N` pin to Now/Next (`Shift+N` adds all checked rows), `x` check a row, `Shift+↑`/`Shift+↓` check a range, `Ctrl+A` check every row (once one is checked), `t` timer, `Shift+T` view the open card (or the Board's selected card) in the tree, `w` My week, `a` Activity, `c` new work item, `Del` delete (asks first; the checked rows if any), `Ctrl+Z` undo the last action that offered Undo, `Esc` close (or clear the checked rows).

## Sprint view

- Every sprint item shows its full parent chain. Parents not in the sprint appear dimmed and tagged `context`.
- The person picker in the top bar switches between you, everyone, unassigned, or a teammate (add teammates in Settings → My team).
- Filters: Hide done, Hide parked, Drive files to attach, a status filter (a workflow column, or any single state with work in view, listed under its column), and a text filter (type `#1234` + Enter to open any item). The button beside the text filter names the filters that are on (the first two, then +N) and opens the menu, which has Clear all.
- Tags show as small pills on Tree rows and under the item's title, and the filter menu gets a Tags section when anything in view has one. Tags... in the right-click menu (and the item panel's ⋯) edits them, suggesting the project's tags; new ones take the project's spelling.
- In the backlog, a story whose open work is all in current or upcoming sprints (its tasks planned without it) shows an **In Sprint N** pill, with what's where on the line under it.
- Hover a row to copy a branch name or open it in ADO (see [Branch names](#branch-names)).
- Check several rows to act on them together: hover a row's type icon for its checkbox, or Ctrl/Cmd-click rows, Shift-click for a range, `x` and `Shift+↑`/`Shift+↓` from the keyboard, then `Ctrl+A` for all of them (folded rows included; a folded parent shows how many are checked inside it). A bar along the bottom (and right-click on any checked row) moves them to a sprint or the backlog, sets a state they all have, assigns them, adds them to Next, copies their numbers and titles, or deletes them. Each is one Undo. Moving a story brings its open tasks. An Epic or Feature in the backlog stays there: moving it moves the open work under it that's in view (or itself, when nothing open sits under it); one already scheduled into a sprint moves along with its work. When more than 8 items you didn't check would come along, it asks first.
- Delete is in the right-click menu (and the item panel's ⋯ menu), the bar for checked rows, and `Del`. It asks first, then moves the items to the Recycle Bin in Azure DevOps, takes them off Now and Next, and offers Undo, which restores them.
- The + on a row adds a child item (a Task or Bug under a story, and so on). It asks for the type's main text, where its form in Azure DevOps keeps it (Repro Steps on a Bug whose form shows that first or alone, else Description), and won't create the item without one when your process requires it. Two dropdowns pick who gets it (you by default, then your teammates, anyone on the sprint and everyone on the team, or nobody) and where it goes (the current sprint while you're viewing it, else the sprint you're viewing or the backlog; marked when it's the current sprint). What you pick there is remembered for an hour, in this form and New work item, which helps when planning a sprint. The expand button opens New work item with everything typed so far. When something lands in a sprint you aren't looking at (from this form, right-click > Add to sprint, or Move to), the sprints drop down under the picker and the item flies into its new sprint.
- Drag rows (one, or any checked row to take them all) onto the sprints that open under the sprint picker: the previous, current and next sprint, and the Team backlog. A story or bug takes its open tasks along when they sat in the same iteration, as in Azure DevOps' planning pane.
- Anything else that drags (a work item link in a feed or panel, a Now or Next card, a card on Focus) opens the same row once you bring it near the sprint picker, and the row folds away again when you move off. Any sprint is a target there, including the one in view.
- Drag a row just above or below another under the same parent (stories and bugs together, tasks together) to change its Order in Azure DevOps, as dragging on its sprint backlog does. A line shows where it will land, and Undo puts it back. A story lands right beside the row you drop it by, so the sprint's Order (the Order column) moves as little as it can.
- Drop rows onto a row that takes them (stories onto a Feature, tasks onto a story) to move them under it. Only that row: a story dropped on a story goes nowhere.
- When a sprint ends with work still open, a banner in the Tree and on Focus offers to move it to the sprint under way, or to review it first. It covers whoever the person picker shows (your work, a teammate's, or everyone's) and says whose. On for every team; turn it off in Settings → My team.

## Focus

Focus in the top-right switch (or `?view=focus`) is a calmer page for your own work: the one item in Now with a big clock, Log time and Mark done (which sets the item's finished state, chosen per type in Settings → Workflow, and unpins it; its menu moves it to any column instead), then Next (your Next pins, then your open sprint work). **Start** on anything in Next swaps it into Now and moves the current item to the top of Next. The timer stays where it was: if it's running on something else, the Now card says so, with **Switch to this** and **Stop it**. Below that, the whole sprint by feature: each feature's card lists its open items (its bar and totals count the finished ones too), and a Completed card at the end, there once something is done, lists what you finished this sprint, newest first, each with its feature. On the side the workdays left, your counts per workflow column and the latest pushes.

## Board

Board in the top-right switch (Focus / Board / Tree / Week) (or `?view=board`) shows the sprint as columns. Drag a card to another column, or use its arrow buttons, to change its state in Azure DevOps (with Undo). Each card shows its feature (and, for a task, its story) on one line above the title, faintly tinted with its type's color. Drag a card onto the Now/Next tray, or right-click it, to pin it.

- **Tasks / Stories**: Tasks shows the work you actually move (tasks, plus stories with no tasks in the sprint), each labeled with its story. Stories shows stories with their tasks rolled up as progress.
- **Chips** across the top filter by Feature (or the topmost parent when there's no Feature). The person picker, text filter, Hide done and Drive filters apply as in the tree.

### Workflow columns

Settings → Board sets the columns, in order, and each column's states in preference order. Moving an item into a column sets the first of those states that its type has, so a "Done" column holding `Done, Closed` sets Done on stories and Closed on tasks (Task has no Done state). Items in a state no column lists go to the last column holding a state of the same category. Each state belongs to one column: + State offers only states no column has yet, a state left in two columns is flagged, and the states no column lists are shown under the columns with where their items end up. The same columns make up the shortlist at the top of every item's state menu, with the extra states picked under Settings → Workflow → *State menu also offers* below it (the parked states until any are picked). Below the columns, "Finished work goes to" picks the finished state for each type (User Story, Bug, Task...) from the states that type has in Azure DevOps; the Now card's Mark done and Claude's "finished" both use it, and a type left alone gets the last column's state. "Upcoming sprints in lists" limits how many future sprints the sprint picker, search and Move to menus offer (the next one, two, three, or all); later sprints stay in Azure DevOps and appear as their turn comes. A new team starts with one column per Azure DevOps state category.

**Parked** (Settings → Workflow, none by default) picks the states that pause work rather than end it, such as Hold or Blocked. A process can file those under Removed, which would make held work look finished; parked states count as in progress everywhere instead (the backlog, the sprint's counts, Hide done, Now, Claude's summaries), and the item panel's **Resume** moves a parked item back to its started state. **Park** (the P button beside the state, and the right-click menu) moves open work to its type's parked state, picked under *Park moves work to*.

Types and states come from Azure DevOps and are kept for 10 minutes. After changing the process there (a new state on a type, say), Settings → Azure DevOps → **Reload** picks it up at once.

The item panel's State field has the next step beside the state: **Start** for work not started, **Mark done** for work in progress (green once everything under it is done, when it also replaces Start; hidden while anything under it is still open). Finishing a parent with work still open under it asks whether to close that too, as one step with Undo.

**Use Priority** (Settings → Board, off by default) is for teams that set Priority on their work: 1 urgent, 2 normal, 3 can wait, 4 nice to have. With it on, open items at priority 3 or 4 get a small P3 / P4 marker on tree rows, board cards and the sprint pane (1 and 2 stay unmarked, so the marker means "this can wait"); the tree and board toolbar gets **Hide nice-to-haves**, which hides priority 4 items and the work under them and is remembered separately for the tree, the board and the backlog (also in the command palette); and Priority can be changed from the item panel and the right-click menu, for one item or every checked row, with Undo. With it off, Sprint Desk shows nothing about Priority, and Claude's work item summaries leave it out.

## Working with items

- **New work item**: the + beside search (or `c`, or New work item in `Ctrl+K`) makes an item of any type on the team's backlog, on its own or under a parent you pick from the open items it can go under in your team's area. The + on a row still adds a child to that row.
- **Right-click any item** (tree, board, tray, Focus, week grid, item panel) for Open, Open in ADO, Pin to Now / Add to Next / Unpin, start or stop the timer, change state, add to the sprint or move to the backlog, copy (number and title, branch name, link), New (a child of the types it takes: one row, or a submenu when there are several), Change parent (a search of what it can go under, with the current parent's siblings and the sprint's items first), tags, Change to Task or Bug, Split and Delete.
- **Sprint in or out**: in the item panel, the Iteration field moves an item into the current sprint or back to the backlog (with Undo); items outside the sprint show an "Add to sprint" button there.
- **Parent**: the item panel's Parent field puts the item under another one (any open item of a type it can go under in your team's backlog) or under none, with Undo.
- **Change to Task / Change to Bug** (right-click, or the item panel's ⋯) changes the item's type and keeps its number. When its parent can't take the new type (a Feature can't hold Tasks where bugs sit beside stories), pick another parent first; its state keeps its name, or one that means the same. Azure DevOps Services only: Server can't change types.
- **Split...** (right-click, or the item panel's ⋯) continues an item in another sprint, as the Split! extension does: a copy lands there under the same parent, linked to the original as Related, with its description, acceptance criteria, repro steps, assignee, priority, attachments and (optionally) tags. Each child is copied under the copy, moved there (its open tasks go along) or left. Open work named for the sprint ("Support S08") defaults to Copy; other open work defaults to Move; finished work stays. A title that names the sprint gets the new one. Copies' titles are editable, and **Edit titles** opens the rest too, renaming the moved or left ones. Close (or Close all) closes the original, and each number is a link to its item. A copied task brings its remaining hours, and its closed original drops them. **Add comments** (on unless unchecked) comments "This work item was split from #…" on the copy and "…split into #…" on the original. One Undo puts it all back.
- **Search** (Ctrl+K and "+ Add") covers the selected team's area paths, sprint items first and then the most recently changed. An exact work item number opens anything. Matches from outside the view show at once from the server's index of items it has seen (the last year of the project's changes, kept in `.cache/`), then Azure DevOps' own search replaces them when it answers.
- **Feature filter**: the chips above the Board and Tree narrow both to one feature (or Epic, or top-level parent).
- **Activity on the card**: the item panel's Activity section (folded until opened, remembered) is its whole history, newest first: created, state and assignment changes, moves, edits, links, attachments and comments, and with developer features its pull requests, deployments, tracked-branch stages and saved branches. One person's changes a few minutes apart read as one entry; the links Azure DevOps adds by itself when a pull request opens or merges are left out.
- **Previews**: click an image in a description or comment, or an attachment, to see it full screen without leaving the app (images, PDFs, video, audio, text). Arrows step through the item's images or attachments; click an image for full size. Download is in the preview's top bar, or on an attachment row's hover button to skip the preview. Word, Excel and zip files download as before.
- **Screenshots**: paste or drop a picture into the description while editing it and it goes in where the cursor is, uploaded to Azure DevOps the way its own editor does. Paste a file anywhere else on the card to add it to Attachments.
- **Repro Steps**: on a type whose form keeps its text there (a Bug, usually), the item panel edits Repro Steps first, and shows Description too where the form has it or it has text. Elsewhere Repro Steps shows only when it says something: one that's a placeholder (`.`, where the process requires the field) or a copy of the description shows the description alone.
- **Unsaved text** isn't lost by accident: closing a form with something typed in it (adding an item, Split, New work item) by Esc, its X or a click outside asks first in its footer (then a double Esc discards), the item panel asks before it closes or opens another item while an edit in it isn't saved, and closing or reloading the tab asks while anything is.

## Branch names

Settings → Developer controls the name Sprint Desk copies and suggests to Claude.

- **Format** with tokens `{type}` (feature or bugfix), `{id}`, `{slug}` (the title) and `{folder}`. The token's casing sets the output: `{type}` gives feature, `{Type}` Feature, `{TYPE}` FEATURE (same for `{Slug}`, `{Folder}`).
- **Words** joined with dashes or underscores, and the title either lowercased or kept as titled.
- **Folder rules** fill `{folder}`: a list of regular expressions (case-insensitive) checked against the item's title and then each parent's. The first match wins, `$1`, `$2` insert captured groups, and the matched text is dropped from the slug so it isn't repeated. When nothing matches, the "Otherwise" folder is used, or the folder is left out if that's blank.

  For areas of the product, for example:

  | Pattern | Folder |
  | --- | --- |
  | `\b(Checkout\|Billing\|Search)\b` | `$1` |

  With `{Type}/{folder}/{id}_{slug}`, underscores, "As titled" and "Otherwise" set to `Shared`:

  | Work item | Branch |
  | --- | --- |
  | #12345 Checkout - Update the payment step | `Feature/Checkout/12345_Update_the_payment_step` |
  | #12347 Base (under Feature "Billing export") | `Feature/Billing/12347_Base` |
  | #12346 Add truncate option to DataTable | `Feature/Shared/12346_Add_truncate_option_to_DataTable` |

- **Guidelines for Claude**: link a wiki page (search the project's wikis or paste a link) and/or write your own rules. Claude's `branch_name` tool reads them together with the repo's current branches, so it can make the calls a pattern can't (Shared or Maintenance?) and reuse an existing branch for the item. Your text takes priority over the wiki.

## Shipping

Settings → Shipping (Code scope; developer features not needed) sets out the **path to production**: the steps work goes through, first to last (Develop, then Production, say, or a Feature base before them). Each step has its own label, color, icon and optional link, and any of:

- **Branches** work is merged into: a name, or a pattern with `*` (`release/*`, `*_Base`), for **All repositories** or for one. A repository's own branches for a step replace the rest there (which then read **Other repositories**), and a step can be marked not tracked in a repository.
- **Pipelines** that deploy it (Release scope for classic pipelines, Build and Environment scopes for YAML): a whole environment, which counts every pipeline that deploys there now and later, or single pipelines. A pipeline picked by name counts in that step only, not in one that has its whole environment. A step suggests the environments that usually deploy its branches.

Steps with the same name are one step. Suggestions come from the repos' default and common branches, and an empty setup offers presets. Base and Production branches set before Shipping carry over as its first steps.

An item has reached a step once any of its work is in one of that step's branches in that repo: its pull requests' merge commits, the commits and branches linked to it, and the branches Sprint Desk saved for it. A merge without a pull request counts, and so does work that got there through another branch.

Rows and Board cards show the furthest step's icon in its color (amber when some repos with merged work don't have it yet), the item's card a pill by its number (a link when the step has one), and its pull requests a pill for each step their merge reached past its own target. Dates are when the push that brought the work landed (the last 180 days of each branch's pushes); each branch's history is kept in `.cache/` and grows with each push.

**Test environments** sit off the path: a pipeline you run by hand with whatever branch needs trying out, say. Each is an environment or pipelines, with a label, look and link. While an item's work is what was last deployed there (its branch, or a commit of its in what was deployed), its rows and cards show the environment's icon and its card shows **On Test**, linked to the environment.

**Environments** lists every place your pipelines deploy, to tell which is which: a classic release pipeline's stages, a YAML pipeline's environments, and YAML pipelines with no environment whose name ends in one (`..._Dev`, `..._Prod`). Each row shows its pipelines, the branch it usually deploys and the step it's in, or adds it to one. A pipeline can be moved into another environment (a front end's pipeline beside the back end's, say). Nothing counts until it's on the path or a test environment.

**Your repositories** (Settings → My team, or the stars in the repository picker on Activity) narrows all of this to the repositories your team works in: Environments lists only the pipelines that deploy them (a pipeline's repository comes from its artifact, its build pipeline with the Build (Read) scope, or its latest release), steps look for branches only there (and in any repository a step names), Deployed follows only their deployments, and pickers list them first. With none picked, every repository counts.

### The Shipped page

Shipped (in the view switch once branches are tracked or pipelines can be read) lists the team's work newest first. **Merged** shows each time an item's work reached a step's branches, by day, with the step, what brought it there (a pull request, commit or branch), the repository and how far the item has got. **Deployed** shows each deployment, classic or YAML, to a step's pipelines, with the items it brought there: their merged work, in what it deployed that the pipeline's previous deployment didn't. An item shows once per step and repository, under the deployment that first brought it; deployments of one commit to one step together (a pipeline per service, or two environments in a step) are one entry. Chips narrow it to one step; it also filters by repository (click a repository in the side column, again to show all), time span (7 to 90 days) and your own work. The side column counts each step and each repository, and **Copy as release notes** copies the list as filtered, one line per item with links.

**Not in** (named for the path's last step, e.g. Not in Production) lists the work that reached the path but not its last step yet, however long ago: by the step it's on, nearest first, waiting longest first. An item whose front end is in production but whose back end isn't shows under the back end's step. Merged compares branches; Deployed compares each repository's latest deployment to each step with its latest production one (repositories never deployed to the last step don't count). With it on, Copy as release notes gives the notes for the next release.

## Working on (Now / Next)

A private tray above the sprint tree. Drag rows into **Now** or **Next**, or select a row and press `n` (Now) / `Shift+N` (Next); the item panel has a "Work on this" toggle too. Pinning a parent covers its whole family: rows under it show a rail on the left and can't be pinned separately, and children you had pinned fold into the parent. Now rows show family progress, hours this week, a timer and state; click a row to expand its children. Drag to reorder, drop a row on the tree to unpin. Stored in `focus.json` (gitignored), never in Azure DevOps.

**Several things in Now:** Now holds up to three items, and the first one is your focus. On Focus it's the big card and the others stack behind it; click the stack to swap them (with two), or to see them all side by side and pick one (or press 1-3). Drag them there to reorder; whichever ends up first is the focus. A running clock moves to the item you pick. Starting something from Next makes it the focus and keeps the previous one in Now; if that makes four, the last one moves to the top of Next (with Undo).

**Adding work from outside the sprint:** "+ Add" in the tray header searches sprint items first, then the whole project (each result has Now and Next buttons; Enter adds to Now, Shift+Enter to Next). Ctrl+K also lists project-wide matches under "Outside this sprint". Desk items outside the sprint show a ⊘ marker.

**In the Tree:** the **Desk** chip (remembered) puts Now and Next at the top of the tree, on a tint under their labels, each item with what's under it and its parent named beside it. They leave the tree below, so nothing shows twice, and parents left with nothing in them go too. Items from other sprints show there with their sprint; filters and folding apply as usual. It shows with your work or everyone's in view, not a teammate's.

## Time tracking (My week)

On unless *Track time* is turned off in Settings → Time tracking (first-time setup asks: "I track my time"). With it off there are no timers, hours or Week page, and Claude's time tools say it's off.

- **Timer**: the play button on any Now row, child, week row or item panel (or `t` on the selected row). One timer at a time; it shows in the top bar. Stopping logs to the day(s) it ran, with Undo; a timer left running over 10 hours asks how much to log. Clocks show the item's time today (logged plus running), so it adds up across pauses and switches.
- **Pause**: beside Stop in the top bar, on Focus's Stop clock, and in the right-click menu. Pausing logs the stretch like Stop, but keeps the item in the top bar (⏸ and its time today) and on Focus as Resume clock. Each stretch is its own entry in the Log, with its own times. A pause lasts the day: the next morning the item resumes from zero for that day. A pause also keeps the seconds too few to log yet, so the clock picks up where it stopped.
- **Starting the work**: start a timer on an item that's still New (or To Do) and the toast offers to move it to its started state (In Progress, Active, whatever the type calls it; pick it per type under Settings → Workflow → *Started work goes to*), with Undo. A New item on the Now card has the same button. *Starting a timer starts the work* (Settings → Workflow, off by default) does it automatically instead.
- **Started before you pressed Start?** A running timer shows "Started 9:42", or "Resumed 1:05" when the item already has time today (on Focus under the clock, and in the top bar's timer list); click it to move the start back with −5m / −15m / −30m / −1h or a typed time. Focus's Start clock has a menu to start from an earlier time in the first place. If another timer was running then, the overlap comes off that run (a run whose hours you typed in is left alone, and the start stops at its end); it can't go back past that run's own start. Undo puts both back.
- **Manual**: the hours chip on a Now row or "Log time" in the item panel (+15m/+30m/+1h/+2h or any amount, for a weekday or "any day").
- **Activity** (`a`, the Activity tab, "See all activity" under On the team on Focus or in the bell): the team stream on a page of its own, by day: pushes with all their commits, sprint changes, whole comments, files, and the work log. Filter by kind (the same toggles as Focus), by person, or by text; Show older goes back further.
- **My week** (`w`, or Week in the Tree / Board / Week switch at the top right; the expand button goes full screen): an editable grid per item or free-text label (Meetings, PR Reviews) with Mon to Fri, optional weekend, and a "Week" column for hours not tied to a day. Pinned items appear as empty rows. The summary is ready to paste, by item or rolled up by feature, rounded to quarter hours:

  ```
  Sprint 2026-24
  12 hours: #12350 Raise the attachment size limit
  6 hours: #12351 Checkout receipt template (New)
  ```
- **Check-ins**: a running timer asks "Still working on this?" after an interval (Settings → Time tracking, 2 hours by default) and at the end of the day. Keep going, stop it at a time (when the prompt appeared, a suggested moment from your last push, Claude session activity or ADO update on the item, or any time), log a set amount, switch to a Now/Next item, or discard it. Esc or the X keeps it running and asks again later. Check-ins are stored with the timer, so they survive refreshes and closed tabs. If the computer sleeps while timing, it asks whether to count that time. Optional browser notifications for when the tab is in the background.
- **History**: every past week with totals; click to open it. `?view=week` or `?view=week-full` opens the timesheet directly.

The top bar's timer lists items you've timed recently: start any of them (which stops and logs the running one), or remove them. Items drop off after a week unused.

Hours live in `timesheet.json` (gitignored). Set `SPRINT_DESK_DATA=<dir>` to keep focus/timesheet data elsewhere (handy for a test instance).

## Developer features

The switch at the top of Settings → Developer. Branches, pull requests and a work log on cards (with `b` to copy a branch name), Claude sessions on rows and cards, the Work log and Pushes in Activity and Focus, and the rest of that tab (branch names). On unless turned off; first-time setup asks ("I write code", ticked when the token has the Code scope), so project managers and scrum masters get a quieter app. Turning it off hides all of it and deletes nothing. Pushes also need the Code scope.

## Extras

Settings → Extras holds features some teams use and others don't.

### Production release notes

Off until turned on. Once turned on (with the project name your notes start with), the rocket button in the top bar (or Ctrl+K, or `?release-note`) opens a composer for the roadmap blurb: date, "Completed -" prefix, project line, what shipped, optional CHG #, releases and status. Type `#` in "What shipped" for work item suggestions (Now/Next pins first, then items with hours this week, your sprint items, the rest of the sprint). Releases come from the chosen release pipeline (defaults to your team's Production pipeline; needs the PAT's **Release (Read)** scope) or can be typed by hand. "Copy for Google Docs" copies rich text with working links for work items and releases, and saves the note to the list on the left so a later publish can be added to it. Notes live in `notes.json` (gitignored).

## Claude sessions on work items

Each Claude Code session's Sprint Desk MCP knows its session id, project folder and Windows Terminal tab (from Claude Code's environment). When a session calls `link_session` (or looks an item up with `work_item` / `work_status` / `get_attachment`), it writes `sessions/<id>.json` here and keeps a 30-second heartbeat; sessions that never touch a work item never appear. The dashboard shows them on linked items (terminal icon in the tree and Now rows, a "Claude sessions" section in the item panel, and Ctrl+K):

- **Active** (used in the last 30 minutes), **Idle** (open but quiet), **Closed** (heartbeat stopped). Closed ones stay as history for 120 days.
- **Find tab** makes the session's Windows Terminal tab ring and show a progress ring for 8 seconds.
- **Resume** copies `cd '<dir>' && claude --resume <id>`; the menu also copies a `wt.exe` command that resumes in a new tab, or forgets the session.

Sessions started before this existed register once their MCP restarts (new session, or `/mcp` reconnect). To hide them while sharing your screen, turn off **Claude sessions** under Show in the Tree's Columns menu; it hides them on rows and cards, in this browser only.

## Updates (notifications)

Sprint Desk collects what others do that concerns you into Focus's "On the team" stream. The kinds set to Notify in Settings also go under the bell, and each check that finds one shows a browser notification (it stays up until you close it; clicking opens the item, or the list for several):

- **Items added to or taken out of** your team's current sprint (moved in or out, created there, or moved into or out of the team's area), including your own moves, so a change Claude made from another session doesn't slip by. Added items are marked **New** on the Board and Tree.
- **Comments that mention you**, on any item (Azure DevOps keeps 30 days of these).
- **Comments on items assigned to you**, and optionally on every item in the sprint (off by default).
- **Attachments** added to items assigned to you.
- **State changes** and **assignment changes** on the sprint's items, by anyone (yours too, under Your own changes). Assignments to you are their own kind. Shown under the **Changes** chip; Notify is off for these by default.
- **New items you create** anywhere (or Claude creates as you), under Your own changes, saying where they went.
- **Pull request reviews** (developer features, Code scope): votes on your pull requests, your votes on other people's, and reviews asked of you.
- **Work reaching a Shipping stage** (Settings → Shipping): an item from this sprint, the last one or your Desk reaching one of the stages, dated when its work landed. The first look only records where things stand.
- **Your pull requests** (developer features, Code scope): when you open one (or Claude opens one for you), when it's merged, then the first time a pipeline (classic or YAML) deploys its merge commit to each environment, even after the branch it went into is merged on. Environments are named from the pipelines: the stage ("Dev", "UAT", "Prod"), with a word many pipeline names share before it ("Acme Dev" from `..._Acme_Dev`). A merged pull request is followed for 90 days or until it reaches production. Deployments need the Release (Read) scope for classic pipelines, Build (Read) for YAML ones (and Environment for their environments); these checks run every 5 minutes, and show in "On the team" and Activity under their own **Pull requests** chip, with each linked work item. Rows and Board cards mark items with a linked pull request (green when open), and the item's card lists them with where yours have been deployed.

Your own comments and attachments are ignored. Updates stay under the bell until you dismiss them (with Undo / Ctrl+Z); dismissing leaves them in "On the team", which has toggles for pushes, pull requests, sprint changes, other changes, comments and files. Choose what to watch, and what to be notified about, in Settings → Notifications (Feed and Notify columns).

Checks run every 30 minutes while any Sprint Desk tab is open. Comments and attachments are read back from Azure DevOps since the last check (up to two weeks), so nothing is missed while the app is closed; the very first check quietly fills in the last three days. With several tabs open, only the one you used last shows the notification; **Check now** skips the tab you clicked it in, so you can demo it from Settings in a second tab. The browser asks for permission on your first click in the app.

## Links and Back/Forward

The address bar tracks the view, the open item, a non-current sprint or team, and a column filter (`?view=board&sprint=Sprint%202026-23&column=1#item=12345`), so Back/Forward work and a copied URL opens the same place.

Names of things in Azure DevOps link to them, in a new tab: pull request numbers and titles, repositories, branches ("into main", "from develop"), commits, releases, sprints, the team's backlog, and step pills (to the step's URL, when it has one).

In an item's description, acceptance criteria, repro steps and comments, work item references (`#1234`, `AB#1234`, and Azure DevOps links to a work item) are links that open that item in the panel; Ctrl-click opens it in a new tab.

In the Team backlog, an Epic or Feature whose children are in sprints or closed can still be expanded: a placeholder row under it says where they went ("1 in Sprint 2 · 2 closed", or "Also 1 in Sprint 2" when some are still in the backlog), with **Add item** to add one under it. Hover a part ("2 closed") to list those items, with their state (and iteration, for ones elsewhere); click one to open it. Hovering the row also lights those items up in the Sprint pane.

## Right column: a sprint

The right column shows the previous, current or next sprint (picked under its heading, separate from the tree), so you can fill the backlog's work into a sprint while watching it fill up: its dates, progress and hours left, each person's open items and remaining hours, and its items as a compact tree, or as a flat list of just the sprint's own items without their parents, where hovering one shows its parents (click any line to open it). Click a row to open it, right-click for the usual menu. Resting the pointer on a row in the tree lights up the sprint's items under it in the pane, scrolling to them if needed. Drop tree rows on it to move them into that sprint; drag its rows out to the sprint row under the picker to move them elsewhere. Cards added or moved into the sprint it shows fly into it.

## Pushes

The repository picker at the top of Activity picks where pushes come from (Focus and My week use the same choice). It's searchable; star a repo (or `Ctrl+S` in the picker) to add it to **Your repositories** (also in Settings → My team): kept on top, and a feed of their own. Tick repos (or `Shift+Enter`) to show several together in one feed. Uses the pushes API, so you see who pushed to which branch (including new/deleted branches) and the commits in each push. `#1234` / `AB#1234` in commit messages open the work item; items in the current sprint are highlighted. Auto-refreshes every 2 minutes.

## Google Drive links

Open a work item. Every Drive/Docs/Sheets/Slides link in the description, acceptance criteria, repro steps or comments gets a card with:

1. **Download as PDF / DOCX / XLSX / PPTX** buttons (direct export links that use your browser's Google login).
2. A drop zone. Drop the downloaded file and it is uploaded as a real ADO attachment on the work item, with the attachment comment `gdrive:<fileId> | <url>`.

That comment is how the link and the file are tied together, so the mapping lives in ADO and teammates see the attachment too. PDF is the best format for Claude (it can read PDFs directly).

## MCP server (Claude Code)

Setup (or install.sh, or `npm run setup`) registers it for you. By hand:

```sh
claude mcp add sprint-desk -s user -- node /path/to/SprintDesk/mcp.js
```

`npm run build` also bundles the server into `dist-mcp/`, which it starts from in well under a second (from source it can take ten seconds under WSL, where every file read from the Windows drive is slow). After a code change and before the next build it starts from source, so it's never out of date.

Branches and the work log are kept in `worklog.json` (gitignored), never in Azure DevOps. They show on the item's card, where you can add, edit and remove them too, and under Work log in the On the team stream on Focus. `work_item`, `my_focus` and `timesheet` include them, so Claude can say which branch an item is on and what was done when.

Tools:

| Tool | Purpose |
| --- | --- |
| `sprint_items` | Sprint tree with context parents (`current`/`previous`/`next`/name, optional `assignedToMe`) |
| `work_item` | Full requirements: description, AC, repro, comments, parents, children, and each Drive link marked ATTACHED or NOT ATTACHED, so Claude can ask you to attach a file it needs. Pictures show as `[image N]`, never as their data |
| `get_image` | Returns picture N from an item's text as an image Claude can see, and saves a copy to `.cache/` |
| `get_attachment` | Downloads an attachment (or the attached copy of a Drive link) to `.cache/` and returns the path |
| `search_work_items` | Search by id, title, or description words, and/or by tag |
| `recent_pushes` | Recent pushes and commits for a repo |
| `branch_name` | What Claude needs to name a branch: the Sprint Desk suggestion, the item's parent chain, existing branches for the item, your guidelines and wiki page, and the repo's current branch names |
| `find_work` | Resolve a name like "checkout page" to work items across all sprints, rolled up to topmost matches |
| `my_focus` | Your pinned Now/Next items with requirement summaries, plus a per-day log of what was in Now (for "let's continue" and standups) |
| `timesheet` | A week's hours by day plus the ready-to-paste report (by item and by feature), or `history` for past weeks |
| `link_session` / `unlink_session` | Show (or stop showing) this Claude session on work items in the dashboard |
| `pin_item` / `unpin_item` | Add or remove an item on your Desk (any sprint; refuses items already covered by a pinned parent) |
| `create_work_items` | Create Epic/Feature/Story/Task/Bug under existing parents. Always previews first (tree, fields, validation, similar existing items) and only creates with the preview's confirmToken. Defaults: team backlog, assigned to you, pinned to Now; Tasks get Original Estimate 0 and a Task Category. Items can carry tags. A description can show screenshots inline: Claude writes `<img src="/path/to/shot.png">` and the file is uploaded when the item is created, as when pasting into Azure DevOps. A Bug's Repro Steps gets real steps or, where the process requires it, `.`; never a copy of the description |
| `update_work_items` | Change one or more items' title, description, state, assignee, parent, hours (remaining, completed, original estimate) or tags (added and removed alongside the ones it has, or replaced), or add a comment. Previews a before/after table first and only applies with the preview's confirmToken. Inline screenshots work here too, in descriptions and comments |
| `attach_file` | Attach a local file (a screenshot, say) to an item. Previews first |
| `log_time` | Log hours on your Desk timesheet against an item or a label. Stays local, never sent to Azure DevOps |
| `save_branch` | Save the branch an item's work is on (one per label, e.g. Backend and Frontend). Claude is told to call it as soon as it creates or checks out a branch; `start_work` takes the branch too |
| `log_work` | Add to an item's work log: when it was worked on and a short note on what was done. A note continues the item's entry from earlier today, so a day's work stays one entry; Claude can edit an entry's note and times |
| `work_log` | Read it back: an item's branches and log, which item a branch belongs to, or everything logged recently |
| `pull_request` | Read-only PR review help: list pull requests, show one's reviewers, linked items, changed files and comment threads, and diff its files |
| `wiki` | Search the project wiki by title and content, and read a page's markdown |
| `move_to_sprint` | Move items to current/next sprint or back to the backlog |
| `work_status` | "Where are we with X": full hierarchy, progress, outstanding work by person/sprint, PRs, Drive files, recent discussion |

The MCP reads `.env` and `config.json` from the data folder, so it works from any project directory. Its instructions to Claude name your organization, project and team, and its links point at `dashboardUrl` in `config.json` (setup fills it in).

If your process requires a field on new tasks (a category, say), add it to `config.json` and `create_work_items` will ask Claude for it:

```json
"taskCategoryField": "Custom.task_category",
"taskCategories": ["Innovation / Enhancement", "O&M - Support & Incident Management"]
```

The first value is the default when Claude doesn't pick one.

## License

[MIT](LICENSE)
