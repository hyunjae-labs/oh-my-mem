# How oh-my-mem decides what a session gets

## The parts

```
message ───► notes and facts, by words and by meaning ──► up to 5 lines beside it        no model asked, about 0.7 s
                                                      └─► a note that facts pushed out: Sonnet, then beside one of the first calls
tool call ─► notes, by meaning, words and rare clues ───► up to three that may fit: Sonnet says whether something in one of them applies now
                                                                                      └─► that note beside the next call, or
                                                                                          before this one when it changes something
search_past ► notes and facts, and passages of all past conversations (words + meaning)  when Claude looks something up

turns ─────► worker: Sonnet reads what is new ──► facts ──► memory.db                    in the background
                                               ├─► candidates ──► second call: drop, edit or write notes
                                               └─► for each note, what it is found by: messages, steps, commands, errors
```

A model writes, and a search on this computer hands over: Sonnet decides once, when it writes a note, by what the note is to be
found. Only a call that may change something waits for a model, for 8 seconds
at most; otherwise Sonnet is asked in the background.

Nothing is listed at session start. A list of all notes grows with every note, is read again with every command, and
is cut when it gets long; records that come with the message they fit are not.

## Why it is built this way

These come from tests in December 2026 on past sessions of one person (mostly Korean) and on a public benchmark.
Practice tasks were used to choose the numbers, other tasks to check them. Answers were graded by Opus, which did not
know what an answer had been given.

- **Facts besides notes.** Notes alone answered 57% of the follow-up questions about past work; notes, dated one-line facts
  and the search in past conversations together 83%.
- **What a record is found by.** People ask in other words than records are written in. So each record carries messages
  in which it is needed, written by a model once.
- **Words and meaning, and a fixed limit.** A record's score is what the words give it, divided by a power of the number of
  different words in the message, so that a long message does not match everything, plus how much closer it is in meaning than
  unrelated texts are. The best record must reach a limit; the others must come close to it. On 121 practice questions this
  brought the right note 89 times with 3.1 lines, the words alone 79 times with 4.4; beside real messages it put 2.0 lines
  instead of 4.3.
- **A note behind facts that repeat the message is asked about.** What is far behind the best record is cut, and the best one can be a fact that only
  says that the same was asked before. In a recording with 0.2.4 in a new project this cut off the note with the lesson (7.46, above the limit of
  7.32), and Claude ran into the same error again. On 300 messages of one person it happened 48 times. A reader who did not know which rule had
  brought a note found 22 of these notes to apply, 12 to have only the same topic and 14 to be about something else, the same share as among
  the notes that come by themselves (11 of 24). So Sonnet is asked first: it let 22, 10 and 1 of them through. A higher limit (9.5) kept 18, 9 and
  5 and would have cut the note of the recording again. The answer took 3.2 seconds (median) and comes with the next command that ends, so at
  the first command of a conversation it can be too late.
- **The words count more in some scripts.** Korean, Japanese, Chinese and Thai are split into pairs of characters, so a word
  counts several times; in scripts with spaces the words' part is divided by 0.75 to make up for it.
- **Records of other projects count 0.6.** With 3,800 records of several projects this found the right record for 3 to 6 more
  of 100 tasks.
- **A guess is written as a guess.** The quote that every fact needs shows that something was said, not how sure it was.
  Since 0.1.2 the prompt asks for that. On 28 slices of conversation that were not used to write it, 7 of 578 lines told a
  guess, a proposal or a plan as settled, before 13 of 554; so few that it can still be chance.
- **Threads of a Claude project** run in a folder that the app makes for each of them, so the folder says nothing. The
  project is taken from the messages instead. On 146 messages from threads of four projects, 16 of 493 lines were about
  the matter of another project before this, and none after.
- **A note steps in at the step it is about.** Most notes are needed for a step that no message names. After each tool call three
  signs are weighed for every note: how close what Claude is doing is in meaning to the steps of work that Sonnet noted for the
  note, how many words they share, and how many of the note's clues (tools, hosts, file names, words of its name) stand in the call
  and are rare in the last 240 conversations. The weights come from 622 graded pairs of a step and a note.
- **What is searched with matters most.** With the raw command, or with all that Claude had said before it, meaning brought in notes
  of which 60 to 70% were about something else: half of the commands' text is paths and code, and what was said before is
  often a report about work that is over. Now the search gets the last two sentences, the description that Claude gives with a
  command, and the programs, sites and files in it; and it compares them with steps of work, not with the note itself.
- **A model for what the signs cannot tell.** Until 0.2.1 a clear match (odds of 64%) was shown at once, and between 32 and 64% Sonnet saw the last
  steps and up to three notes in the background and picked one or none. On 104 moments of past
  sessions that were not used to choose anything, with every note that came graded:

  | | notes that came | bear directly on the step | about something else |
  | :- | :- | :- | :- |
  | Clues alone (two rare ones) | 335 | 131 | 59 |
  | The three signs, without a model | 319 | 166 | 10 |
  | with Sonnet for the unclear cases | 314 | 188 | 4 |
  | with Opus for the unclear cases | 357 | 222 | 6 |

  Sonnet is the default. Opus finds more, for twice the usage. The option `gate_model` also takes a model at OpenRouter; none of
  those was measured. Haiku let 61% of the candidates through. A reranker on this computer (Qwen3-Reranker 0.6B) was no better than the clues alone,
  and an embedding model six times as large (Qwen3-Embedding 0.6B) sorted the pairs no better.
- **One question before every note.** Of the notes above that were not needed two thirds had come at once: they had the topic of the
  step but nothing for it, which the three signs cannot tell. Now Sonnet gets every match first, with 700 characters of each note, and
  is asked whether something that the note says applies to this step or the next ones. The question of 0.2.0, with "most of the time
  none is right", kept back half of the needed notes among the clear matches. Three more changes: below odds of 45% nobody is asked, as
  there most questions were asked and fewest notes picked; a note that was refused is asked about again as soon as it becomes a clear
  match, as it was often refused a few steps too early; and Sonnet thinks at medium effort, at about the same price. The numbers were
  chosen on 68 practice moments and then measured on the 104, with every note that came graded:

  | | notes that came | needed | not needed | came at the moments that needed one | questions in 100 calls | characters in 100 calls |
  | :- | :- | :- | :- | :- | :- | :- |
  | 0.2.1, practice | 181 | 121 | 60 (33%) | 13 of 22 | 9.9 | 1,861 |
  | 0.2.2, practice | 151 | 115 | 36 (24%) | 12 of 22 | 3.6 | 1,524 |
  | 0.2.1, the 104 | 310 | 187 | 123 (40%) | 29 of 42 | 10.2 | 1,834 |
  | 0.2.2, the 104 | 271 | 198 | 73 (27%) | 30 of 42 | 3.7 | 1,591 |

  The 104 were used for earlier comparisons too. With 650 notes instead of 390 more notes match: in 902 recent calls there
  were 11.5 questions in 100, by the old rule 23.8. All of this is the work of one person.
- **Before the call, not with its result.** What a hook adds to a call is read with the result, when the mistake has been made; only a refused call is
  read before (Claude Code 2.1.358). So before a call that may change something the model's answer is waited for, and the call is refused once when it must not run
  as it stands. On 12 made-up tasks, each with a trap in a small tool and a note about it among 820 real ones, run twice each with Sonnet 5.6:

  | | fell into the trap | done as the note says |
  | :- | :- | :- |
  | the note beside a later call | 13 of 24 | 16 |
  | the call held | 0 of 24 | 24 |

- **A call that already follows the note is not held.** A held call costs a whole request more, which reads the conversation again. At first every note that
  applied held its call: 13 of 900 past calls from nine sessions of one person, 2.6% more text read, and a reader found one of the 13 calls to lack something. Now the
  model sees the whole call and tells "must not run as it stands" from "can come with the result". Then none of the 900 was held, and the made-up traps were still
  caught. 36 calls waited (median 4.5 seconds, longest 6.4). 20 notes came instead of 15, which is 0.03% more text read. Of 11 notes that had come too late in
  past sessions 9 were about calls that followed them anyway; none of the 11 holds its call now, and one of those calls did lack what its note asks for.
- **Asked again before a change.** A note that was refused beside a harmless call (`dbctl pending`) was not asked about for 40 calls, and the next call (`dbctl migrate`) ran into its trap, twice in 24 tasks. So a
  clear match is asked about again when the call may change something; in the 900 calls that was one question more.
- **Low effort for a call that waits.** On 500 calls it held one call and medium none, and the median wait was 4.0 seconds instead of 5.3.
- **What to do instead.** Notes that only forbid and notes that name the alternative made no difference that a test with 12 tasks could show (Gemini 4 Neon), and 37 of 40 notes name it anyway.
- **Few copies, so a light tidy-up.** The check at writing compares by shared words, and the same lesson in other words gets through. Of 647
  notes of three months Gemini found 12 pairs that say the same, reading the 308 pairs closest in meaning or words; 2 of them were in
  folders that go with their session. Two notes are compared when each is the closest one to the other. That needs no limit that would have
  to fit somebody's notes, and all 10 were among the 138 pairs it gives.
- **A second look before a merge.** Lines are copied as they stand, code refuses when a number, path, command, prohibition or quotation
  would be lost, and another call goes through the hidden note sentence by sentence. Without that call a reviewer (Opus, not part of
  the merge) found a small loss in plain words in 4 of 5 merges, with it in none of 7, and no merge of different lessons either time. Of the
  other 3 pairs one contradicts itself and is told to the user, one lacks more than 1,000 characters, and one is no copy to the reviewer either. In four runs
  the same 5 pairs of shared notes were merged at most, two of them not every time. In 1,838 past commands the merged notes reached
  the limit for a question as often as before (13 times). Whether Claude goes by a merged note as well as before was not measured.
- **Where that comes from.** Reading a merged note back against both sources, and marking contradictions without guessing, is in Anthropic's
  [dreaming example](https://github.com/anthropics/claude-cookbooks/blob/main/managed_agents/CMA_dreaming_with_a_dynamic_workflow.ipynb);
  a merge that loses something is refused in [FadeMem](https://arxiv.org/abs/2601.18642). Memories that a model rewrites again and again
  [get worse](https://arxiv.org/abs/2605.12978), so nothing is written anew here and the originals stay.
- **With its text.** Next to a command the note comes with its first 700 characters. With one line Claude went by the note at 11 of
  27 steps, with the text at 14, and at 6 without the note.
- **Long text only for the best two passages.** With 2,000 tokens of room, two passages whole and then only the user's words
  of the others answered 97% of the practice questions; the same share for all of them 84%.
- **What did not help** and is not here:
  - Until 0.1.3 Sonnet looked a second time at every message that got lines, to guess what the coming steps need. On top of the
    present search it did not make answers better (29 of 40 went by the note that matters, 30 without it), and Claude opened
    needless notes in 8 of 20 messages instead of 3.
  - Until 0.1.3 Sonnet also checked longer answers before they ended. Of 43 checks 7 sent the answer back, and at most 2 of those
    changed what it was worth, for 4.7 seconds each time.
  - A decision model of another vendor as judge: 85.8 against 85.3 without it, within the error.
  - A step in which the small model pointed out the most important lines.

## Results

Measured with the prototype of 0.1.0, before everything that changed since:

| | the prototype | Mem0 2.2.1 | Plain word search |
| :- | :- | :- | :- |
| Public benchmark (LongMemEval-S, 99 questions not used before), 6,000 tokens of memory | 94 | 91 | 82 |
| The same with 2,000 tokens | 91 | 88 | 71 |

This does not show that it is better than Mem0: the difference can be chance (3 points, 95% range −4 to +10). Both ran on one computer with the same models for
answers and grading; Mem0 as its free version, which was helped with the date of each conversation, and it used about
3,000 of the 6,000 tokens. The plugin itself was
checked for the same ranking (951 of 952 lines on 119 messages), not run through the benchmark again.
