# Hermes

From Hermes's docs on 07-12-2026; it has not run this skill. `SKILL.md` needs only a shell, so nothing here is required reading.

- **Where the skill goes.** `~/.hermes/skills/amanati/`, or any folder listed under `skills.external_dirs` in `~/.hermes/config.yaml`; it reads `~/.agents/skills` only when listed there.
- **Questions.** Its question tool is `clarify`: up to four choices and its own "Other", or an open question for a login's item or an address.
- **Not set up.** No hook is shipped: `setup.ts show` says when there is no profile. Its session-start hooks return nothing to the model.
- **The dashboard** is the local page (`reference/dashboard.md`); Hermes makes no page of the user's own.
- **Long runs.** Its limit on a command is not in its docs: when one of `SKILL.md` § Long runs is cut off, run it in the background.
