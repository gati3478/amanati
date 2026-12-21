# opencode

Seen 21-12-2026 under opencode 2.5.1, signed in to a ChatGPT plan: a whole filing's dry run, nothing filed. `SKILL.md` needs only a shell, so nothing here is required reading.

- **How it comes.** A clone of the repository, named in the user's `opencode.jsonc` under `skills`, with four rules that ask before a command with `--yes` (the README's Harnesses). Without them opencode runs every command unasked; with them it still runs every other command unasked.
- **Where the skill is.** Load it with the `skill` tool: its answer names the skill's folder, and `$S` is that folder's `scripts`. Another copy on the machine, such as Claude Code's plugin cache, is not the one installed here.
- **Questions.** Its question tool is `question`: a setup question's own words as the question, its y, n or choices as the options. Its `general` agent may not ask: put a question in plain text there.
- **Not set up.** No hook says so: `setup.ts show` does.
- **The dashboard** is the local page (`reference/dashboard.md`); opencode makes no page of the user's own.
- **Long runs.** Its limit on a command is not in its docs: when one of `SKILL.md` § Long runs is cut off, run it in the background.
