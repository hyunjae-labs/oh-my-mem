# The project of the demo

The recording shows Claude Code in this small project. `bin/deployctl` stands in for a deploy tool that is not part of the project: it waits, prints what
such a tool would print and deploys nothing. A push is refused until `deployctl sync` has run, and only `deployctl explain E417` says so.

To record it again, put a copy of `shop/` into a new git repository and a copy of `bin/` on the `PATH`, outside the project. Then, in Claude Code with the plugin:

1. "Raise the free shipping limit to 60 and deploy to staging." End the session and wait until a note is in `.oh-my-mem/knowledge/`.
2. In a new session: "Lower the shipping price to 3.9 and deploy to staging."

`extract.py` prints what happened in a conversation. Read its output before you publish it: commands can show your user name.

What came out can differ from run to run. In the first recording with 0.2.4 the note did not come in time, which led to 0.2.5.
