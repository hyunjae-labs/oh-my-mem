# Changelog

[한국어](CHANGELOG.ko.md)

## [Unreleased]

**Claude reads the note before the command it is about.**

- Until now a note came with the result of a command, so the first try could still go wrong. Now a command, an edit or a new file that may change something is held once when Sonnet says that it must not run as it stands because of a note. Claude reads the note, then changes the call or sends it again, and it runs.
- When Sonnet says no, fails or needs more than 8 seconds, the call runs as before. `OMM_HOLD=0` turns this off.
- In 900 past calls none was held, 36 waited for Sonnet for some seconds, and Claude would have read 0.03% more. In 2,764 past calls, 11 mistakes could clearly have been prevented by a note that existed then; this held 1 of them. For most of the others the search did not find the note.

## [0.2.7] - 2027-01-01

**The OpenRouter key goes into the plugin's option.**

- This only matters if you chose a model at OpenRouter in `gate_model`. Enter your key in the option `openrouter_key`: Claude Code keeps it with its own credentials. The environment variable `OPENROUTER_API_KEY` and the option `openrouter_key_file` are no longer read. Until the key is there, Sonnet decides on your Claude plan, and Claude tells you once a day.
- The plugin names its website, privacy page and terms, for its listing in Anthropic's directory.

## [0.2.6] - 2027-01-01

**The search server is listed in the official MCP registry.**

- Its tools now say what they do to your data: four only read, `index` adds to the index, and `manage_projects` can delete conversations from it. Programs that use the server can show this or ask you first.
- The README says where the search model comes from, and gives examples of what you can ask.

### How to update

`claude plugin marketplace update clauder`, then `claude plugin update oh-my-mem@clauder`, and restart open sessions.

## [0.2.5] - 2027-01-01

**A lesson no longer stays away because a fact repeats your message.**

- In a new project, "the user asked to deploy to staging" was kept as a fact. At the next such message it fitted so well that the note with the lesson, which fitted too, was cut off, and Claude ran into the same error again. Now Sonnet looks at such a note in the background, and when it applies it comes with the result of one of the first commands.
- That is about 16 more short questions in 100 messages, at most one for each note in a conversation. None with `gate_model` `0`, and none in headless runs.

### How to update

`claude plugin marketplace update clauder`, then `claude plugin update oh-my-mem@clauder`, and restart open sessions.

## [0.2.4] - 2027-01-01

**First public version.**

- The README says what leaves your computer, and what was measured with which version.
- `oh-my-mem` in a terminal says how to install the plugin; other programs get the search server as before.

## [0.2.3] - 2026-12-31

**Notes that say the same are brought together by themselves.**

- When 40 notes are new or changed, or after a month, they are compared with the others by meaning. Of two that say the same one stands for both, with what the other had more. Nothing is deleted: `omm.py tidy --undo <name>` brings the other back.
- Code checks that no number, path, command, prohibition or quotation of yours is lost, and Sonnet looks a second time for anything lost in plain words. Otherwise both stay.
- Notes that contradict each other are left as they are, and Claude tells you once.
- `omm.py tidy --dry-run` shows what would be done. `OMM_AUTO_NOTES=0` turns it off too.

## [0.2.2] - 2026-12-31

**Fewer notes that are not needed step in while Claude works.**

- A note that the search was sure of came at once, and 4 of 10 only had the same topic. Now Sonnet is asked about every note first: does something in it apply to this step or the next ones? It comes with the next command.
- Sonnet is not asked any more about notes that hardly fit, and asked again about a refused one when it fits clearly later.
- In tests the share of notes that were not needed fell from 40 to 27%, with more needed ones than before (198 instead of 187), 13% less text and 4 instead of 10 questions in 100 commands. With 650 notes it is about 12 instead of 24 questions.
- When no model answers, or `gate_model` is `0`, notes that the search is sure of come at once as before.

**More languages and kinds of work are treated alike.**

- Notes in English got two of their steps of work in Korean, whoever the user was. Now they come in the language in which the user writes.
- Names of source files in more languages (Go, Rust, Java, C, PHP, Ruby and others) count when a search looks at a command.
- Short answers such as "go on" or "thanks" are known in eight more languages.
- The guide for notes no longer names a kind of source that only some work has.

## [0.2.1] - 2026-12-31

**The model that decides about unclear notes can be chosen in the settings.**

- The option `gate_model` takes `sonnet` (the default), `opus`, `haiku`, `0` for nobody, or a model at OpenRouter such as `google/gemini-3.5-flash-lite`. Ask Claude to change it, or pick it in `/config` in the terminal.
- What goes to OpenRouter has keys, passwords, e-mail addresses and long numbers removed, and every request asks for no storage and no training. When the model does not answer, Sonnet stands in and Claude tells you.
- `OMM_GATE` still works and goes before the option.

### How to update

`claude plugin marketplace update clauder`, then `claude plugin update oh-my-mem@clauder`, and restart open sessions.

## [0.2.0] - 2026-12-31

**Notes now step in while Claude works, at the command they are about.**

### What was wrong

- Notes only came with your messages. What a later step needed came by a guess of Sonnet at the message, or not at all.
- That guess, and a check before longer answers ended, used your plan at most messages. In tests they did not make the answers better.

### How it is fixed

- After each command, a search on your computer compares what Claude is doing with the steps of work that are noted for each note, by meaning, words and rare clues. A clear match is shown at once, with the beginning of the note.
- Only for unclear matches Sonnet is asked, in the background, to pick one note or none. `OMM_GATE=opus` brings more notes that fit for twice that usage, `OMM_GATE=0` turns it off.
- Messages are matched by meaning as well as by words. In tests the right note came more often, with half the lines.

### Changed

- Sonnet no longer looks a second time at messages, nor checks answers. `OMM_HELPER`, `OMM_CHECK` and `OMM_HELPER_MODEL` do nothing any more.
- The embedding model stays loaded while you work (1 to 2 GB of memory) and ends after ten quiet minutes.
- Your notes get their steps of work in the background, 30 at each run.

### How to update

`claude plugin marketplace update clauder`, then `claude plugin update oh-my-mem@clauder`, and restart open sessions.

## [0.1.3] - 2026-12-31

- Facts written by a session that was still open on an older version get their Claude project too.

## [0.1.2] - 2026-12-31

**What is learned in one Claude project no longer turns up in the others, and a guess is written down as a guess.**

### What was wrong

- Threads of a Claude project have no folder of their own project. Their facts were kept without saying which project they were about, so a message in one project could get facts of another.
- A cause that was only suspected, a proposal without an answer or a plan could be written down as settled.

### How it is fixed

- Facts from a thread, and shared notes that are only about its matter, are marked with its Claude project and count less in the others. What holds anywhere, such as tools or how you want to be answered, is not marked.
- Facts from before are marked too when their conversation is still there. A copy of `memory.db` from before that is kept next to it as `memory.db.before-0.1.2`.
- The worker writes how sure a thing is and whose words it rests on.

### How to update

`claude plugin marketplace update clauder`, then `claude plugin update oh-my-mem@clauder`.

## [0.1.1] - 2026-12-31

**A project can be taken out of the search again.**

- Taking a project out, and indexing everything anew, ended with an error on a larger history, and the conversations stayed searchable. Both work now. Everyday indexing and search were not affected.

## [0.1.0] - 2026-12-31

First working version: scribe and lore in one plugin.

- **Records come with the message they fit**, up to eight lines, instead of a list of all notes at every session start. A second look in the background finds what the coming steps need, and a longer answer is checked once for a line it left out.
- **Facts**: besides notes, the background worker keeps dated one-line facts, each with a quote that stands in the conversation. `omm.py facts` shows them, `forget` deletes them.
- **`search_past`** answers with notes, facts and passages of past conversations in one go. Words and meaning count, and Korean, Japanese, Chinese and Thai are found inside longer words.
- **Takes over scribe and lore**: notes and conversations are copied at the first start; nothing of the two is changed.
- `omm.py learn` reads conversations from before the plugin was there.
- No native module has to be built: the conversation index uses the SQLite that comes with Node.js 22.16 and later.
- Control characters in a conversation no longer stop the embedding model.

## [0.0.1] - 2026-12-31

- Placeholder that printed links to scribe and lore.
