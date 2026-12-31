# Contributing

Reports are the most useful contribution now, above all these two:

- **A note that came for nothing, or did not come when it was needed.** Everything was measured on the work of one person. [Report it](https://github.com/hyunjae-labs/oh-my-mem/issues/new?template=note.yml) in your own words when the original is private.
- **Windows.** The hooks have a path for it that nobody has tried yet.

Issues in any language are fine. Leave out private notes, conversations and keys: issues are public.

## Changing the code

You need Node.js 22.16 or later and Python 3.8 or later.

```bash
npm ci
npm run build                               # src/ → dist/, which is committed: the plugin runs it as it is
npm test -- --no-file-parallelism           # downloads the embedding model (about 400 MB) at the first run
python3 -m unittest discover -s tests/python
claude --plugin-dir .                       # a session with your copy
```

- `hooks/` and `scripts/` are Python with the standard library only. `src/` is the search server in TypeScript.
- A hook runs beside every command, so it must be quick, and an error in it must never stop a session.
- How notes are picked is in [docs/DESIGN.md](docs/DESIGN.md), with what was tried and did not help. A change to that needs a comparison on work that it was not tuned on.
- What is stored where: [docs/DATA.md](docs/DATA.md).

For a larger change, open an issue first.
