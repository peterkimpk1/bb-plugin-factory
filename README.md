# Factory views for bb

A BB plugin that answers three questions about agent work:

- what runs are going,
- who started each one,
- where each one stands.

It adds a **Factory** panel with four pages:

- **Runs**: every run on this BB and every collaborator's work, in one list,
  newest activity first. A run is a root thread plus its descendants. Each
  row is its status, its title, its source (BB, Discord and who asked,
  GitHub and who opened it, a coordinator, a desk) and when it last moved.
  How it stands and who started it are the row's tooltip; the project,
  machine, models, branch, task and pull request are on the run page. A
  standing coordinator, such as the merge queue thread, is a row only while
  it is live; a retired or idle one is left out. A collaborator's pull
  request, issue or Discord request that no run here made is a row of its
  own, read in the background with `gh` and from the Discord plugin; a pull
  request opens its own page (head SHA, hosted checks with links, the
  contributor's published receipt kept apart from your qualification, and
  attached screenshots). One row of filters sits over the list: Mine,
  Others or All, Needs you, Running, Complete, Failed, Blocked, Stalled while
  something has, a date range and the search (see below).
- **Run page**: the run's facts (why, started by, pull request and checks,
  branch, task, machine, agents, part of), then a timeline beside the selected agent's conversation: each
  message sent to it and each turn's closing reply, as plain text from the
  index, with a message box under it. **Open thread** opens BB's full thread
  view. The timeline has four
  columns (Lead, Build, Review, Qualify and merge), with turns and
  verification commands as blocks over time. Idle gaps collapse into a band
  that names the wait. Tabs: Timeline, Agents, Artifacts, Metadata. The
  timeline draws at a fixed, readable scale in its own scrolling area, with
  the column headers pinned, and opens at now. It loads one span of at most
  a day and 300 blocks; scrolling to the top loads the span before in place.
  One agent's back-to-back quick turns draw as one block that lists them.
  Every pull request shown is a real link: a right, middle or modified click
  does what the browser does with a link, and in BB's desktop app a right
  click offers Open in browser and Copy link.
- **Dashboard**: the JSON document a per-project metrics command prints, as
  charts and tables, under a two-line header: "<project> › Dashboard" with
  the date range (the last 24 hours, 7, 14 or 30 days, or whole days between
  two dates) and an info button, then the Productivity, Spending and Scorers
  tabs. The info button holds when the report last ran, Refresh, Charts or
  Tables, the machine and project pickers, and every note about the numbers,
  and shows a dot while one of them warns. The command gets the
  range through `{since}` and `{until}` and the BB project id as
  `BB_PROJECT_ID`. Productivity shows pull requests, your turns, cycle times
  and verification. Spending shows cost per merged pull request and spend by
  day, seat, stage, model and epic. Scorers shows the three scorers. When the command
  prints no `spending` or `scorers` section, Factory adds them for the same
  window: spending from its own store on the BB server host, read only by
  the host worker (only threads active in the range have their transcripts
  read), and the scorers from the run index. Both need the range inside the
  days Factory indexes (Days of runs to index, 14 by default); a range that
  starts earlier reads them as unavailable and says why.
- **Engineering**: the factory score report a per-project engineering
  command prints (`npm run --silent factory:score -- --json`, FV-9), as
  charts and tables. Each rule shows its state (Fired, Quiet or
  Unavailable), its current value against its threshold, the change it
  allows (Fix (PR), or Rule change (owner approval)), its daily trend and
  its evidence rows. Open proposals show the rule they target, their
  success measure, their re-check and that rule's evidence. Shipped
  proposals show their score before and after; one that failed its re-check
  is listed first, with a callout to revert it or close it out. The plugin
  computes no score, and spawns, posts and merges nothing.

### Spending and scorers scripts

Two scripts print those sections. Each reads one JSON document from
`--input` or stdin and prints one JSON document; neither runs an agent turn.

```sh
# The spending section from the plugin's own store, on the BB server host
node scripts/factory-spending.mjs --db ~/.bb/plugins/factory-views/data.db \
  --claude-projects ~/.claude/projects --since 7d --merged-prs 53
node scripts/factory-spending.mjs --input ledger.json      # from a JSON document
node scripts/factory-spending.mjs --input ledger.json --by-thread
node scripts/scorers.mjs --input facts.json                # all three scorers
node scripts/scorers.mjs --input facts.json --scorer reverted-prs
node scripts/scorers/first-pass-verification.mjs --input facts.json
```

`--db` opens the store read only (`<BB data dir>/plugins/factory-views/data.db`;
the default data dir is `~/.bb`). The metrics command can run this and put
its output in the document's `spending` key; `--epics` takes a JSON file
mapping task keys to epics.

Spending uses Burn's list prices, its Anthropic and Codex tables, and has two
sources:

- A Claude Code thread whose transcript is under `--claude-projects` (found
  through the session ids BB records in `thread/identity`) is priced per API
  call, exactly as Burn prices it: long-context tiers, calls split at UTC
  midnight, one-hour cache writes and subagents. A fork leaves out what it
  copied from its source, as in Burn: every message id its source's sessions
  hold, and every line dated before the fork was created. The source comes
  from BB's `sourceThreadId`, or from the transcript's `forkedFrom` when the
  source is not in the store. These threads reconcile with Burn for the same
  days.
- Every other thread is priced from BB's token totals
  (`thread/tokenUsage/updated`), counted the way its provider counts them, as
  Burn's own reader of these events does. Claude Code's total counts the calls
  since a provider run began, so each run counts on its own. Codex's keeps
  growing across runs, so only its growth counts, a native child's turns keep
  their own counter, and a fork starts from its source's total. A total of one
  Codex call takes the long-context tier. These totals cannot tier a total of
  several calls and date each total when BB reported it; for Claude Code they
  also leave out subagents and miss a run whose last total BB replaced before
  the index read it. The section's notes say how many threads each source
  priced, and name any fork whose source total is unknown.

A model with no price keeps its tokens and is named as unpriced. `tests/fixtures/burn-golden.json`
is Burn's own output for the test's transcript lines; refresh it with
`node scripts/burn-golden.mjs --burn <Burn's host.mjs>`. The input formats are
`SpendingCommandInput` in `src/spending.ts` and `ScorersInput` in
`src/scorers.ts`.

The Dashboard reads the same spending itself (`src/spending-store.ts`)
through the host worker on the BB server host, for one project and the
metrics report's window, so the command does not have to run this script.

The plugin is read-only except for the run page's message box: it sends what
a person types there, as their message, to the thread on screen. It sends
nothing else, spawns no thread, posts no review and merges nothing. See `skills/factory-views/SKILL.md` for settings, status rules and
the command formats.

## Workload for other plugins

`workload_get` is an RPC for other plugins, with no page of its own. The
Discord plugin calls it for `workload` typed at Claudia. It takes the people
to count (their Discord id, name, GitHub login, and whether they are the
owner) and returns, for each one:

- open runs (running, waiting on you, blocked) and how many wait on you,
  from the run list the Runs page shows;
- open pull requests, drafts and ready apart, from the background GitHub read;
- when each of these last moved.

It reads nothing itself; it joins what the service stored. A source that did
not answer is named in `unavailable` and its count is null, never zero. The
owner's runs are every run here: Mine plus what they asked for from Discord.
A collaborator's runs are only those Discord intake started here for them. A
collaborator with none here works in their own BB, so their runs read as
`not-visible`, not as idle.

## Check-ins

The Runs page's filters are one row. **Mine**, **Others** or **All** picks whose work
(Mine is what you started, a work item included when you started its
coordinator; Others is everything else). One **Show** menu picks all runs, one status (**Running**,
**Complete**, **Failed**, **Blocked**) or a check-in (**Needs you**,
**Stalled**, **Last 24 hours**). The **date range** (the last 24 hours, 7, 14 or 30
days, or between two dates, shared with the Dashboard) keeps what was active
in it. The search matches a title, task key, coordinator, person or
`repo#number`. Each Show option counts what the others leave.

**Needs you** and **Stalled** are check-ins: each replaces one of Chief's
daily check-in automations, so Peter opens it when he wants it instead of
reading a post at a fixed time. Each has its own path, so it can be
bookmarked: `runs/needs-you`, `runs/stalled`. Stalled shows only while
something has stalled. The morning brief, `runs/last-24-hours`, opens from
the list's footer while the range is the last 24 hours. Mine, Others or All and the
search narrow every check-in; the range does not, since a check-in is about
now.

| Filter | Replaces | What it lists |
| --- | --- | --- |
| Needs you | 21:30 decision sweep | Open BB Tasks tasks labelled `decision` or `approval`, by due date, with a link to the task and to the run that asked; then runs waiting on you; then collaborators' pull requests ready for your review |
| Stalled | 12:30 midday sweep | In-progress tasks with no live thread and no wake gate, where neither the task nor its threads moved for 24 hours or more; then runs working or blocked with no new event for 24 hours or more |
| Last 24 hours | 07:00 morning brief | Runs that started, failed, ended, merged or closed in the last 24 hours; then task status changes in that time, for the tasks Factory reads |

They only read. `skills/factory-views/SKILL.md` gives each rule exactly,
where its data comes from and what it cannot see.

## Set it up in your own BB

[`docs/collaborator-setup.md`](docs/collaborator-setup.md) takes a person from
a new Mac to their own BB with the Factory, the Discord Notifications plugin
and their own Discord bot (Parts 1 to 7), then readies the Mac for runs on
npi-manager that end at a draft pull request (Part 8). Its one setup command is
[`setup/bootstrap.sh`](setup/bootstrap.sh). It first checks that the Mac is
on the one supported stack (the `stack` list in `setup/defaults.json`: Apple
silicon, macOS 14 or newer, Docker Desktop, Chrome, BB and Peter's command
line tools) and stops, naming what is missing, when it is not. Then it checks
BB, GitHub and the Claude login, installs or updates both plugins from GitHub,
copies the routing file [`setup/registry.json`](setup/registry.json) to
`~/.config/bb-factory/` (keeping a copy the person edited), writes the
settings in [`setup/defaults.json`](setup/defaults.json) through
`bb plugin config`, and checks the Discord bot. Once the bot has answered, it
checks what runs need: access to npi-manager, the project in BB, and the
Codex CLI signed in. It prints the one next step and, last, which part of the
guide the Mac is on. It never reads or writes a secret, and running it again
only does what is not done yet.

## Layout

| Path | What it holds |
| --- | --- |
| `server.ts` | The background service (reads and index rebuilds), schedules, settings, RPC handlers that only read its result |
| `host.ts` | Host entry that runs the configured per-project command in the checkout |
| `app.tsx` | Nav panel; wires the pages to BB's RPC, realtime, navigation and thread send |
| `src/events.ts` | Slims raw thread events and derives turns, requests, questions and usage limits |
| `src/runs.ts` | Run grouping, starters, run status |
| `src/columns.ts` | `columnFor`: the one function that picks an agent's column |
| `src/waits.ts`, `src/timeline.ts` | Wait signals, idle gaps, timeline layout |
| `src/view.ts` | Builds run summaries, standing coordinators' work items and the bounded run page from a snapshot |
| `src/checkins.ts`, `src/checkin-facts.ts` | The check-in filters' rules, and the service's join of task facts to the index |
| `src/github.ts`, `src/contributors.ts` | Contributors: the read-only `gh` queries and their parsing, and the join of GitHub with the Discord plugin's reply threads |
| `src/workload.ts` | `workload_get`: per-person open runs, runs waiting on you and open pull requests, from the Runs page's run list and the GitHub read |
| `src/pr-detail.ts` | A contributor's GitHub-only pull request: receipts, screenshots and checks from the detail read, and its page's view |
| `src/store.ts` | SQLite tables: threads, events, per-thread cursors, command results |
| `src/metrics.ts` | Metrics contract version 1 (lenient zod schema), with optional `spending` and `scorers` sections |
| `src/engineering.ts` | Factory score contract version 1 (FV-9's `factory:score -- --json`): strict on rule and proposal identity and state, lenient on display fields, with every string redacted and bounded |
| `src/pricing.ts`, `src/tokens.ts`, `src/spending.ts`, `src/spending-store.ts` | Burn's price table, BB token usage read into counts, the spending section, and its read of the plugin's store and Claude Code transcripts |
| `src/range.ts` | The Dashboard's date range: presets and day ranges, their bounds, and the `{since}`/`{until}` placeholders |
| `src/scorers.ts` | First-pass verification rate, review rounds to acceptance, reverted pull requests |
| `scripts/` | The spending and scorer scripts, and the Burn golden-file writer |
| `src/ui/` | The pages, written against a small `FactoryHost` interface |
| `setup/` | The setup command (`bootstrap.sh`, `bootstrap.mjs`), the settings it writes (`defaults.json`) and the routing file it copies (`registry.json`) |
| `docs/` | The setup guide for a collaborator's own BB |
| `tests/` | `node:test` suites: run index, timeline, server on the SDK fake host, and pages rendered through `tests/tsx.mjs` |

## Develop

```sh
npm ci --ignore-scripts
npm rebuild better-sqlite3   # native binding for the tests
npm test
npm run typecheck
bb plugin build
```

## Demo

`demo/` renders the same pages on a synthetic BB, through the plugin's own
event and run-index code, as one self-contained HTML file. Build the plugin
first (the demo inlines `dist/app.css`). Then run `node demo/build.mjs` with
`ESBUILD` pointing at esbuild's `lib/main.js`. The output is
`demo/dist/factory-views-demo.html`.

## License

Apache-2.0. This plugin is derived from Software Factory for bb; see `NOTICE`.
