# repeat-offender

[한국어](https://github.com/hyunjae-labs/oh-my-mem/blob/main/repeat-offender/README.ko.md)

**How many times did your Claude make the same mistake again?**

```
npx repeat-offender
```

One command, nothing to set up. It reads the Claude Code conversations that are already on your computer and gives you the number, the list, and this picture:

![A computer in an orange jumpsuit holds a sign with the number of repeated mistakes, next to the list of them](https://raw.githubusercontent.com/hyunjae-labs/oh-my-mem/main/repeat-offender/example.png)

<sub>The picture above is made from invented conversations.</sub>

**Nothing leaves your computer.** No upload, no AI call, no dependencies, no install script. The picture holds only numbers, dates, names of well-known programs such as `sed`, and sentences that are fixed in [charges.mjs](lib/charges.mjs). Your commands, paths and project names are shown in your terminal and nowhere else.

## What counts

A mistake was made *again* when **it had already happened in another conversation before this one began**.

- The first time is free.
- It counts once per conversation, even if Claude ran into it ten times in there.
- "The same" is strict: the same missing command, the same made-up flag of the same program, the same path that is not there.
- Only errors with a name on [the list](lib/charges.mjs) count: a program that is not installed, Linux `sed` on a Mac, an edit of a file that was never read, and so on.

What does not count: failing tests, builds and type checks, bugs in code that is being written, `ls` of a file that may not be there, anything you or a permission rule refused, and copies of old messages in resumed or forked conversations. Errors that a command hid (`|| true`, `| tail`) are not seen. The real number is more likely higher than lower.

Do not take its word for it. This lists every single one with its date and command:

```
npx repeat-offender --why
```

## Options

| | |
| :- | :- |
| `--why` | every counted mistake, with dates and commands |
| `--days 30` | only conversations of the last 30 days |
| `--out card.png` | where to save the picture (default: `repeat-offender.png` in your home folder) |
| `--no-open` | do not open the picture |
| `--json` | the numbers as JSON |

It needs Node.js 18 or later. Claude Code deletes conversations after 30 days unless `cleanupPeriodDays` says otherwise, so for most people the number is about the last month. If your conversations are somewhere else, set `CLAUDE_CONFIG_DIR`.

## Why it keeps happening

Every conversation starts from zero. What went wrong yesterday is in a file on your disk that Claude does not read. [oh-my-mem](https://github.com/hyunjae-labs/oh-my-mem) is a memory for Claude Code: it writes down what a conversation learned and shows Claude the note that fits while it works. This tool lives in the same repository.

MIT license. Built by [hyunjae-labs](https://github.com/hyunjae-labs), not affiliated with Anthropic.
