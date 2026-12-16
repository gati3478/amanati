# agy

What agy (the Antigravity CLI) alone has, for the steps `SKILL.md` leaves to the harness. A whole filing's dry run has not been driven under it yet (`docs/DESIGN.md` § Open): until it has, this file holds one ruling.

- **Georgian.** Under agy a new Georgian phrase may be the model's own (ruled 26-11-2026: its model is the one the first user's own tool for Georgian hands its writing to). A phrase of the user's past filings still comes first, and a new one is shown in the dry run, for the user's yes, like every other word of a declaration.
- **Questions.** Its question tool is `ask_question` (multiple choice; from its docs on 07-12-2026, not yet seen in a run).
- **Where the skill goes.** `~/.gemini/config/skills/<skill>/` for every workspace, or `<workspace>/.agents/skills/`; it does not read `~/.agents/skills` (its docs, same day).
- **Not set up.** No hook is shipped for it: `setup.ts show` says when there is no profile. Its `SessionStart` hook (`.agents/hooks.json`) injects steps through an `injectSteps` field, which has not been tried.
