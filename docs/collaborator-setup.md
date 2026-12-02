# Factory setup guide

This guide sets up your own BB on your own Mac, with the Factory and your own
Discord bot. At the end you send your bot a message in Discord and it answers
you.

Everything here runs on your Mac and belongs to you: your BB, your Claude
account, your Discord bot and its token. The only things you share with Peter
are the GitHub repositories and their pull requests. Peter is the only person
who merges.

It takes about an hour. Do the steps in order. Each step ends with what you
should see when it worked. If you see something else, stop there and look at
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
> anyone, Peter included. Other sign-ins happen in your browser. The one token
> you handle, your Discord bot's, goes only into BB's settings (step 14).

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

It checks your Mac's stack, BB, GitHub and Claude Code, installs both plugins into your BB,
writes their starting settings, and tells you the one thing to do next. The
first time, installing takes a few minutes.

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
✓ Factory settings: 1 setting already as the repository sets it.
✓ Discord Notifications settings: set notifyStops = false; 1 setting already as the repository sets it.
✓ Claude Code is signed in as you@example.com (Max).
✗ Your Discord bot is not set up yet.

Next: Create your own Discord bot and give BB its token
  Follow “Create your Discord bot” in the Factory setup guide.
  Paste the token only into BB: Settings → Discord Notifications → Discord bot token.
  Never paste it into Terminal, a chat or a message.

You can run the setup command again at any time. It only does what is not done yet, and brings both plugins up to date.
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

> **[Picture D1, to come]** The "Create an application" box with a name typed
> in and the terms box ticked.

**You should see:** your application's **General Information** page, with its
name at the top.

### 12. Turn on Message Content

The bot needs to read the words of the messages you send it.

1. In the menu on the left, choose **Bot**.
2. Scroll to **Privileged Gateway Intents**.
3. Turn on **Message Content Intent**. Leave **Presence Intent** and
   **Server Members Intent** off.
4. Choose **Save Changes** in the bar at the bottom.

> **[Picture D2, to come]** The Bot page's Privileged Gateway Intents, with
> only Message Content Intent turned on and the Save Changes bar showing.

**You should see:** Message Content Intent stays on after you reload the page.

### 13. Invite the bot to your server

1. In the menu on the left, choose **OAuth2**.
2. Under **OAuth2 URL Generator**, tick **bot** in **Scopes**. Tick nothing
   else there.
3. In **Bot Permissions**, which appears below, tick these five:
   - **View Channels**
   - **Send Messages**
   - **Create Public Threads**
   - **Send Messages in Threads**
   - **Read Message History**
4. If it shows **Integration Type**, choose **Guild Install**.
5. At the bottom, copy the **Generated URL** and open it in your browser.
6. Under **Add to server**, choose your server, then **Continue**, then
   **Authorize**.

> **[Picture D3, to come]** OAuth2 URL Generator with only "bot" ticked in
> Scopes.
>
> **[Picture D4, to come]** Bot Permissions with the five boxes ticked, and
> the Generated URL below.
>
> **[Picture D5, to come]** Discord's "Add to server" page with a server
> chosen, before Authorize.

**You should see:** your bot in your server's member list, shown as offline.
It comes online in the next step.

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

> **[Picture D6, to come]** The Bot page's Token section *before* Reset Token
> is pressed, showing the Reset Token button and no token.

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

> **[Picture D7, to come]** Discord's User Settings → Advanced, with Developer
> Mode turned on.
>
> **[Picture D8, to come]** The right-click menu on a channel, with Copy
> Channel ID at the bottom.

**You should see:** two long numbers of 17 to 20 digits. These are not
secrets.

### 16. Tell BB who you are

1. In BB, open Settings → **Discord Notifications**.
2. Paste your user ID into **Owner's Discord user ID**, then click outside the
   box.

**You should see:** on the **Discord intake** page, the "Owner's Discord ID not
set" warning is gone.

### 17. Add your channel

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

### 18. Add yourself to People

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

### 19. Send your bot a first message

Run the setup command from step 9 once more. Its last step should now be:

```text
Next: Send your bot a first message
```

In your Discord channel, send:

```text
fix the typo on the login page #dry
```

**You should see:** within a few seconds, your bot opens a thread under your
message and replies in it. The reply is a dry run: it says what would happen
and starts nothing.

> **[Coming later: routing setup.]** Until the routing setup is shared from
> the repository, the reply says: "**No route.** The bot could not read its
> routing setup, so it cannot route this." That reply still shows your bot
> works: it read your message in your channel and answered you. When the
> routing setup arrives, the same message gets a reply that names the route.

You are set up.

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
| **Bot online as …, reads 0 channels** | Do step 17. |
| **Bot online as …, reads 1 channel**, but no reply | See below. |

If the bot is online but does not reply to you:

- Check that the **Discord channel ID** on your channel's page is the ID of
  the channel you are writing in.
- Check that your user ID is under **Allowed Discord users** on that page,
  and that you are on the **People** tab.
- Send a new message. The bot does not read edited messages, Discord replies,
  forwards or quotes, or anything sent while intake was paused.
- If the bot never shows up in your server, do step 13 again.
- If the bot is in your server but cannot reply, the channel may block it.
  In Discord, open the channel's settings → **Permissions**, and let your
  bot View Channel, Send Messages, Create Public Threads, Send Messages in
  Threads and Read Message History.

---

## Running the setup command again

Run the line from step 9 whenever you like. It changes only what is not done
yet:

- It installs a plugin that is missing, and updates a plugin that has a new
  version on GitHub. When it updates one, it says so.
- It writes a starting setting only while that setting still has the
  plugin's own default. A setting you changed stays as you set it, and the
  command says it kept it.
- It never touches your tokens. It cannot read them.

---

## What is yours and what is shared

- **Yours:** your BB, its settings, your Claude account, your Discord bot and
  its token, your channels and your People list. Peter cannot see them, and
  you cannot see his.
- **Your bot reads only your channels**: the ones on your Discord intake page.
  Peter's bot reads only his.
- **In a shared channel**, if you and Peter ever add the same Discord channel,
  each bot answers only the people on its own People tab. That is why
  **People without a record** on a channel is **Stay silent** by default.
- **Shared:** the GitHub repositories and their pull requests. Your work
  reaches the Factory as a pull request, and only Peter merges.

> **[Coming later: the Learning seed.]** The bot's Learning tab starts empty
> in your BB. A shared starting set of labelled examples is coming.
>
> **[Coming later: run cards that name their owner.]** On the Factory's Runs
> page, the runs you start read "you". Cards that name whose run it is, once
> runs from several people appear together, are coming.
>
> **[Coming later: checks and screenshots on your Mac.]** This guide does not
> set up a project's own checks, tests or screenshots on your Mac, or the
> Node.js version a project may ask for. That is a separate guide.

---

## For Peter

### Pictures to take

Take these while you create your own bot. Never show a token: take D6 before
you press Reset Token, and crop out email addresses and private server names.

| Slot | Step | The picture |
| --- | --- | --- |
| D1 | 11 | "Create an application" box, name typed, terms ticked |
| D2 | 12 | Bot → Privileged Gateway Intents, only Message Content Intent on, Save Changes bar showing |
| D3 | 13 | OAuth2 → OAuth2 URL Generator, only "bot" ticked in Scopes |
| D4 | 13 | Bot Permissions with the five boxes ticked, Generated URL below |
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
call. It leaves out Codex (a separate paid account), Vercel (deploys, which
only you run), and ffmpeg and bun, which few scripts call. Add any of them to
the list if collaborators need them.

### Placeholders in this guide

| Placeholder | Where | Waiting on |
| --- | --- | --- |
| Routing setup | Step 19 | Repository-backed configuration, which includes the routing registry the bot reads |
| Learning seed | What is yours and what is shared | The Learning seed |
| Run cards that name their owner | What is yours and what is shared | Run cards that name their owner |
| Checks and screenshots on a collaborator's Mac | What is yours and what is shared | NM-3475, waiting on NM-3478 |
