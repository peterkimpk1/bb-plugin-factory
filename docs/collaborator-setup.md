# Factory setup guide

This guide sets up your own BB on your own Mac, with the Factory and your own
Discord bot, and then readies your Mac for runs on npi-manager. It has three
parts:

- **The setup, Parts 1 to 7.** At the end you send your bot a message in
  Discord and it answers you. It takes about an hour.
- **Runs, [Part 8](#part-8-runs-on-npi-manager).** You ask BB for a change to
  npi-manager, and the run ends at a draft pull request for Peter. Start it
  when Peter tells you to.
- **Hermes, [Part 9](#part-9-start-runs-from-hermes).** Hermes, or another
  MCP app, starts runs through your bot, so each one is recorded like a
  message you typed. After Part 8, when Peter tells you to.

Everything here runs on your Mac and belongs to you: your BB, your Claude and
Codex sign-ins, your Discord bot and its token. You share three things with
Peter: the GitHub repositories and their pull requests; the routing file,
which the setup command copies from the Factory repository; and the Jev key,
which Peter lends you. Peter is the only person who merges.

Do the steps in order. Each step ends with what you should see when it
worked. If you see something else, stop there and look at
[If something goes wrong](#if-something-goes-wrong).

## What you need before you start

The Factory is set up one way only, on the same stack as Peter's Macs:

- **A Mac with Apple silicon** (M1 or newer) on **macOS 14 or newer**. To
  check: Apple menu → About This Mac. "Chip" should say "Apple M…", and
  "macOS" should show version 14 or higher.
- **Apps:** BB, Docker Desktop and Google Chrome.
- **Command line tools:** Homebrew; git (Apple's command line tools); the
  GitHub CLI (`gh`); Node.js 22 or newer; the Supabase CLI; the PostgreSQL 17
  client (`psql`); Deno; and `jq`. Claude Code comes through BB.
- **Accounts:**
  - Your own **Claude** account with a Pro or Max plan. Each person pays for
    their own.
  - A **GitHub** account. Free is fine; make one at
    [github.com](https://github.com) if you need to.
  - A **Discord** account, and a Discord server where you may add a bot. Your
    own server is simplest; step 10 shows how to make one.
  - For Part 8 only: a **ChatGPT** account to sign in to the Codex command
    line tool. Peter tells you which account to use.
- **For Part 8 only:** 16 GB of memory or more, and 40 GB of free disk space.
  To check: Apple menu → About This Mac shows **Memory**; System Settings →
  General → Storage shows what is free.

Part 1 installs every app and tool in this list. If your Mac already has some
of them, keep them. The setup command checks the whole stack first, and if
anything is missing it stops and names it.

You will type a few commands into **Terminal**, the Mac's command window. To
open it: press Command (⌘) and Space, type `Terminal`, and press Return. To
run a command from this guide, copy it, paste it into Terminal, and press
Return.

> **One rule for the whole guide.** The only password you ever type into
> Terminal is your Mac's own login password, when Homebrew asks for it in
> step 1. Terminal shows nothing while you type it; that is normal. You never
> type a token into Terminal, and you never send a password or token to
> anyone, Peter included. Other sign-ins happen in your browser. You handle
> two keys, and both go only into BB's settings: your Discord bot's token
> (step 14) and the Jev key Peter sends you (step 17).

---

## Part 1. Install the stack

### 1. Install Homebrew

Homebrew installs the command line tools. It also installs Apple's command
line tools, which include git.

1. In Terminal, run:

   ```sh
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
   ```

2. When it asks, type your Mac's login password and press Return. Then press
   Return again to continue. Installing takes 5 to 15 minutes.
3. When it finishes, it prints **Next steps**. Run this line, which does what
   those steps say:

   ```sh
   echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile && eval "$(/opt/homebrew/bin/brew shellenv)"
   ```

**You should see:** `brew --version` prints a version such as
`Homebrew 5.0.3`, and `git --version` prints one such as `git version 2.50.1`.

### 2. Install the command line tools

In Terminal, run these two lines, one at a time:

```sh
brew install gh node supabase/tap/supabase postgresql@17 deno jq
```

```sh
brew link --force postgresql@17
```

The first line takes a few minutes. The second makes `psql` available in
Terminal.

**You should see:** this line prints six version numbers and no error. The
Node.js number must start with `v22` or higher.

```sh
gh --version && node --version && supabase --version && psql --version && deno --version && jq --version
```

### 3. Install Docker Desktop and Google Chrome

1. In Terminal, run:

   ```sh
   brew install --cask docker-desktop google-chrome
   ```

   If it asks for your Mac's login password, type it and press Return.
2. Open **Docker** from Applications once. Accept its agreement, keep the
   recommended settings, and skip signing in to Docker. If macOS asks for your
   password so Docker can finish setting up, give it.

**You should see:** the Docker whale in the menu bar at the top of the screen,
and `docker --version` printing a version such as
`Docker version 29.9.3`. Google Chrome is in Applications.

### 4. Install BB

1. Open [BB's download page](https://github.com/get-bb/bb/releases/tag/desktop-latest).
2. Under **Assets**, download the file that ends in `arm64.dmg`.
3. Open the downloaded file and drag **bb** into **Applications**.
4. Open **bb** from Applications. If macOS asks whether you want to open an
   app downloaded from the internet, choose **Open**.

**You should see:** BB's window with a setup guide whose first page is titled
**Connect a coding agent**, with Codex, Claude Code, Pi and Cursor listed.

---

## Part 2. BB and Claude Code

### 5. Install Claude Code and sign in

On **Connect a coding agent**:

1. Next to **Claude Code**, choose **Install** and wait.
2. When it shows **Sign in** next to Claude Code, choose it. Sign in with your own
   Claude account in the browser window that opens.
3. Choose **Continue** through the next pages: **Add your projects**, **Make
   bb yours** and **Use bb away from this computer**. You can skip what they
   offer; nothing in this guide needs them. On the last page choose **Start
   using bb**.

**You should see:** BB's main window, with **New thread** at the top left.

If you closed the setup guide early, open it again: Settings → General →
**Show setup guide**.

### 6. Install the bb command

The setup command talks to BB through a small command called `bb`.

1. In BB, open **Settings** (the gear at the bottom left, or ⌘ and comma).
2. In **General**, scroll to **Command line**. Next to **bb CLI**, choose
   **Install**.
3. Quit Terminal (⌘ Q) and open it again, so it finds the new command.

**You should see:** in Terminal, this command prints a version number such as
`0.50.1`:

```sh
bb --version
```

---

## Part 3. GitHub

### 7. Sign in to GitHub in Terminal

In Terminal, run:

```sh
gh auth login
```

It asks four questions. Use the arrow keys and Return to answer:

| It asks | Choose |
| --- | --- |
| Where do you use GitHub? | **GitHub.com** |
| What is your preferred protocol for Git operations on this host? | **HTTPS** |
| Authenticate Git with your GitHub credentials? | **Yes** |
| How would you like to authenticate GitHub CLI? | **Login with a web browser** |

It then shows a one-time code of eight letters and numbers. Press Return, and
type that code into the GitHub page that opens in your browser. The code is
not a password; it only links Terminal to the sign-in you finish in the
browser. Approve the request on GitHub.

**You should see:** in Terminal, `✓ Logged in as <your GitHub name>`.

### 8. Get access from Peter

The Factory lives in two private repositories. Peter gives you access.

1. Send Peter your GitHub username. To see it, run:

   ```sh
   gh api user --jq .login
   ```

2. Peter invites you to `peterkimpk1/bb-plugin-factory` and
   `peterkimpk1/bb-plugin-discord-notifications`. GitHub emails you an
   invitation for each.
3. Accept both. You can also accept them on these pages:
   [Factory invitation](https://github.com/peterkimpk1/bb-plugin-factory/invitations)
   and [Discord Notifications invitation](https://github.com/peterkimpk1/bb-plugin-discord-notifications/invitations).

**You should see:** both
[github.com/peterkimpk1/bb-plugin-factory](https://github.com/peterkimpk1/bb-plugin-factory)
and
[github.com/peterkimpk1/bb-plugin-discord-notifications](https://github.com/peterkimpk1/bb-plugin-discord-notifications)
open in your browser instead of showing "404".

---

## Part 4. The setup command

### 9. Run the setup command

Keep BB open. In Terminal, paste this one line and press Return:

```sh
gh api -H "Accept: application/vnd.github.raw" repos/peterkimpk1/bb-plugin-factory/contents/setup/bootstrap.sh | sh
```

It checks your Mac's stack, BB, GitHub and Claude Code, installs both plugins
into your BB, and writes their starting settings. It also copies the routing
file, which tells your bot which kind of work goes to which agent, to
`~/.config/bb-factory/registry.json`, and points the bot at it. Then it tells
you the one thing to do next, and on its last line, which part of this guide
your Mac is on. The first time, installing takes a few minutes.

**You should see** something like this (your names and numbers differ):

```text
Setting up the Factory in your BB.

✓ This Mac is on the Factory's stack: macOS 26.5.2 on Apple silicon, Node.js 26.14.0, and all 12 apps and commands.
✓ BB 0.50.1 is running.
✓ Signed in to GitHub as your-name. You can open both repositories.
✓ Git can download both plugins. Git now uses your GitHub sign-in.
  Installing Factory from github.com/peterkimpk1/bb-plugin-factory (main). This can take a few minutes.
✓ Factory installed.
  Installing Discord Notifications from github.com/peterkimpk1/bb-plugin-discord-notifications (main). This can take a few minutes.
✓ Discord Notifications installed.
✓ Routing file copied to ~/.config/bb-factory/registry.json (routing v2, 4 seats).
✓ Factory settings: 1 setting already as the repository sets it.
✓ Discord Notifications settings: set notifyStops = false, registryPath = "/Users/you/.config/bb-factory/registry.json"; 1 setting already as the repository sets it.
✓ Claude Code is signed in as you@example.com (Max).
✗ Your Discord bot is not set up yet.

Next: Create your own Discord bot and give BB its token
  Follow “Create your Discord bot” in the Factory setup guide.
  Paste the token only into BB: Settings → Discord Notifications → Discord bot token.
  Never paste it into Terminal, a chat or a message.

You can run the setup command again at any time. It only does what is not done yet, and brings both plugins up to date.

This Mac is on the setup, Parts 1 to 7 of the Factory setup guide. Part 8, runs on npi-manager, comes after it.
```

Each `✓` is done. Each `✗` is not done yet, and the **Next:** line says what
to do about the first one. In BB, **Factory** and **Discord intake** now appear
in the bar on the left.

If **Next:** names something other than the Discord bot, do what it says and
run the same line again. You can run it as often as you like: it only does
what is not done yet.

---

## Part 5. Create your Discord bot

Your bot is your own. Nobody else's BB uses it, and it reads only the Discord
channels you add in your BB.

### 10. A Discord server and channel

Skip this step if you already have a server where you may add bots and a
channel for the bot.

1. In Discord, at the bottom of the server list on the left, choose **+**
   (Add a Server) → **Create My Own** → **For me and my friends**. Name it and
   choose **Create**.
2. Next to **TEXT CHANNELS**, choose **+**. Name the channel, for example
   `factory`, and choose **Create Channel**.

**You should see:** your server, with your new channel in its list.

Steps 11 to 14 happen on Discord's developer site, signed in with your own
Discord account.

### 11. Create the application

1. Open [discord.com/developers/applications](https://discord.com/developers/applications)
   and sign in.
2. Choose **New Application**. Give it a name, such as `Your Name Factory`,
   agree to the terms, and choose **Create**.


**You should see:** your application's **General Information** page, with its
name at the top.

### 12. Turn on Message Content

The bot needs to read the words of the messages you send it.

1. In the menu on the left, choose **Bot**.
2. Scroll to **Privileged Gateway Intents**.
3. Turn on **Message Content Intent**. Leave **Presence Intent** and
   **Server Members Intent** off.
4. Choose **Save Changes** in the bar at the bottom.


**You should see:** Message Content Intent stays on after you reload the page.

### 13. Invite the bot to your server

1. In the menu on the left, choose **OAuth2**.
2. Under **OAuth2 URL Generator**, in **Scopes**, tick **bot**. Tick nothing
   else there. This box matters most: without it, your app shows up under
   your server's **Integrations**, but the bot itself never joins the server.
3. In **Bot Permissions**, which appears below, tick these eight:
   - **View Channels**
   - **Send Messages**
   - **Send Messages in Threads**
   - **Create Public Threads**
   - **Read Message History**
   - **Embed Links**
   - **Attach Files**
   - **Add Reactions**
4. If it shows **Integration Type**, choose **Guild Install**.
5. At the bottom, copy the **Generated URL** and open it in your browser.
6. Under **Add to server**, choose your server, then **Continue**, then
   **Authorize**.
7. **If your channel is private** (a lock next to its name), the bot also
   needs the channel's own permission. In Discord, right-click the channel →
   **Edit Channel** → **Permissions** → **Add members or roles**, and choose
   your bot. Then allow the same eight permissions for it and choose **Save
   Changes**. A private channel's own permissions win over the ones the
   invite gave.

Server Settings → **Integrations** → your app → **Command Permissions** is
about slash commands only. It does not let the bot see a channel, so you can
leave it alone.

**You should see:** your bot in your server's member list, shown as offline,
and in your channel's member list too. It comes online in the next step.

### 14. Give BB the bot's token

The token is the bot's password. You copy it once from Discord and paste it
once into BB. Nowhere else: not into Terminal, a chat, an email, a Discord
message or a screenshot.

1. On Discord's developer site, choose **Bot** in the menu on the left.
2. Under **Token**, choose **Reset Token**, then **Yes, do it!**. Discord may
   ask for your Discord password or a two-factor code. That is Discord's own
   page, so it is fine to enter them there.
3. Choose **Copy**. Discord shows the token only this once.
4. In BB, open Settings → **Discord Notifications** (in the list under
   **Plugins**).
5. Find **Discord bot token**, near the bottom. Click in its box, paste
   (⌘ V), then click anywhere outside the box.


**You should see:** the **Discord bot token** box shows `[set]`. In BB, open
**Discord intake** from the bar on the left. Within a minute, the top of the
page says **Bot online as** your bot's name, and in Discord your bot shows as
online.

If the token ever leaks, choose **Reset Token** again and paste the new token
into BB. The old one stops working at once.

---

## Part 6. Your channel

### 15. Copy two IDs from Discord

BB needs your channel's ID and your own Discord ID. Discord shows them once
Developer Mode is on.

1. In Discord, open **User Settings** (the gear next to your name, bottom
   left) → **Advanced**, and turn on **Developer Mode**.
2. Right-click your bot's channel and choose **Copy Channel ID**. Paste it
   somewhere you can find it, such as a note.
3. Right-click your own name, in the member list or on one of your messages,
   and choose **Copy User ID**. Keep it too.


**You should see:** two long numbers of 17 to 20 digits. These are not
secrets.

### 16. Tell BB who you are

1. In BB, open Settings → **Discord Notifications**.
2. Paste your user ID into **Owner's Discord user ID**, then click outside the
   box.

**You should see:** on the **Discord intake** page, the "Owner's Discord ID not
set" warning is gone.

### 17. Paste Peter's Jev key

Jev reads each message and decides which kind of work it is. It uses a
TypeSafe key that Peter lends you; usage bills to his TypeSafe account, and he
changes the key when someone stops working with him.

1. Peter sends you the key himself, privately. Do not ask for it in a shared
   channel, and do not forward it to anyone.
2. In BB, open Settings → **Discord Notifications**.
3. Find **TypeSafe API key for Jev**. Click in its box, paste (⌘ V), then
   click anywhere outside the box.

The setup command never asks for this key and cannot read it. Until the key
is in, your bot still answers, but it routes only a message that names its
kind of work, such as `#ui`, and the setup command reminds you on a
line that starts with `•`.

**You should see:** the **TypeSafe API key for Jev** box shows `[set]`, and
on the **Discord intake** page the "No TypeSafe key" warning is gone.

### 18. Add your channel

A channel in BB needs a BB project. If you added none in step 5, add one now:
Settings → **Projects** → **Add a project**, and choose a folder. Any folder
works for this first test, such as a new folder named `Factory` in Documents.

1. In BB, open **Discord intake** from the bar on the left and choose **New
   channel**.
2. Fill in:
   - **Name**: the channel's name, for example `factory`.
   - **Area**: one line about what you ask for there, for example
     `Small website fixes`.
   - **BB project**: your project.
3. Choose **Add channel**.
4. On the channel's page, under **Where**, paste your channel ID into
   **Discord channel ID**.
5. Under **Who can use this channel**, paste your user ID into **Allowed
   Discord users** and choose **Add**.
6. Choose **Save**.

**You should see:** your channel in the list on the left of the Discord intake
page, and at the top of the page, **Bot online as** your bot, reading 1
channel.

### 19. Add yourself to People

Your bot answers only people it knows, so add yourself.

1. On the **Discord intake** page, open the **People** tab and choose **Add
   person** at the top.
2. Fill in **Discord user ID** (yours) and **Name**, and choose **Add person**.
3. On your new record, under **Their machine**, choose this Mac as
   **Machine** and tick your project under **Projects they may use**. Choose
   **Save**.

**You should see:** your name on the People tab.

---

## Part 7. The first message

### 20. Send your bot a first message

In your Discord channel, send:

```text
fix the typo on the login page #dry
```

If the Jev key is not in yet (step 17), name the kind of work yourself:

```text
fix the typo on the login page #ui #dry
```

**You should see:** within a few seconds, your bot opens a thread under your
message and replies in it. The reply is a dry run: it names the kind of work
your message is, such as `ui`, and the agent seat that would take it.
It starts nothing. When Jev is not sure, the message goes to `general`; the
bot does not ask you to pick.

Then run the setup command from step 9 once more. It should say your bot has
read your message, and its last line should now be:

```text
This Mac is past the setup and on Part 8 of the Factory setup guide: runs on npi-manager. Start it when Peter says so.
```

From now on the command also checks what Part 8 needs, so it may show a `✗`
about npi-manager or Codex. That is expected. Its **Next:** then starts with
**Part 8, when Peter says so**: leave it until Peter tells you to start
Part 8.

You are set up.

#### Which sign-in each kind of work needs

The routing file has four kinds of work. Each goes to one seat, and each
seat names the model it runs on.

| Kind of work | What it covers | Seat | Runs on |
| --- | --- | --- | --- |
| `ui` | Any screen work, small or large | ui-author | Opus 5.5, high, on Claude |
| `complex-backend` | Migrations with RLS or privileged functions, ledger and costing math, sync, METRC, concurrency, and performance | hard-backend | Gemini 4 Neon on Antigravity; without it, Opus 5.5, high, on Claude |
| `long-horizon` | An epic, or a delivery over several pull requests | lead | Gemini 4 Neon on Antigravity; without it, Fable 5.2, high, on Claude |
| `general` | Everything else: bugs, chores, tests, reviews, planning, docs and questions | general | Opus 5.5, high, on Claude |

Peter runs `complex-backend` and `long-horizon` on Gemini 4 Neon through
Antigravity. You most likely have no Antigravity in your BB, so those two
seats run on their fallback instead: Opus 5.5 for `complex-backend` and
Fable 5.2 for `long-horizon`, both on Claude. Leave the Neon seats as they
are; the fallback takes over by itself.

When a seat cannot run and neither can its fallback, if it has one, for
example because Claude is at its usage limit, a run started from Discord
uses a last resort: the first model BB lists on a provider you are signed in
to, Claude first, then Codex (once you sign in to it in Part 8), then
Antigravity. The bot's **Started**
reply names the seat it meant and the model that ran. Any reasoning level BB
lists for a model is allowed, low included.

Your bot only replies for now, so every kind of work routes with Claude
alone, before Part 8.

> **[Coming next: routing that updates itself.]** Today your copy of the
> routing file changes only when you run the setup command again. Your bot
> picking up a newer one on its own, and Jev's kinds of work as files in the
> repository, come next.

---

## Part 8. Runs on npi-manager

Start this part when Peter tells you to.

A run works like this. In BB, you ask for a change to npi-manager in a
thread. Agents build it on your Mac, check it on your Mac, and open a **draft
pull request** on GitHub. The run stops there. Peter reviews the pull request,
marks it ready, and is the only one who merges. Before he merges, his merge
queue checks it again from GitHub; it does not reuse your checks.

Your Mac needs 16 GB of memory or more and 40 GB of free disk space. A run
with the full database checks can take 2 to 4 hours. Keep your Mac awake,
plugged in and online, with Docker Desktop running, until the run opens its
draft pull request.

Your Discord bot does not start runs. Start them from a BB thread.

### 21. Get access to npi-manager

Peter invites you to `peterkimpk1/NPI-manager`. Accept the invitation GitHub
emails you, or accept it on the
[npi-manager invitation page](https://github.com/peterkimpk1/NPI-manager/invitations).

**You should see:**
[github.com/peterkimpk1/NPI-manager](https://github.com/peterkimpk1/NPI-manager)
opens in your browser instead of showing "404".

### 22. Add npi-manager to BB

1. In Terminal, run:

   ```sh
   gh repo clone peterkimpk1/NPI-manager ~/Projects/npi-manager
   ```

   It copies the repository into a folder named `npi-manager`, inside
   `Projects` in your home folder. It takes a few minutes.
2. In BB, open Settings → **Projects** → **Add a project**, and choose that
   folder.

Never put a file named `.env`, `.env.local` or anything like it into this
folder, and never ask anyone for a database password. Runs use a database
that lives in Docker on your Mac.

**You should see:** npi-manager in BB's list of projects.

### 23. Install the Codex command and sign in

Every run ends with a review by Codex, OpenAI's coding agent. npi-manager
accepts only some versions of its command; this guide uses 0.173.0.

1. In Terminal, run:

   ```sh
   npm install -g @openai/codex@0.173.0
   ```

2. Then run:

   ```sh
   codex login
   ```

   It opens your browser. Sign in there with your ChatGPT account; Peter
   tells you which account to use.

**You should see:** `codex --version` prints `codex-cli 0.173.0`, and
`codex login status` prints `Logged in using ChatGPT`. Run the setup command
from step 9 again; its **Next:** now ends in **Check this Mac for runs**. If
it ends in **Wait for Peter to say the machine check is ready**, the check is
not in npi-manager yet; Peter tells you when it is.

### 24. Check this Mac for runs

1. In BB, choose **New thread**. Pick **npi-manager** as its project, and a
   new worktree as the place it runs.
2. Send:

   ```text
   Run npm run machine:preflight and tell me what it says.
   ```

The check only reads your Mac. It starts no database or browser and installs
nothing.

**You should see:** a list of checks. Each one passes, fails with what to do,
or says **not checked** for something only a real run can test, such as the
browser that takes screenshots. If one fails, ask the same thread to fix it
and run the check again. A fix that needs you, such as a sign-in, says what
to do.

If the thread says npi-manager has no script named `machine:preflight`, stop
and tell Peter. Do not ask the thread to write one.

### 25. Your first run

1. In BB, start a new thread in npi-manager, in a new worktree, the same way
   as step 24.
2. Ask for one small change in plain words. Say where it is, what is wrong
   and what it should be, in this shape:
   `On the <page> page, <what is wrong>. Make it <what it should be>.`
3. Let it work, and answer in the thread if it asks you something.

The thread follows npi-manager's rules for contributors: it opens the pull
request as a draft and leaves it a draft, writes nothing to Peter's task
list, and skips the steps that belong to Peter (his machines, his merge queue
and deploys), saying so in the pull request.

**You should see:** a draft pull request among
[npi-manager's pull requests](https://github.com/peterkimpk1/NPI-manager/pulls),
with the checks it ran on your Mac and its Codex review. In BB, the
**Factory** page lists your run, started outside intake. Peter takes it from
there; GitHub does not let anyone but him merge.

---

## Part 9. Start runs from Hermes

Start this part after Part 8, when Peter tells you to.

Hermes, or another app on your Mac that speaks MCP, can start runs for you
through BB. It must not call `bb thread spawn`. A thread started that way
never passes through your bot: nothing records who asked for it, and the
Factory page lists it as **Outside intake**. Hermes calls the Discord
plugin's `start` command instead. Your bot posts the request in your channel
as its own message, and from there it is your own Discord message: the same
kind of work, seat, start gate, Discord thread and card as if you had typed
it.

The `start` command goes through your bot. So it needs your bot online
(step 18), your People record with this Mac and npi-manager (step 19), and
**Start runs from Discord** on in the Discord Notifications settings (it is on
unless you turned it off).

### 26. Turn on BB's MCP server

1. In Terminal, run:

   ```sh
   bb plugin enable bb--mcp
   ```

2. Then run:

   ```sh
   bb mcp status
   ```

**You should see:** two addresses. Hermes uses the **Local** one, which
starts `http://127.0.0.1:` and ends `/api/v1/plugins/bb--mcp/http/mcp`. Only
apps on this Mac can reach it.

An app with this address and its key can do anything the `bb` command can:
read every thread, and start and message agents that change files on this
Mac. Give it only to Hermes.

### 27. Connect Hermes to BB

1. Put BB's local key where Hermes reads its secrets. In Terminal, run these
   two lines. They copy the key without showing it:

   ```sh
   DATA_DIR="$(bb status | sed -n 's/^Data dir: //p')"
   printf 'BB_LOCAL_TOKEN=bbl_%s\n' "$(cat "$DATA_DIR/local-access-token")" >> ~/.hermes/.env
   ```

2. Open `~/.hermes/config.yaml` and add BB under `mcp_servers`, with the
   Local address from step 26 as `url`. If the file already has an
   `mcp_servers:` line, add only the `bb:` entry under it.

   ```yaml
   mcp_servers:
     bb:
       url: "<the Local address from step 26>"
       headers:
         Authorization: "Bearer ${BB_LOCAL_TOKEN}"
   ```

3. In Terminal, run:

   ```sh
   hermes mcp test bb
   ```

   Then, in a Hermes chat, send `/reload mcp`, or start a new chat.

**You should see:** the test connects, and Hermes has BB's three tools:
`search`, `read` and `run`.

### 28. Tell Hermes how to start work

Give Hermes these instructions in its standing instructions, so it follows
them in every chat. Put your own Discord user ID (step 15) and your channel's
name as it is on the **Channels** tab (step 18) in place of the two
`<...>` parts.

```text
When I ask you to start work in BB, never call `bb thread spawn` and never use
BB's thread commands to start a thread. Call BB's `run` tool with this code,
with my request in plain words in place of REQUEST:

return await bb.cli(["discord-notifications", "start", "REQUEST",
  "--person", "<your Discord user ID>", "--channel", "<your channel>", "--json"]);

Send each request once. Then read `state` in the `json` it returns:
- started: tell me the BB thread (`runThreadId`) and the Discord thread
  (`discordThreadId`).
- asked: I pick the kind of work in its Discord thread; that starts it.
- queued, handling or unconfirmed: it is still going. Do not send it again.
- anything else: it did not start. Tell me the state and `why`.
If the call fails, times out or returns nothing, do not send it again. The
request may already be in Discord: tell me to look in my channel.
```

A request is at most 1,800 characters. Put any tags, such as `#dry` or
`#ui`, at its end. A request that quotes a line (a line starting `>`) is
refused.

**Why "send it once":** each call posts a new message, so a second call is a
second request. `start` waits up to 20 seconds for its request to settle,
inside the 25 seconds BB allows a `run` call. A start that takes longer comes
back as "Still being handled" with its request id: it went through.

### 29. Check a request end to end

1. Ask Hermes:

   ```text
   Start work in BB: fix the typo on the login page #dry
   ```

   `#dry` makes it a dry run: it starts nothing.

   **You should see:** in your Discord channel, your bot's message with the
   request and, under it in small print, **Asked through BB for** your name.
   The bot opens a thread under it and replies **Dry run.**, with the kind of
   work and the seat it would take, as in step 20. Hermes says the request
   did not start, with the state `replied`: that is what a dry run ends in.

2. Then ask Hermes for one small real change, in the shape from step 25.

   **You should see:** Hermes names the BB thread and the Discord thread. In
   BB, on the **Factory** page with **All** picked, the run's source reads
   **Discord ·** your name, and its tile says **Started by** your name. It
   is not listed as **Outside intake**.

### What still goes unrecorded

A run started any other way passes through no start gate and records no
request: `bb thread spawn`, **New thread** in BB (as in step 25), another
plugin, or an MCP app that ignores step 28. Nothing stops such a start. The
Discord plugin logs each once, with its machine, provider and model and none
of its text, and counts them on the **Discord intake** page and in
`bb discord-notifications status --json` as `outsideIntake`. The Factory
page lists such a run as **Outside intake**.

---

## If something goes wrong

### The setup command

- **Terminal printed only "To get started with GitHub CLI, please run: gh
  auth login".** Terminal is not signed in to GitHub. Do step 7, then run the
  setup command again.
- **"This computer is outside the Factory's stack"** or **"it has an Intel
  chip".** The Factory is set up only on a Mac with Apple silicon. Ask Peter
  before you go further.
- **"This Mac is outside the Factory's stack. Missing: …".** Run the lines
  under **Next:**; they install what is missing. Then run the setup command
  again. [What you need before you start](#what-you-need-before-you-start)
  lists the whole stack.
- **"Homebrew is installed, but Terminal cannot find it".** Run the line in
  step 1, part 3, then quit and reopen Terminal.
- **"command not found: gh".** Do step 2, quit and reopen Terminal, and try
  again.
- **"Could not download setup/bootstrap.sh"** or **"Ask Peter for access".**
  Your GitHub account cannot open the repositories yet. Check that you
  accepted both invitations (step 8). If you have, send Peter the lines it
  printed.
- **"The bb command is not installed".** Do step 6.
- **"BB is not answering".** Open BB and wait for its window, then run the
  command again.
- **"The setup's routing file … is missing or damaged".** Run the command
  again. If it says the same, send Peter the lines it printed.
- **"Kept your edited routing file".** You or someone on your Mac changed
  `~/.config/bb-factory/registry.json`, so the command left it alone. Saving
  on the **Seats** tab of **Discord intake** counts as a change. To use the
  repository's copy again, delete that file and run the command again. See
  "If you set up before the four kinds of work" below.
- **A line that starts with `•`.** A note, not a step: for example, that the
  Jev key is not in yet (step 17). The setup goes on without it.
- **"Your bot … cannot read its routing file".** Do what **Next:** says:
  delete an edited routing file, or empty a **Routing registry path** you set
  yourself, then run the command again.
- **A `✗` about npi-manager or Codex after you are set up.** That is Part 8.
  Its **Next:** starts with **Part 8, when Peter says so**; leave it until
  Peter tells you to start.
- **"npi-manager's machine check … is not in its main branch yet".** Part 8
  waits for Peter. He tells you when the check is ready.
- **"Your GitHub account cannot open peterkimpk1/NPI-manager yet".** That is
  Part 8: do step 21 when Peter tells you to start it.
- **"The Codex CLI is not installed"** or **"is not signed in".** Also Part 8:
  do step 23 when Peter tells you to start it.
- **Anything else with a `✗`.** Do what **Next:** says. If the same thing
  fails twice, send Peter the lines the command printed. They never contain a
  password or token.

### If your bot does not answer

Open **Discord intake** in BB and read the line at the top of the page.

| It says | What to do |
| --- | --- |
| **Bot off** | The token is not in BB. Do step 14. |
| **Bot stopped: The Message Content intent is not enabled…** | Do step 12. Then, in BB, open Settings → **Installed plugins**, turn **Discord Notifications** off and on again, so the bot tries once more. |
| **Bot stopped: Discord rejected the bot token** | The token is wrong or was reset. Do step 14 again with a new token. |
| **Bot stopped: The bot token is not in the shape Discord issues** | Something other than the token was pasted. Do step 14 again. |
| **Intake paused** | In Settings → **Discord Notifications**, turn off **Pause Discord intake**. |
| **Bot online as …, reads 0 channels** | Do step 18. |
| **Bot online as …, reads 1 channel**, but no reply | See below. |

If the bot is online but does not reply to you:

- Check that the **Discord channel ID** on your channel's page is the ID of
  the channel you are writing in.
- Check that your user ID is under **Allowed Discord users** on that page,
  and that you are on the **People** tab.
- Send a new message. The bot does not read edited messages, Discord replies,
  forwards or quotes, or anything sent while intake was paused.
- If the bot never shows up in your server's member list, the invite left
  out the **bot** scope. Do step 13 again and tick **bot** under **Scopes**.
- If the bot is in your server but not in your channel's member list, or
  cannot reply there, the channel blocks it. This is usual for a private
  channel. Do step 13, part 7: add the bot under **Edit Channel** →
  **Permissions** → **Add members or roles**, and allow the eight
  permissions.

---

## Running the setup command again

Run the line from step 9 whenever you like. It changes only what is not done
yet:

- It installs a plugin that is missing, and updates a plugin that has a new
  version on GitHub. When it updates one, it says so.
- It writes a starting setting only while that setting still has the
  plugin's own default. A setting you changed stays as you set it, and the
  command says it kept it.
- It updates your routing file when the repository has a newer one, unless
  you edited yours. Then it keeps yours and says so in one line; it never
  overwrites your copy without telling you.
- It never touches your tokens or the Jev key. It cannot read them.

### If you set up before the four kinds of work

Before 2026-12-10 the routing file had five seats and nine kinds of work,
such as `ui-small`, `triage` and `chore`. The new one has the four kinds in
"Which sign-in each kind of work needs" (Part 7). To take it:

1. Run the setup command from step 9. It updates Discord Notifications when
   GitHub has a newer version, then your routing file.
2. If it says `Routing file updated to the repository's (routing v2, 4
   seats).`, you are done.
3. If it says `Kept your edited routing file`, your copy was changed, for
   example on the **Seats** tab. Move your copy aside, so you still have it:

   ```sh
   mv ~/.config/bb-factory/registry.json ~/.config/bb-factory/registry.json.mine
   ```

   Then run the setup command again. It should say `Routing file copied to
   ~/.config/bb-factory/registry.json (routing v2, 4 seats).` To keep a
   change you had made, make it again on the **Seats** tab.

From then on, tag a message with one of the four kinds, such as `#general`,
instead of an old one such as `#chore`.

---

## What is yours and what is shared

- **Yours:** your BB, its settings, your Claude and Codex sign-ins, your
  Discord bot and its token, your channels and your People list. Peter cannot
  see them, and you cannot see his.
- **Your bot reads only your channels**: the ones on your Discord intake page.
  Peter's bot reads only his.
- **In a shared channel**, if you and Peter ever add the same Discord channel,
  each bot answers only the people on its own People tab. That is why
  **People without a record** on a channel is **Stay silent** by default.
- **Shared:** the GitHub repositories and their pull requests. Your work
  reaches the Factory as a pull request, and only Peter merges.
- **Shared from the repository:** the routing file. Everyone starts from the
  same one, and the setup command keeps your copy up to date unless you
  edited it.
- **Lent by Peter:** the Jev key. Jev's usage bills to his TypeSafe account,
  and he changes the key when someone stops working with him. Keep it in BB
  only.

> **[Coming later: the Learning seed.]** The bot's Learning tab starts empty
> in your BB. A shared starting set of labelled examples is coming.
>
> **[Coming later: run cards that name their owner.]** On the Factory's Runs
> page, the runs you start read "you". Cards that name whose run it is, once
> runs from several people appear together, are coming.


---

## For Peter

### Pictures to take

The guide's Discord steps are text only for now (Peter, 2026-12-03). A
picture can go beside its step later. Take these while you create your own
bot. Never show a token: take D6 before you press Reset Token, and crop out
email addresses and private server names.

| Slot | Step | The picture |
| --- | --- | --- |
| D1 | 11 | "Create an application" box, name typed, terms ticked |
| D2 | 12 | Bot → Privileged Gateway Intents, only Message Content Intent on, Save Changes bar showing |
| D3 | 13 | OAuth2 → OAuth2 URL Generator, only "bot" ticked in Scopes |
| D4 | 13 | Bot Permissions with the eight boxes ticked, Generated URL below |
| D5 | 13 | Discord's "Add to server" page, a server chosen, before Authorize |
| D6 | 14 | Bot → Token section before Reset Token is pressed (no token visible) |
| D7 | 15 | Discord User Settings → Advanced, Developer Mode on |
| D8 | 15 | Right-click menu on a channel showing Copy Channel ID |

### The stack

The stack in [What you need before you start](#what-you-need-before-you-start)
is the `stack` list in `setup/defaults.json`: the macOS floor, the apps and the
commands, each with how it is installed. The setup command checks it first and
stops a Mac outside it. Change the list there, and this section of the guide
with it. It holds the tools on your MacBook that npi-manager's own scripts
call. It leaves out Vercel (deploys, which only you run), and ffmpeg and bun,
which few scripts call. Add any of them to the list if collaborators need
them.

Codex is not in the stack: the setup does not need it. Part 8 installs the
Codex CLI at the version in `project.codex` of `setup/defaults.json`, which
is 0.173.0, the newest that npi-manager's review admits on main as of
2026-12-03 (`CODEX_REVIEW_CLI_VERSIONS` in
`scripts/dev/lib/codex-review-rollout.mjs`: 0.171.0, 0.172.0 and 0.173.0).
When the review admits a newer one, change `project.codex` and step 23
together. Who pays for each collaborator's ChatGPT account is yours to tell
them; the guide names no plan or price.

### The routing file

`setup/registry.json` has the same seats, work types and fallbacks as the
four-bucket registry you approved on NM-3756 (2026-12-10); only its `source`
line differs from the copy on the mini. Its own sha256 is
`22f041a7876480b8…`. Its Neon seats are as you set them; a collaborator
without Antigravity runs them on their fallbacks, Opus 5.5 and Fable 5.2, or
on the last resort. The setup copies it to `~/.config/bb-factory/registry.json` and sets Discord Notifications'
`registryPath` to it. A `.sha256` file beside the copy records what the
setup wrote last, so a later run updates a copy nobody changed and keeps one
the person edited. To change everyone's routing, change this file. The bot
reloading it on a pull, and Jev's work types as files, are the next slice.

### Placeholders in this guide

| Placeholder | Where | Waiting on |
| --- | --- | --- |
| Learning seed | What is yours and what is shared | The Learning seed |
| Run cards that name their owner | What is yours and what is shared | Run cards that name their owner |
| Part 8's machine check (`npm run machine:preflight`) | Step 24 | npi-manager #3974 (NM-3475), being brought up to date and requalified under NM-3515 |
| The Discord plugin's `start` command | Part 9, steps 28 and 29 | bb-plugin-discord-notifications #50 (NM-3933). Until it is merged and installed, `start` is an unknown command. Recheck Part 9 if its name or options change before it merges |
