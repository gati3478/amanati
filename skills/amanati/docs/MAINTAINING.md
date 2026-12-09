# Maintaining this skill

`( cd ~/Development/amanati && bun run check )` type-checks and runs everything offline against fakes (Boxette, Chromium, himalaya, the password managers), with HOME and the XDG folders pointed at a temp folder so no test reaches the user's own files; bun does not count an error thrown at describe scope, so also look for a line starting `error:`. `tests/dashboard-page.test.ts` runs the dashboard page's own views on the rows the export builds, with no browser. `tests/leaks.test.ts` fails on any tracking code or Amazon order id in the repo that is not visibly synthetic; `tests/planner-labels.test.ts` checks the sheet's Georgian labels against `~/Development/spending-planner/scripts/planner.gs` when it is there. Not covered: `amazon.ts order` end to end against Amazon, and a real Chromium. Any change under `scripts/` runs the check before it is used, and `bun skills/amanati/tests/differential/run.ts u3-baseline` from the repo root: it files 40,000 generated orders through the change and through the tagged baseline, and fails on any difference in what would be declared or sent.

A commit that changes the skill bumps `version` in `.claude-plugin/plugin.json` (patch for a fix, minor for a new command or behaviour, major for a change to the profile or ledger format, or an add-on's own): a harness that runs an installed copy sees a change only through it (`harness/` has the update).

Forked from github.com/NodarDavituri/shipping-forwarders at `4064fc4` (21-10-2026); its `f4232cd` taken 16-11-2026.

## Reading a run

Under an agent harness bun prints no `(pass)` lines, and a pipe hides the exit code: read a run's last lines and its exit code, and take test titles from `--reporter=junit`. A mutant the type checker rejects proves nothing about the tests: write each so that it compiles, and run the whole suite against it, never one file. On Linux the check runs as an unprivileged user: as root it fails, because root writes through a read-only file. `claude plugin validate` passes with one warning, that no `network.hosts` is named.

## A change's end

The check green and the differential clean; one commit; the version bump; the installed copy updated (`harness/` has the command) and `scripts/doctor.ts` all good; a release, on the maintainer's yes; `docs/DESIGN.md` true of the code, each closed finding moved out of its § Open into the section that owns it, as a dated decision.

## Releasing

This repository's history holds real order data and is never pushed. The public one, github.com/gati3478/amanati, takes each release as one commit, through a second clone at `~/Development/amanati-public`. `.gitattributes` marks what no release carries `export-ignore`, and `git archive` leaves a marked path out: nothing is deleted by hand.

1. Empty that clone, bar its `.git` and `node_modules`.
2. `git -C ~/Development/amanati archive HEAD | tar -x -C ~/Development/amanati-public`
3. Verify the copy, in that clone: `find . -name parcel-addon.ts -not -path './node_modules/*'` prints nothing, so no add-on came along, and `ls -d .gitattributes docs` finds neither.
4. Read `git status` there: it lists the files the release changed and nothing else.
5. Run the check there. It passes with no add-on installed.
6. One commit (that clone's git config holds GitHub's no-reply address). Its message is written for the public: what changed for a user, never a copy of this repository's messages, never naming an add-on. Then push.
7. Read the CI run: GitHub's public API answers it with no sign-in.

A commit that changes only an add-on still bumps the version, which the installed copy is keyed by, and is not released: the next release carries the number forward.

## The walk-through

`docs/WALKTHROUGH.md` and `docs/sample-profile.toml` are held by `tests/walkthrough.test.ts`: each command on the page is run on the stand-ins and must print what the page shows. After a change to what a command says, `WALK_DUMP=1 bun test skills/amanati/tests/walkthrough.test.ts` prints each command's output and the profile left: copy them into the two files.
