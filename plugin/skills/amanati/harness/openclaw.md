# OpenClaw

From OpenClaw's docs on 07-12-2026; it has not run this skill. `SKILL.md` needs only a shell, so nothing here is required reading.

- **Where the skill goes.** `~/.agents/skills/amanati/`, read in its default state only (not when `OPENCLAW_STATE_DIR` names another).
- **Questions.** Its question tool is `ask_user`, in a primary session; elsewhere ask in plain text. Its docs forbid a credential as an answer, and setup asks for none.
- **Not set up.** No hook is shipped: `setup.ts show` says when there is no profile.
- **The dashboard** is the local page (`reference/dashboard.md`); OpenClaw makes no page of the user's own.
- **Long runs.** Its limit on a command is not in its docs: when one of `SKILL.md` § Long runs is cut off, run it in the background.
