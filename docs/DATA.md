# Where oh-my-mem keeps things

Everything is on this computer, in `~/.oh-my-mem/` (`OMM_HOME` moves it).

| Path | Written by | What |
| :- | :- | :- |
| `shared/*.md` | the background worker, you | notes that hold in every project |
| `<project>/.oh-my-mem/knowledge/*.md` | the background worker, you | notes of one project |
| `memory.db` | Python (`hooks/_omm_index.py`) | dated facts, and the word index of facts and notes |
| `memory.db.backup` | Python | a copy, once a day; it takes over when `memory.db` is damaged |
| `talks.db` | Node (`src/`) | past conversations with their word and meaning index, and the vectors of facts and notes |
| `models/` | Node | the downloaded embedding model, about 400 MB (`OMM_MODELS_DIR` moves it) |
| `config.json` | Node | `excluded_projects`, `embedding_model` |
| `run/` | Python | one small file per session: what it was already told and shown; `gate.failed`: why the chosen model at OpenRouter last gave no answer |
| `habits.json` | Python | up to five lines about what fails again and again, with the kinds of failures they come from |
| `near.sock` | Node | where the process that keeps the embedding model loaded answers the hooks |
| `<folder of a thread>/.oh-my-mem/claude_project` | Python | the id of the Claude project that the thread belongs to, taken from its first message |

Notes are the truth for notes: their rows in `memory.db` are rebuilt from the files. `claude_project: <id>` in the front
matter of a shared note says that it is about the matter of that Claude project only. Facts live only in `memory.db`.
The two databases are apart because facts cannot be made again, while most of `talks.db` can.

## memory.db

```sql
CREATE TABLE records (
  n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,  -- "fact:<n>", "shared/<slug>" or "<project folder>#<slug>"
  kind TEXT NOT NULL,        -- 'note' | 'fact'
  path TEXT, title TEXT,     -- notes only
  desc TEXT NOT NULL,        -- a note: when it matters; a fact: the fact itself
  text TEXT,                 -- a note: its rule, up to 230 characters
  say TEXT,                  -- JSON list: messages in which it is needed
  date TEXT,                 -- YYYY-MM-DD: when it was said, or a note's last update
  proj TEXT,                 -- root folder of its project, or claude:<id> for a Claude project; '' when it holds everywhere
  src TEXT,                  -- session it was drawn from
  hash TEXT, len INTEGER NOT NULL);
CREATE TABLE words (word TEXT, n INTEGER, f INTEGER, PRIMARY KEY (word, n)) WITHOUT ROWID;
```

The other tables are for Python alone: `cues` (messages, commands and errors at which a note is needed, by the hash of the
text they were written for), `tidied` (the text of a note when it was last compared with the others), `cue_tries` (texts for which that failed, and when), `clues` (the strings that bring a note up
while Claude works, by the number of its record; `named` is 1 for a word of its name), `clue_talks` (in how many of the last
conversations each of them stood in a tool call; the row with an empty clue says how many were counted, and when), `folders`
(the state of a folder of notes when it was last read) and `hides` (shared notes that a note of one project replaces, for
that project).

`words.f` is how often a word stands in a record, times the weight of the field: title 4, desc 3, say 2, do 4,
see 2, body 1. `records.len` is the sum of `f`.

### Words

Python and Node must split text the same way (`tests/words.json` holds cases for both):

1. NFKC, then lower case.
2. A run of characters from a script that is written without spaces (or, as Korean, with endings on its words)
   becomes its overlapping pairs of characters, or the character itself when it stands alone. These scripts are
   `\u0e00-\u0eff \u1000-\u109f \u1100-\u11ff \u1780-\u17ff \u3040-\u30ff \u3130-\u318f \u3400-\u4dbf
   \u4e00-\u9fff \uac00-\ud7af \uf900-\ufaff`.
3. A run of other letters and digits (not `_`) of two characters or more is a word.

### Rank

With `N` records, `df` records that hold the word and `avg` the mean of `len`, over the distinct words of the query:

```
score(record) = scale * sum( ln(1 + (N - df + .5) / (df + .5)) * f * 2.2 / (f + 1.2 * (.25 + .75 * len / avg)) )
scale         = ln(1 + 388.5 / 1.5) / ln(1 + (max(4, N) - .5) / 1.5)
```

`scale` keeps the score of a rare word the same however many records there are, so fixed limits work. A record of
another project counts 0.6 of its score.

## talks.db

`projects`, `sessions`, `chunks` (one or more turns of a conversation), `meta`; `talk_words` (FTS5, the words of a chunk
split as above) and `vec_chunks` (sqlite-vec, 384 numbers for each chunk). `vec_records` and `record_vectors(n, id, hash)`
hold the vectors of the records in `memory.db`, `step_vectors(id, hash, vectors)` those of the steps of work noted for each note. A chunk's row id is part of its address, `talk://<session>/<chunk>`, so
nothing renumbers chunks.
