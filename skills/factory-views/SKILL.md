---
name: factory-views
description: Read the Factory panel (Runs with contributors' work, its Needs you, Stalled and Last 24 hours check-ins, run page, a contributor's page, Dashboard, Engineering) and configure its per-project commands and GitHub repositories. Use when someone asks what runs are in flight, who started a run, why a run is waiting, what needs Peter, what has stalled, what moved in the last day, what a collaborator has open on GitHub or asked in Discord, what the Factory dashboard shows, which factory rules fired or which proposals moved their score, or how to set the Factory plugin's metrics, verification or engineering command or Contributors repositories.
---

# Factory views

Factory is a BB plugin that reads, except for one message box. It adds a
**Factory** panel with four pages:

- **Runs**: every run on this BB and every collaborator's work in one list
  (NM-3873), newest activity first, whatever the status. A run is a root
  thread plus all its descendants. Each row is its status icon, its title,
  its source and when it last moved ("5 min ago"). The source is BB,
  "Discord · <who asked>", "GitHub · <who opened it>", Coordinator for a
  work item, or a desk's name. How the run stands and who started it
  ("Waiting on you for 12m · by you", "Running, started 40 min ago · by
  Avery Lane from Discord"), then why, is the row's tooltip and the run
  page's **Why**: a waiting run names the question; a blocked run says
  "Blocked for 3d" and the first line of the task's latest `Blocked:`
  comment (or that there is none); a failed run gives the first line of its
  last error; a run that ended says how (below). Its machine, agents and
  models, branch, task key, pull request with checks, and coordinator are on
  the run page. A standing coordinator (below) is a row only while it is
  live, with how many of its work items need you, then what is working,
  failed and blocked, then how many items it has started; a retired or idle
  one is left out. A collaborator's pull request, issue or Discord request
  that no run here made is a row of its own (see Contributors' work, below);
  one a run here made shows once, as its run. A pull request's status is
  Waiting on you when it is ready for your review, Failed with failing
  checks, Blocked when changes were requested, Running while open or draft
  otherwise, and Complete once merged or closed. An issue has no status.
  The filters are one row (see Check-ins): **Mine** or **All**, **Needs
  you**, **Running**, **Complete**, **Failed**, **Blocked**, **Stalled**
  while something has, a **date range** and the search. This BB sees only
  its own runs: a collaborator's work reaches you through GitHub and
  Discord, so an empty filter never means they have none.
- **Run page**: under the title, the run's facts: Why, Started by (with
  Discord when it began there; the person the Discord plugin's start record
  names, for a request typed in Discord or sent with its `start` command; or
  "Outside intake" for a root a person started some other way, in BB or over
  BB's MCP endpoint, which passed no start gate), Pull request with its checks, Branch, Task,
  Machine, Agents and models, and Part of (its coordinator). Then the
  selected agent's conversation on the left (on a narrow
  panel, the Conversation tab). It lists each message sent to the agent
  (from you, BB, an automation or another thread) and each turn's closing
  reply, oldest to newest, with the turn in progress as a "Working" line. No
  tool calls, thinking or intermediate messages. A row is the message's own
  first paragraph, clipped to a few lines; **Show more** shows the rest the
  index kept (up to 2,000 characters, credentials redacted). It comes from
  the index with the rest of the page; **Earlier** pages back. **Open
  thread** opens BB's full thread view. Under the list is the message box
  (below). On the right are four tabs:
  - Timeline: columns Lead, Build, Review, Qualify and merge. It draws at a
    fixed scale (2 px a minute, a turn at least 14 px tall) in its own
    scrolling area, with the column headers pinned, and opens at now.
    Scrolling to the top, or **Load the span before** there, loads the span
    before in place above what is on screen. One agent's back-to-back quick
    turns in a column, closer than a block's least height, draw as one block
    showing the worst outcome; its popover lists them.
  - Agents.
  - Artifacts: pull requests with their hosted checks on GitHub,
    verification receipts and task screenshots. A receipt belongs to the run
    when its worktree names one of the run's threads, or when its head is a
    commit an open pull request's branch held (read from BB's git status
    every 10 minutes and kept after a rebase or merge). So commands witnessed
    on an orb or imported from CI show too, marked "matched by commit", with
    the machine they ran on.
  - Metadata.

  The page loads one span at a time: the latest day of the run, at most 300
  blocks, and the agents with a turn in it. A run of any size opens at the
  same cost. On the Agents tab, **Earlier** pages back a span at a time and
  **Latest** returns.

  Every pull request shown (the Runs list, the run header, Artifacts) is a
  link to its page on github.com. A plain click does what that place did
  before (on Runs, open the run; elsewhere, open the pull request the BB
  way). A right, middle or modified click is the browser's. In BB's desktop
  app, which has no link menu, a right click offers **Open in browser** and
  **Copy link**. Only an https URL on github.com becomes a link.
- **Contributors' work** (on Runs; NM-3477, merged into Runs by NM-3873):
  each person other than you, keyed by GitHub login, with their Discord
  requests, issues and pull requests over the last 30 days. An open pull
  request that is not sent back with checks passing or none waits on your
  review, since only you merge, and is listed under Needs you. Discord
  requests are Claudia's reply threads, from the Discord plugin
  (`contributors.threads` and `starts.authors`). They join a person only
  through the GitHub login entered on the Discord plugin's People page,
  never by name. A Discord author without one is a person of their own,
  badged "Not linked to GitHub" (named, or "Discord user" and the last four
  digits of their ID). A person's page (`contributors/<person>`, from a pull
  request page's breadcrumb) leads with what needs you, then Discord
  requests, pull requests (open, merged, closed) and issues; open counts are
  state, so an open pull request or issue counts whatever its age, and the
  page lists older open ones in their own group. A person with more open
  pull requests than the limit carries an "N open PRs" badge; nothing is
  blocked. A pull request any thread of a run on this BB made links to that
  run; an open one with none says "Summary missing". A pull request no run
  here made opens its own page in Factory
  (`contributors/<person>/pr/<owner>/<name>/<number>`), with GitHub one click
  away: its head SHA, the head commit's hosted checks with their links, the
  verification receipts published on it, and screenshots from its
  description and latest comments. The contributor's receipt is information
  they produced on their own machine; your qualification is a receipt
  posted by one of your GitHub logins at the exact head. The page says which
  is which, and whether each is for the current head, an older one, or
  missing. An issue row opens on GitHub. Your own work is left out: the
  logins in **Your GitHub logins**, else the account `gh` is signed in as.
  The old `contributors` path opens Runs. Contributors is read on its own
  loop after each index pass, so a slow GitHub or Discord never holds up
  Runs: GitHub with `gh` on the first connected machine, never from a page.
  A source that did not answer is named in the Runs footer ("Not answering:
  GitHub"), and on a person's page its counts read "Unavailable", never 0.
  A GitHub failure is one of four fixed reasons (not signed in, rate
  limited, timed out, failed); what `gh` printed is in the plugin log only.
  When Discord's requests read but who asked for its runs does not, Discord
  reads as partly unavailable and a run it started says "a Discord user"
  until the Discord plugin can say who. Merge coordinator threads are runs,
  never contributors.
- **Dashboard**: renders the JSON printed by the project's metrics command,
  on three tabs: Productivity, Spending (cost per merged PR, spend by day,
  seat, stage, model and epic) and Scorers. The header is two lines:
  "<project> › Dashboard" with the date range and an info button, then the
  tabs. The info button holds when the report last ran and on which machine,
  Refresh, Charts or Tables, the Machine picker (more than one machine) and
  the Project picker (more than one project), and every note: a failed last
  run, a section no machine reported in full and why, a range the command
  did not take, models without a price, and where the report came from. It
  shows an amber dot while a note is more than information. A date range
  picker in the header (Last 24 hours, 7, 14 or 30 days, or whole UTC days between two
  dates, at most 92) changes every figure: the command runs for that range
  (see `{since}` and `{until}` below) and each range keeps its own result.
  The last 7 days run hourly. Another range runs when it is picked with no
  result, or with one more than an hour old, and on Refresh; the page says it
  is pulling and keeps the last result on screen until the new one lands.
  Results are cached per range and machine in the plugin's store, and a range
  other than the default is pruned two days after its last run. The page
  computes no metric itself.
- **Engineering** (`engineering`, `engineering/<project>`): renders the
  factory score report the project's engineering command prints
  (`factory:score -- --json`, FV-9). It computes nothing itself.
  - **Scorers**: every rule with its state (Fired, Quiet or Unavailable,
    with the reason when unavailable), its current value against its
    threshold, its success measure, the change it allows (Fix (PR) ships as
    a normal pull request; Rule change (owner approval) edits rule source, a
    skill, routing or AGENTS.md), its daily trend and its evidence rows. A
    fired rule's evidence opens by default.
  - **Open proposals**: each proposal not shipped yet, with the rule it
    targets, its success measure, its re-check (set when it ships) and that
    rule's evidence rows.
  - **Shipped proposals**: before and after for each shipped proposal, with
    factory:score's reason. Failed re-check comes first, with a callout to
    revert it or close it out; then Waiting for re-check; then Moved score.
  - Inputs factory:score could not read are named over the page. A report
    run without `--proposals` says so instead of showing no proposals.
  - With more than one machine holding the project, a Machine picker shows
    each machine's own report. Reports are never merged across machines.

## Check-ins

The Runs tab's filters are one row. **Mine** or **All** (All by default)
picks whose work: Mine is what you started, a work item included when you
started its coordinator, and never a collaborator's. One **Show** menu picks
All runs, one status (**Running**, **Complete**, **Failed**, **Blocked**) or
a check-in. The **date range** (Last 24 hours, 7, 14 or
30 days, or whole UTC days between two dates; shared with the Dashboard,
7 days by default) keeps a row that was active in it: started before its
end and last moved after its start. The search matches a title, task key,
coordinator, source, person or `repo#number`. Each status in Show counts
what Mine, Others or All, the range and the search leave.

**Needs you**, **Stalled** and **Last 24 hours** are the check-ins, each in
place of one of Chief's daily check-in automations. Each has its own path in
the panel (`runs/needs-you`, `runs/stalled`, `runs/last-24-hours`), so it can
be bookmarked, and the run page's breadcrumb returns to the filter you came
from. All three are in the Show menu with their counts; while Needs you
holds something and another option is picked, the menu carries an amber dot.
Last 24 hours also opens from the list's footer while the range is the last
24 hours. Mine, Others or All and the search apply to every check-in; the range does
not, since a check-in is about now. A run matches the search on its title,
task key or coordinator; a task row on its key or title. A task row is on
Mine when the run it names is yours and on Others otherwise, a task that
names no run included, so Mine and Others add up to All. A task row opens the task in BB Tasks; **Open run** opens the
run it names. They only read.

**Needs you** replaces the 21:30 decision sweep. It lists:

- Decisions: every BB Tasks task labelled `decision` or `approval` whose
  status is backlog, todo, in progress or in review, soonest due date first
  (none last), then oldest. Each row shows its key, title, due date ("Due
  today", "Overdue since Dec 5") and labels. Its run is the run of the
  thread its `Asker:` line names, else the run of its parent task's key,
  else the run of its own key. A handoff appends a new `Asker:` line, so the
  last line that names a thread wins.
- Runs waiting on you: runs whose status is Waiting on you (an open
  question, a Trail gate, or an open `decision` task under the run's task),
  waiting longest first.
- Pull requests waiting on your review: a collaborator's open pull request
  no run here made, not sent back, with checks passing or none, newest
  activity first.

Empty, it says "Nothing needs you".

**Stalled** replaces the 12:30 midday sweep. It lists:

- In-progress tasks (status `in_progress`) with no live thread and no wake
  gate, where nothing has moved for 24 hours or more (24 hours exactly
  counts). A task last moved at the latest of its own last update in BB
  Tasks, its newest comment, and its attachments and threads' last moves, so a
  task reopened today does not stall on an old idle thread. A task's threads
  are the ones BB Tasks lists as attached. A thread is live while it is
  working, starting or waiting on a question. A thread last moved at its
  newest indexed turn start or end, request, question or usage limit; a
  working thread moves at its newest event (see below). Factory checks off-list thread IDs directly. A hidden thread can still be live or idle. Archived and deleted recipients cannot satisfy a gate. A wake gate
  is an enabled automation without a reported problem that wakes one of the task's threads: an agent
  automation that re-prompts it, or a script gate whose name starts
  `Wake thr_<id>:`. The rest of that name is the gate's condition, so
  `Wake thr_X: task-done NM-12` gates thr_X's tasks, not NM-12. Each row
  says how long it has been quiet and how many threads are idle or archived.
- Runs working or blocked with no new event for 24 hours or more, quietest
  first. A run that a listed stalled task names is not listed twice; the
  search and scope apply first, so a run that matches stays when its task
  does not.

Empty, it says "Nothing has stalled".

**Last 24 hours** replaces the 07:00 morning brief. It lists:

- Runs that did one of these in the last 24 hours, newest first (24 hours
  ago exactly is out): started; failed (its root's latest dated failed turn, even if the run has started again since); ended or was abandoned
  (its last turn's end, or 7 days after the latest indexed activity for abandoned); merged or was
  closed. BB reports no merge or close time, so a merge or close counts
  while its pull request was updated in the last 24 hours, and the row says
  "time not reported, PR updated 3 h ago". With no update time it is left
  out rather than guessed.
- Task status changes in the last 24 hours, newest first: the latest change,
  who made it or where it was dispatched, and how many changes the day held,
  read from the two system comments BB Tasks writes,
  `Status changed to <status> by <name>` and
  `Status changed to <status> · dispatched to <preset>`.

Empty, it says "Nothing moved in the last 24 hours".

Where the check-ins read, and what they cannot see:

- Tasks come from the Tasks plugin: `listTasks` for the `decision`,
  `approval` and `blocked` labels and for `in_progress`, `listTaskThreads`
  for each in-progress task (at most 40 lists a pass, oldest attempt first, each kept 10 minutes;
  a task whose threads are not read yet is left out), and `listComments`
  for status changes, blocked reasons and near-stall candidates (30 task histories total per pass, least recently attempted first). Tasks has no paginated comment read. Quiet candidates wait for a fresh comment read, with a 10-minute cache. Each task list covers up to 5,000 tasks per project.
- Each pass checks up to 20 off-list thread IDs and reads pending interactions for idle ones. A task waits until every attachment has a confirmed state. For up to 30 quiet candidates, Factory checks file timestamps on the task and its comments. These checks use a 10-minute cache. Off-list thread activity uses its BB update time.
- Status changes are observed only for the tasks the service already reads: open
  decisions and approvals, blocked tasks, in-progress tasks and tasks named
  by a thread active in the last 3 days. BB Tasks cannot list or sort tasks
  by when they changed, and the done list runs to thousands, so a task moved
  to Done with no recent thread naming it does not show. Last 24 hours says
  so under its lists.
- Wake gates come from the Automations plugin's `automations_list`, one BB
  project at a time for tasks with a possible wake recipient (the task project's linked BB project and the projects
  of its threads). Automations has no enabled-only or lighter list, and this
  one holds every automation the project ever had (about 20 MB in a busy
  project), so it is read only while some task is within 30 minutes of
  stalling, and each project at most every 30 minutes, however the stalling
  tasks change. Stalled says how old it is ("Wake gates checked 12 min
  ago"). The whole list reaches Factory's process: each automation's name,
  trigger, execution (script command, prompt, environment, working
  directory), last error and run threads. Only the recipient metadata for a healthy enabled automation is cached; nothing else is kept, logged or
  returned. When the list cannot be read, Stalled says so and a gated task
  can show.
- A working run's newest event: the index keeps no events inside a turn, so
  for a working thread with nothing indexed in about 23 hours the service
  reads its single newest event (at most 20 threads a pass, each every 10
  minutes). Until then a working thread counts as moving now.
- Each pass checks up to 200 recently active environments for PRs and up to 20 older environments with known open or draft PRs. The latter rotate at least 10 minutes apart. Factory keeps terminal PR updates for a day, including after a reopen or branch change, using the update time first seen in that terminal state. PR tracking starts when the service starts.
- The latest observed run ending survives a follow-up turn. Observation history lasts for the reporting window while the service is running. A run’s end time is when its last turn ended. A merge or close has no
  time of its own in BB (see Last 24 hours).
- A task link opens the Tasks panel at `/plugins/tasks/tasks/task/<key>`.
  BB has no way for one plugin to navigate to another's panel, so this is a
  plain link and the app loads that page.

## The message box, and what it never does

The run page's message box is the one thing the plugin sends. What a person
types there and submits goes, as their own message, through BB's thread
send to the agent named beside the box: "Sends to <agent> · <model> ·
<permission mode>", all from the index ("model unknown" or "permission
unknown" when the index has not seen a request that says). The panel's
header says the same in short: it reads everything and sends only what is
typed in a message box. Enter sends; Shift+Enter starts a new line. BB decides whether it starts a turn, steers the running one or
queues; the sent row says Sent or Queued until the index shows the message.

- A draft belongs to the agent it was typed for. Choosing another agent
  shows that agent's own box; a draft never goes to another thread.
- One submit is one send, and the box is locked while it sends.
- A send BB refuses (an archived or deleted thread, a disconnected machine)
  says why and keeps the draft.
- BB's send takes no idempotency key. When no answer comes back, the
  outcome reads as unknown: the draft stays, the plugin never resends it by
  itself, and it clears once the index shows the message arrived.

Apart from that box it spawns no thread, sends no message and posts no
review. It merges nothing, edits no task and adds no scheduled agent turn.
Every BB SDK and plugin RPC call the server makes is a read;
`tests/server.test.mjs` asserts this, and `tests/composer.test.mjs` asserts
that only the message box can reach the send. The only process it starts is
a command you set in its settings (below).

## How a run gets its status

Status checks run in this order; the first match wins:

1. **Waiting on you**: an open question, a Trail gate or an open `decision`
   task under the run's task.
2. **Running**: any thread in the run is working.
3. **Failed**: the root thread errored or its last turn failed.
4. **Blocked**: the run's task is open and has the `blocked` label, and the
   run's own work is unfinished.
5. **Complete**: none of the above.

A run that stopped has an **outcome**: merged or closed (from its pull
request), failed, abandoned (its pull request still open after 7 days with
nothing done) or ended (any other stop). Review rounds count the agents that
worked in the Review column. The run page's Metadata tab lists the outcome,
its review rounds and the run's seats: each model and effort with how many
agents last ran on it.

A run's own state wins over its task's label. A run whose pull request
merged is finished. So is a work item whose child's last turn ended normally
with no pull request still open. A finished run reads complete under a
`blocked` task, so Blocked counts only unfinished work. A run's lead going
idle does not finish the run: that is how a blocked run waits.

A thread that is a bot desk's main thread is not a run. Each child of a desk
starts its own run, and its starter shows as "<Bot> desk".

A **standing coordinator** is a run root with at least 8 children created
over at least 2 days, such as the merge queue thread. Its children are its
work items. Each one is a run in the list, with its own status and pull
request, and opens as its own run page: the child and its descendants, with
the coordinator under **Part of**. The status
filters and counts see the work items, never the coordinator. Runs lists the
coordinator itself only while it is live: its own thread is not archived and
is working, waiting on a question, or moved in the last hour. A retired
coordinator, or one idle on a long gate, is left out; its work items stay.
The coordinator's own run page covers all its threads, one span at a time.

On the timeline, idle gaps over 15 minutes collapse into one band, the
quiet stretch between two loaded spans included. The band names the reason when one signal covers at least half the gap: a question, a
Trail gate, a decision task, a usage limit, a lease, or the merge queue.

The column for each agent comes from `columnFor` in `src/columns.ts`. That
function reads the thread's title words, task labels, Trail step and depth.

## Settings

- **Days of runs to index** (`windowDays`, default 14). Archived threads
  older than this drop out. Spending and the scorers come from this index,
  so a Dashboard range that starts earlier reads both as unavailable, with
  the reason in the info button.
- **Project commands** (`projectCommands`): a JSON list with one entry per
  BB project.

  ```json
  [{"project": "proj_abc", "metrics": "npm run --silent metrics:factory -- --since {since} --until {until} --json", "verification": "node scripts/dev/verification-metrics.mjs --since 14d", "engineering": "npm run --silent factory:score -- --json"}]
  ```

  Each command runs with `/bin/sh -c` in the project checkout, on every
  machine that holds one, with the BB project id it runs for in
  `BB_PROJECT_ID`, so a command need not work out its project from the
  checkout's git remote (which breaks when a repository moves). It runs
  outside any sandbox with your permissions, so set only commands that read.
  - `metrics` runs hourly and when someone presses Refresh. Its `{since}`
    and `{until}` are replaced with the picked range's bounds as ISO times
    (`until` is exclusive). A command without both runs only its own window,
    and the Dashboard says a picked range cannot apply. It must print
    one JSON document, version 1 of the metrics contract (see
    `src/metrics.ts`), and nothing else. Run an npm script with
    `npm run --silent`: without it npm prints its banner first, and the
    Dashboard says so.
  - A report marks each section complete or `unavailable` in `coverage`,
    and sends zeros for an unavailable one. The Dashboard never draws those
    zeros. A report without `coverage` is complete.
    - Pull requests (counts, PR to ready, ready to merge) are
      repository-wide, and BB activity (runs started, your turns by kind,
      runs by seat) is reported only by the BB server host. Turns per merged
      PR and the kickoff cycle times need both, and follow their own section,
      `bbActivityAndPullRequests`: complete only when the report says so and
      both sources are complete, derived from the two when a report leaves
      it out. Each of the three comes whole from one report that has it
      complete, marked "Reported by <host>" when that is another machine's.
      None is summed across hosts or stitched together from two reports, so
      with GitHub down on the BB server host those figures read
      "Unavailable" even though another machine has pull requests.
    - Verification is host-local. The Dashboard totals the hosts that
      report it complete, lists each host's rows by requirement, and names
      the hosts missing from the total with their notes.
    - A section that no host reports in full reads "Unavailable", with the
      reports' notes.
    - `spending` and `scorers` are optional sections, shown on the Spending
      tab. Each comes whole from one report that has it, like BB activity. A
      report the command printed without them gets them from Factory itself,
      over the report's own window: spending from the plugin's store, read
      only by the host worker on the BB server host (the machine whose BB
      daemon reaches its server on loopback), for this project's threads and
      the report's merged PRs; the scorers from the run index (receipts per
      run, Review agents per merged run, reverts among merged runs' pull
      requests). The store keeps threads active within Days of runs to
      index, so a longer range says older spend is not counted. A failed
      store read names its reason in the report's notes. A report that
      prints either section keeps it as printed. When no report has either,
      the tab says so. `node scripts/factory-spending.mjs --db <BB data dir>/plugins/factory-views/data.db --claude-projects ~/.claude/projects --project <id> --since 7d --merged-prs <n>`
      prints the same spending by hand. Spending is list-price spend at
      Burn's prices. Claude Code threads with a transcript are priced per
      call and reconcile with Burn for the same days; a fork leaves out the
      calls it copied from its source, as Burn does. Other threads use BB's
      token totals, counted per provider as Burn counts them: Claude Code per
      run, Codex as one growing total that a fork carries over. They cannot
      tier a total of several calls and date each total when BB reported it;
      for Claude Code they also leave out subagents and miss runs the index
      never saw. The section's notes say how many threads each source priced.
      A model with no price keeps its tokens and is named as unpriced.
  - `verification` runs every 15 minutes. It prints one JSON line per
    verification command, with the fields in `src/verification.ts`. A row
    joins a run through the thread id in its worktree name.
  - `engineering` runs hourly at half past, so it never lands on the
    `metrics` run, and when someone presses Refresh on Engineering. It must
    print one JSON document, version 1 of the factory score contract (see
    `src/engineering.ts`), and nothing else: run it with `npm run --silent`
    and `--json`, and Engineering names whichever is missing. factory:score
    runs metrics:factory and verify:failures first, so it may run for 10
    minutes, the most the host allows. Add `--proposals <file>` to re-score
    proposals. The plugin keeps a copy with credentials cut out and long
    text bounded, never the raw output; a failed run keeps the last good
    report on screen and says why.
  - Every key is optional, and an entry may set any of the three.

Until a project has a `metrics` command, the Dashboard shows the contract's
example document under a "Sample data" banner. Engineering does the same
with the factory score contract's example report until the project has an
`engineering` command.

- **GitHub repositories for Contributors** (`githubRepos`): `owner/name`
  pairs, separated by commas or lines. Empty reads the repositories your
  runs' pull requests live in. Each is read every 10 minutes, and at once
  when this or the window changes, with one read-only `gh api graphql` call:
  a constant query, never a mutation (GitHub's GraphQL endpoint takes only
  POST). It asks for the first 100 pull requests and 100 issues updated in
  the window, and the first 100 open ones whatever their age, with when each
  pull request merged or closed. A merged run's time on Runs comes from it.
  After a good read, the 20 most recently updated open pull requests no run
  here made by someone else get one more constant query each: the head
  commit's first 50 checks, and the description and last 30 comments, from
  which only receipt status words and digests and images on GitHub's
  attachment hosts are kept.
- **Your GitHub logins** (`ownerGithubLogins`): whose work Contributors
  leaves out. Empty uses the account `gh` is signed in as on the reading
  machine; set it when that machine's `gh` is someone else's, such as a
  service account.
- **Days of GitHub activity** (`githubWindowDays`, default 30).
- **Open pull requests per person** (`openPrLimit`, default 5): above it a
  person carries a badge.

## Load on the BB server

One background service does all the work: it reads, and it rebuilds the
index. RPC handlers only return what it last built, so a page answers in
milliseconds and never reads events or calls another plugin. A run page's
older Trail views, decision tasks and screenshots are read by the service
after the page asks for them; the page fills them in on its next refresh.
Pages refresh on a change signal sent at most every 2 seconds.

A turn's closing reply is read once, by one small request that looks back
at most 8 items from the turn's end, and kept. Each pass reads up to 60 for
turns that ended in the last 3 days; a page's own turns are read first when
it shows one whose reply is not read yet ("Reply ... not read yet").

The indexer reads thread events one request at a time, at most four a
second, newest threads first. One pass reads at most 120 event pages and
saves its place after every page. Passes start at least 20 seconds apart, or
60 seconds apart once caught up. A first backfill of a few hundred threads
therefore takes several passes. While it runs, the Runs footer says
"Reading N threads".

A stop, reload or disable ends the service at once. Waits between requests
end on the stop signal, and the signal cancels a request in flight. Every
page of events is saved with its cursor, so the next start resumes where
the last one stopped. After a reload the index is rebuilt from the store
before the first read, so the pages fill in within seconds.

The plugin log (`bb plugin logs factory-views`) records each run page with
its handler time, any handler over 250 ms, and each index rebuild that
derived threads, with its duration.

## When something looks wrong

The Runs footer lists any source the last pass could not read: BB threads,
Bots, Trail, Pull requests, Tasks, Automations or Latest thread events. The
pages still render from everything else. Bots, Trail, Tasks and Automations
are optional plugins: when one is not installed or not running, the pass
skips it and the footer does not list it, and the pages show no desks, Trail
gates, task labels or check-in tasks. Without Automations, Stalled says that
wake gates were not read. A thread's events are read once past its sequence cursor, so later
passes read only new events.

To stop the plugin, run `bb plugin disable factory-views`.
