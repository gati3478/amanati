# opencode

From opencode's docs on 16-12-2026 (opencode.ai/docs/skills/, /docs/permissions/); it has not run this skill. `SKILL.md` needs only a shell, so nothing here is required reading.

- **How it comes.** A clone of the repository, named in the user's `opencode.jsonc` under `skills`, with four rules that ask before a command with `--yes` (the README's Harnesses). Without them opencode runs every command unasked.
- **Questions.** Its question tool is `question`: a setup question's own words as the question, its y, n or choices as the options. Its `general` agent may not ask: put a question in plain text there.
- **Not set up.** No hook says so: `setup.ts show` does.
- **The dashboard** is the local page (`reference/dashboard.md`); opencode makes no page of the user's own.
- **Long runs.** Its limit on a command is not in its docs: when one of `SKILL.md` § Long runs is cut off, run it in the background.
