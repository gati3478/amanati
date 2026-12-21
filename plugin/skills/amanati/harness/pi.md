# pi

From pi's docs on 16-12-2026 (github.com/earendil-works/pi, `packages/coding-agent/docs/`), and pi 1.10.0 installing the repository that day. On 21-12-2026 a whole filing's dry run ran under pi 1.10.0, installed that way: mail, an Amazon order read in the browser, and `create`'s preview. `SKILL.md` needs only a shell, so nothing here is required reading.

- **How it comes.** `pi install git:github.com/gati3478/amanati` reads the repository's `package.json`: this skill, and an extension that puts every command with `--yes` to the user in pi's own dialog. pi runs every other command unasked.
- **The yes.** The dialog is the user's: you see none. On their no, the command does not run, and the extension's reason comes back as its error (seen 21-12-2026). Run a `--yes` only after their yes to the dry run, as everywhere.
- **Georgian.** pi carries no tool for Georgian, and its model is whichever the user picks: a new phrase comes from the user.
- **Print or JSON mode** has no one to ask, so the extension blocks a `--yes` there: file from pi's interactive mode.
- **Questions.** It has no question tool built in: put a setup question to the user in plain text, in the question's own words, and wait for the answer.
- **Not set up.** No hook says so: `setup.ts show` does.
- **The dashboard** is the local page (`reference/dashboard.md`); pi makes no page of the user's own.
- **Long runs.** Its bash tool takes a `timeout`: when one of `SKILL.md` § Long runs is cut off, run it in the background.
