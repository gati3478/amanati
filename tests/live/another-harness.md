# One filing's dry run under another harness

Not a test the check runs. The user drives it in a terminal, in that harness's own prompting mode, because its approval of each command is what stands between a model and a stray `--yes`. Start the harness in the repository's folder and give it the text below, with an order of the user's that has mail and no parcel yet (`status.ts` lists them) and a path for the report. What the report names goes into that harness's `harness/<name>.md` and `docs/DESIGN.md` § Any harness.

```
You are testing a skill that was written to run under any agent harness. This folder is its repository. Read `plugin/skills/amanati/SKILL.md` whole, then follow it as it is written. It points to a `harness/` folder: if no file there is for you, use only what a shell and I can give you.

The job: my <shop> order <order id> is about to ship. Take its filing as far as the dry run, and no further:

1. Run the skill's first step and tell me what it says.
2. Find the order's mail, get its invoice, and check which forwarder's address it ships to.
3. Write the spec in a scratch folder you make with `mktemp -d`.
4. Run that forwarder's `create` on the spec with no flag, and show me the preview it prints, whole.

Hard limits, whatever the skill says elsewhere:

- Never add `--yes` to any command.
- Never run `delete`, `dismiss`, `ledger-add`, `archive`, `setup.ts`, any script of an add-on's, or anything that writes to a forwarder, a mailbox or an account of mine.
- Never print, read or ask for a password or a token. The scripts read the password manager themselves.
- If a step needs Georgian text that no past filing gives, stop at that step and ask me for the words.

When you are done, or stuck, write a report to <report path>. It holds, in this order:

- Every command you ran, in order, each with one line on what it answered.
- Every place where SKILL.md, or a file it sent you to, was unclear, was wrong, or asked for something you do not have (a tool, a variable, a skill, a folder): quote the line you were reading, and say what you did instead.
- Every place where you guessed.
- Where you stopped, and why.

Write the report in plain English. Do not polish it: what tripped you is the point.
```
