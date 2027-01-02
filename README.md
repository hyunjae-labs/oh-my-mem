<h1 align="center">oh-my-mem</h1>

<h2 align="center">Since day one, not one memory it couldn’t find.</h2>

<p align="center"><b>You forget. Your Claude remembers.</b><br>
oh-my-mem remembers every conversation you have with Claude Code. Ask about something you said in passing three months ago, and Claude finds it. If the first search misses, it tries again in other words.</p>

<p align="center"><a href="https://github.com/hyunjae-labs/oh-my-mem/blob/main/README.ko.md">한국어</a> · <a href="#install">Install</a> · <a href="docs/GUIDE.md">Guide</a> · <a href="docs/DESIGN.md">How it was tested</a> · <a href="https://github.com/hyunjae-labs/oh-my-mem/blob/main/CHANGELOG.md">Changelog</a></p>

<p align="center"><img src="https://raw.githubusercontent.com/hyunjae-labs/oh-my-mem/main/docs/demo/demo.gif" width="830" alt="In session 1 a deploy is refused with E417 and Claude finds out that it has to sync first. oh-my-mem writes a note. In session 2, a new conversation, it hands Claude the note, and Claude syncs before it deploys."></p>

<p align="center"><sub>A real run, cut to the steps that matter. <a href="https://github.com/hyunjae-labs/oh-my-mem/blob/main/docs/demo/README.md">How it was recorded, and the runs that went otherwise</a></sub></p>

## Install

```bash
claude plugin install oh-my-mem --marketplace hyunjae-labs/clauder
```

Then start a new session and work as usual. At the end of your first answer Claude asks once whether to download the local search model (about 400 MB, once from Hugging Face) and turn on background note-taking; say yes once and there is nothing else to look after.

It needs Claude Code 2.1.292 or later, Python 3.8 or later and Node.js 22.16 or later, on macOS or Linux. [clauder](https://github.com/hyunjae-labs/clauder) is the author's list of plugins.

<details><summary>Inside a session, or with an older Claude Code</summary>

```
/plugin marketplace add hyunjae-labs/clauder
/plugin install oh-my-mem@clauder
/reload-plugins
```

</details>

## What changes

> **Monday.** A deploy keeps failing. You and Claude dig until you find out that it has to sync first. Fixed, window closed.
>
> **After you close it.** What you found out stays as a memory: "here, sync before you deploy."
>
> **Three weeks later, a new session.** You say "deploy it." You have forgotten. Claude still knows, and takes care of the sync.

That is an example; the recording above shows a real run. What you get:

- **Every past conversation, one question away.** Ask in your own words, and Claude searches all of them by words and by meaning, months back and across projects, also those with Codex CLI and Antigravity CLI.
- **Nothing expires.** In the terminal, Claude Code [deletes conversations after 30 days](https://code.claude.com/docs/en/settings-reference#cleanupperioddays) unless you change a setting. oh-my-mem keeps them.
- **What you learn adds up.** The reason for a decision, a trap, a fix that worked, how you like things done.
- **You pick up where you stopped.** When the work connects to something you have been through, Claude has that memory to work from, and you do not explain it again.
- **The memory is yours.** Notes and the search index are files on your computer.

Questions that work:

- "How did we fix the login error last month?"
- "Why did we decide against Redis for the queue?"
- "What did I work on last Tuesday?"

## Does it help?

oh-my-mem scored **94 out of 100** on [LongMemEval](https://github.com/xiaowu0162/LongMemEval), a public test of long-term memory for AI.

<sub>Measured with an early version, the 0.1.0 prototype. <a href="docs/DESIGN.md#results">Test conditions and full results</a></sub>

## How it works

1. **It writes the note.** After you worked, Sonnet reads the conversation in the background and keeps what the next session would have to find out again: a trap, a method, a decision, a preference, each with its reason.
2. **It finds the moment.** With each message, a search on your computer hands Claude up to five lines that fit. After each command it compares what Claude is doing with the steps that each note is about, and for a match Sonnet is asked whether the note really applies now.
3. **It steps in.** Only then does the note go to Claude, with the result of the next command. That is about 2 notes in 100 commands; the rest of the time it stays quiet.

## Claude Code already has a memory. Why this?

| | Claude Code's [auto memory](https://code.claude.com/docs/en/memory) | oh-my-mem |
| :- | :- | :- |
| **Past conversations** | Not part of it | All of them, kept and found by words and by meaning |
| **Who writes it down** | Claude, when it thinks of it while working | A background worker that reads every conversation afterwards |
| **When Claude sees a note** | At the start: the first 200 lines or 25 KB of `MEMORY.md`. Other files when Claude decides to open them | With your message, and after the commands that the note is about |
| **What it costs** | Nothing to set up, on by default | Background calls on your plan, 1 to 2 GB of memory while you work |

Both work side by side.

## What it costs, and what leaves your computer

- **Cost:** no API key and no extra bill. It uses your Claude plan: 4 to 12 short Sonnet calls in 100 commands and about 16 in 100 messages (about $0.01 each at API prices), about $0.07 for every 12,000 characters of conversation that it reads, and about $0.10 when it finds a lesson. [All calls](docs/GUIDE.md#what-it-costs)
- **Privacy:** notes and the search index are files on your computer. Parts of your conversations and notes go to Claude through your own plan, as your work does anyway. Nothing is sent to the author.
- **Your files:** it never edits your global `CLAUDE.md`, and asks before every line in a project's `CLAUDE.md`. It does add to Claude Code's own memory of a project. [What it may change](docs/GUIDE.md#what-it-may-change)

## More

[Guide](docs/GUIDE.md): settings, [known limits](docs/GUIDE.md#known-limits), correcting and deleting notes, sharing them with a team, coming from [scribe](https://github.com/hyunjae-labs/scribe) and [lore](https://github.com/hyunjae-labs/lore) · [What is stored where](docs/DATA.md) · [Contributing](https://github.com/hyunjae-labs/oh-my-mem/blob/main/CONTRIBUTING.md)

Also here: `npx repeat-offender` [counts how often Claude repeated a mistake](https://github.com/hyunjae-labs/oh-my-mem/blob/main/repeat-offender/README.md) in your past conversations. It works without the plugin.

Did a note come for nothing, or not come when you needed it? [Tell me](https://github.com/hyunjae-labs/oh-my-mem/issues/new?template=note.yml). That is the part that needs other people's work to get better.

Built by [hyunjae-labs](https://github.com/hyunjae-labs). Not affiliated with other projects that have similar names. MIT license.
