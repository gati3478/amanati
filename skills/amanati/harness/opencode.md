# opencode

From opencode's docs on 07-12-2026; it has not run this skill. `SKILL.md` needs only a shell, so nothing here is required reading.

- **Where the skill goes.** `~/.agents/skills/amanati/`, `~/.config/opencode/skills/` or `~/.claude/skills/`.
- **Questions.** Its question tool is `question`: a setup question's own words as the question, its y, n or choices as the options. A client without the interactive form cancels it: ask in plain text there.
- **Not set up.** No hook is shipped: `setup.ts show` says when there is no profile.
- **The dashboard** is the local page (`reference/dashboard.md`); opencode makes no page of the user's own.
- **Long runs.** Its limit on a command is not in its docs: when one of `SKILL.md` § Long runs is cut off, run it in the background.
