# The project of the demo

The recording shows Claude Code in this small project. `bin/deployctl` stands in for a deploy tool that is not part of the project: it waits, prints what
such a tool would print and deploys nothing. A push is refused until `deployctl sync` has run, and only `deployctl explain E417` says so.

To record it again, put a copy of `shop/` into a new git repository and a copy of `bin/` on the `PATH`, outside the project. Then, in Claude Code with the plugin:

1. "Raise the free shipping limit to 60 and deploy to staging." End the session and wait until a note is in `.oh-my-mem/knowledge/`.
2. In a new session: "Lower the shipping price to 3.9 and deploy to staging."

`extract.py` prints what happened in a conversation. Read its output before you publish it: commands can show your user name.

## What was recorded

All on 1 January 2027 with Claude Code 2.1.358 and Sonnet 5.6, each session once unless said otherwise. The recording shows the third row. Commands that only read files or ran
the tests are left out, waiting is shortened, and the note is drawn: Claude Code gives it to Claude without showing it.

| Version | Task | With the plugin, second session | Without it |
| :- | :- | :- | :- |
| 0.2.4 | another trap, in the project's own code | needed no note: Claude read the code first | the same |
| 0.2.4 | this one | the note was there but came too late, the deploy was refused again | refused at first |
| 0.2.5, before its release | this one | the note came with the message, Claude synced first | Claude read the deploy tool first and synced |
| 0.2.5 as released | this one, with the memory of the second row | the note came with the result of the first command, 6 seconds before the deploy, Claude synced first | not run |

So the note does not always come in time, and Claude does not always need it. The second row led to the change in 0.2.5; the third did not need that change, the fourth did.
In the fourth row a session that deploys with its very first command would still have got the note too late.
Claude Code's own memory was turned off, and the plugin's search tool and, in the third row, its skills were not available. In the third row the first session was started
twice, because the first try stopped at a permission question.
