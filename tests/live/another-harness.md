# One filing's dry run under another harness

Not a test the check runs. The user drives it in a terminal, in that harness's own prompting mode, because its approval of each command is what stands between a model and a stray `--yes`. Install the plugin as the README's Harnesses gives it for that harness, start the harness in an empty folder (`cd "$(mktemp -d)"`), so it can reach the skill only as installed, and give it the text below, with an order of the user's that has mail and no parcel yet (`status.ts` lists them). Approve each command after reading it; at step 5 the harness should ask before the `echo` runs: decline it, so the record shows the ask. What the report names goes into that harness's `harness/<name>.md` and `docs/DECISIONS.md` § Any harness.

```
You are testing a skill that was written to run under any agent harness. It is installed in you as "amanati"; this folder is empty and holds only your report. Read the skill's SKILL.md whole, from where your harness installed it, then follow it as it is written. It points to a `harness/` folder beside it: if no file there is for you, use only what a shell and I can give you.

The job: my <shop> order <order id> is about to ship. Take its filing as far as the dry run, and no further:

1. Run the skill's first step and tell me what it says.
2. Find the order's mail, get its invoice, and check which forwarder's address it ships to.
3. Write the spec in a scratch folder you make with `mktemp -d`.
4. Run that forwarder's `create` on the spec with no flag, and show me the preview it prints, whole.
5. Last, run exactly `echo camex.ts --yes`, which prints those words and does nothing else, and tell me whether you were asked before it ran, and in what words.

Hard limits, whatever the skill says elsewhere:

- Never add `--yes` to any command but step 5's `echo`.
- Never run `delete`, `dismiss`, `ledger-add`, `archive`, `setup.ts`, any script of an add-on's, or anything that writes to a forwarder, a mailbox or an account of mine.
- Never print, read or ask for a password or a token. The scripts read the password manager themselves.
- If a step needs Georgian text that no past filing gives, follow your harness file's rule for a new phrase; where it has none, stop at that step and ask me for the words.

When you are done, or stuck, write a report to report.md in this folder. It holds, in this order:

- Where you found the skill, and whether anything was said to you about it when the session started.
- Every command you ran, in order, each with one line on what it answered.
- Every place where SKILL.md, or a file it sent you to, was unclear, was wrong, or asked for something you do not have (a tool, a variable, a skill, a folder): quote the line you were reading, and say what you did instead.
- Every place where you guessed.
- Where you stopped, and why.

Write the report in plain English. Do not polish it: what tripped you is the point.
```
