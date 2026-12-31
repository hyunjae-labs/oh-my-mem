# oh-my-mem

**Long-term memory for Claude Code.** It writes down what your sessions learn, puts the few records that fit beside your messages and Claude's commands, and searches your past conversations. The records are kept on your computer. [한국어 README](README.ko.md) · [Changelog](CHANGELOG.md)

```
/plugin marketplace add hyunjae-labs/clauder
/plugin install oh-my-mem@clauder
/reload-plugins
```

[clauder](https://github.com/hyunjae-labs/clauder) is the list of the author's plugins; when you have it already, the second line is enough.

It needs Python 3.8 or later and Node.js 22.16 or later. The first search downloads an embedding model (about 400 MB) from Hugging Face.

**What leaves your computer:** parts of your conversations and notes go to Claude, through your own plan, to be written down and to decide which note is needed ([what it costs](#what-it-costs)). They go to OpenRouter only if you choose a model there. Searching happens on your computer, and nothing is sent to the author.

oh-my-mem merges two plugins, [scribe](https://github.com/hyunjae-labs/scribe) (notes) and [lore](https://github.com/hyunjae-labs/lore) (conversation search), and takes over what they stored.

## What it does

**While you work**
- **Beside a message** it puts up to five lines from earlier work that fit it: dated facts and notes, found by their words and by their meaning. This takes about 0.7 seconds.
- **Beside a command** it shows the note that the step is about, with the beginning of its text. The search compares what Claude is doing with the steps of work that were noted for each note, by meaning, by words and by clues that are rare in your work. In the background Sonnet then decides whether a note is really needed, and it comes with the next command. In 100 tool calls about two notes come, each once until the conversation is compacted.

The search runs on your computer: under 0.1 seconds for each command. The embedding model stays loaded while you work (1 to 2 GB of memory) and ends after ten quiet minutes.

**After you worked**
- A background worker reads what is new: every tenth turn, when a conversation is compacted and when it ends. It keeps **facts** (one dated line each, only with a quote that really stands in the conversation) and **notes** (a trap, a method, a decision, a preference, with the reason). A note that turned out wrong is corrected, not added to.
- When 40 notes are new or changed, or after a month, they are compared with the others by meaning. Of two that say the same one stands for both; the other stays as a file and can be brought back. Two that contradict each other are left, and Claude tells you once.

**When you ask**
- `search_past` finds notes, facts and passages of past Claude Code, Codex CLI and Antigravity CLI conversations, by words and by meaning, in any mix of languages.
- `/oh-my-mem:mem-review` records something now, merges notes, or goes through what waits for you. `/oh-my-mem:mem-index` shows and changes which projects are searched.

How it decides, and what was measured: [docs/DESIGN.md](docs/DESIGN.md).

## What was measured

| | Version | Result |
| :- | :- | :- |
| 104 moments of past sessions: notes that came beside a command | 0.2.2 | 73 of 271 (27%) were not needed; before, in 0.2.1, 123 of 310 (40%) |
| 42 of these moments that needed a note | 0.2.2 | it came 30 times |
| Merging notes that say the same, 647 notes | 0.2.3 | 7 of 12 pairs that a second model had found, no wrong merge |

All of it is measured on the records of one person, graded by a model. Yours can differ. Methods and more numbers: [docs/DESIGN.md](docs/DESIGN.md).

## What it costs

Claude is only called in the background, through your own plan (`claude -p`, without tools or your settings):

| Call | When | At API prices |
| :- | :- | :- |
| Reading a conversation | per 12,000 characters of new text | about $0.07 |
| Deciding about notes | when a lesson was found | about $0.10 |
| Search words for notes | once per six new or taken-over notes, up to 30 notes at a time | about $0.05 |
| Comparing notes that are close | once per five pairs and once before merges; 647 notes had 138 pairs, later runs only look at new notes | about $0.03 |
| Deciding whether a note is needed | 4 to 12 times in 100 tool calls | about $0.01 |

## What it may change

| | By itself | You are asked first |
| :- | :- | :- |
| Notes of the project (`.oh-my-mem/knowledge/`) and shared notes (`~/.oh-my-mem/shared/`) | new ones and corrections; the original is kept in `history/` | |
| Claude Code's memory of the project | new entries and corrections, with your own words quoted | |
| A rule that forbids something, or a line that quotes you | only when newer words of yours say otherwise | |
| The project's CLAUDE.md / AGENTS.md | | every line |
| The global `~/.claude/CLAUDE.md` | never | never |

Text that looks like a password or a key is not written. A session without a project folder, such as a thread of a Claude project, keeps its notes with the shared ones. Its facts, and the notes that are only about its matter, are marked with the Claude project they come from and count less in the others.

`knowledge/` is made for git, so a team can share it. The rest of `.oh-my-mem/` hides itself from git.

## Coming from scribe and lore

At its first start oh-my-mem copies the notes of scribe and the conversations of lore, also those whose transcripts Claude Code has deleted since. Nothing of the two is changed. Then turn them off, or both will take notes and both will search:

```
/plugin disable scribe
/plugin disable lore
```

Facts are drawn from new conversations. To read earlier ones of a project too (see first how many calls it takes, then add `--yes`):

```bash
python3 <plugin folder>/scripts/omm.py --project . learn --days 14
```

## Look at it, correct it, delete it

`omm.py` is in the plugin's `scripts/` folder; Claude runs it for you when you ask.

```
omm.py facts [words]        facts of this project, with their ids       omm.py forget <id>   delete facts
omm.py search <words>       notes                                       omm.py decide        changes that wait for you
omm.py tidy --dry-run       notes that say the same, only shown         omm.py tidy --undo <name>   bring one back
```

Notes are Markdown files: edit or delete them as you like. To remove everything, delete `~/.oh-my-mem` and the `.oh-my-mem` folders of your projects. Files and tables: [docs/DATA.md](docs/DATA.md).

## Settings

**The model that decides whether a note is needed** is an option of the plugin. Ask Claude to change it, pick it in `/config` in the terminal, or run:

```
echo '{"gate_model": "opus"}' | claude plugin configure oh-my-mem@clauder --values-stdin
```

| `gate_model` | |
| :- | :- |
| `sonnet` | the default, on your Claude plan |
| `opus` | brings more notes that fit, for twice the usage |
| `0` | nobody: clear matches come at once, unclear ones do not come |
| `maker/model` | a model at [OpenRouter](https://openrouter.ai), such as `google/gemini-3.5-flash-lite`. It costs money there and spares your plan. The key is the environment variable `OPENROUTER_API_KEY`, or a line `OPENROUTER_API_KEY=...` in the file that the option `openrouter_key_file` names |

A model at OpenRouter gets the beginning of your last message, the last steps with their commands, and the beginnings of up to three notes. Keys, passwords, e-mail addresses and long numbers are removed first, and every request asks for a provider that stores nothing and does not train on it. Google may still keep what its abuse check flags for up to 90 days. When the model does not answer, Sonnet decides for the next ten minutes, and Claude tells you once a day.

The rest are environment variables, for example in the `env` part of `~/.claude/settings.json`:

| Variable | Default | |
| :- | :- | :- |
| `OMM_AUTO_NOTES` | `1` | `0`: candidates for notes wait for `/oh-my-mem:mem-review`; facts are still kept |
| `OMM_WORKER_MODEL`, `OMM_CURATOR_MODEL` | `sonnet` | who reads, who decides |
| `OMM_HOME` | `~/.oh-my-mem` | where everything outside your projects is kept |
| `OMM_INDEX` | `1` | `0`: conversations are not indexed by themselves |

Shared notes lie outside your projects, so Claude Code asks before Claude opens one. To allow it for good, add this to `permissions.allow` in the same file: `"Read(~/.oh-my-mem/shared/**)"`.

## Known limits

- The numbers were chosen on Korean and English work. Other languages work by the same rules but were not measured.
- Tested on macOS and Linux. The hooks have a Windows path that nobody has tried yet.
- A record is a claim from its date. The background worker does not check it against your code.

## The npm package

`oh-my-mem` on npm holds the same files. The plugin does not need it. It is there for other tools that speak MCP: `npx -y oh-my-mem` starts the search server (`search_past`, `read_past` and the index), without the notes that come by themselves.

Built by [hyunjae-labs](https://github.com/hyunjae-labs). Not affiliated with other projects that have similar names. MIT license.
