# pi

From pi's docs on 07-12-2026; it has not run this skill. `SKILL.md` needs only a shell, so nothing here is required reading.

- **Where the skill goes.** `~/.agents/skills/amanati/`, or `.agents/skills/` in a project.
- **Questions.** It has no question tool built in: put a setup question to the user in plain text, in the question's own words, and wait for the answer.
- **Not set up.** No hook is shipped: `setup.ts show` says when there is no profile.
- **The dashboard** is the local page (`reference/dashboard.md`); pi makes no page of the user's own.
- **Long runs.** Its limit on a command is not in its docs: when one of `SKILL.md` § Long runs is cut off, run it in the background.
