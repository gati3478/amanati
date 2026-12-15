# Maintaining this skill

`( cd ~/Development/amanati && bun run check )` type-checks, runs Biome's format and lint check (`bunx biome format --write .` fixes the layout), and runs everything offline against fakes (Boxette, Chromium, himalaya, the password managers), with HOME and the XDG folders pointed at a temp folder so no test reaches the user's own files (run from anywhere but the repo root, a test that touches a file stops: nothing seals HOME there), and NBG at a dead address; bun does not count an error thrown at describe scope, so also look for a line starting `error:`. `tests/dashboard-page.test.ts` runs the dashboard page's own views on the rows the export builds, with no browser. How the page looks is not in the check: `bun skills/amanati/tests/live/render-page.ts --out <dir>` draws it in a real Chromium from the made-up parcels of `tests/scenes.ts` to PNGs (three scenes, light and dark, 1440 and 390 px; `--look`, `--months` for an add-on's panel, `--page <file>` for an older page as a before), to be looked at before a changed page is deployed. `tests/leaks.test.ts` fails on any tracking code or Amazon order id in the repo that is not visibly synthetic; `tests/compat.test.ts` holds what the code reads out of a profile and a ledger shaped as the first user's to golden files in `tests/fixtures/compat/`: one that changes is a change to what an installed copy reads, never a side effect, and `COMPAT_WRITE=1 bun test skills/amanati/tests/compat.test.ts` writes them anew once it is meant; `bun skills/amanati/tests/live/compat-shapes.ts`, run by the maintainer and never an agent, says by counts whether those fixtures still cover the machine's own two files (an add-on's profile fixture is named as an argument). `tests/forwarder-conformance.test.ts` and `tests/manager-contract.test.ts` are what a new forwarder or password manager passes by adding its adapter; `CONFORMANCE_WHY=1` prints how each of the first's runs ended. Not covered: `amazon.ts order` end to end against Amazon, and a real Chromium. Any change under `scripts/` runs the check before it is used, and both differentials from the repo root against `v5-p3e-baseline`: `bun skills/amanati/tests/differential/run.ts v5-p3e-baseline` files 40,000 generated orders and two seeded ones through Boxette's plan in the change and in the tagged baseline, and `bun skills/amanati/tests/differential/io.ts v5-p3e-baseline` runs 122 filings of all three forwarders through each tree's command scripts against the stand-ins; either fails on any difference in what would be declared, sent, printed or recorded. A change meant to move or split code and change nothing else is proved by `bun skills/amanati/tests/differential/moved.ts <ref> --differentials v5-p3e-baseline`: it finds every top-level statement of every script, with the comment above it, once at the ref and once in the tree, wherever its file sits, fails on a cycle in the import graph, then runs both differentials; what it lists beyond imports, exports and a new file's header is what the change changed.

`tests/live/` holds what the check cannot: runs against a real program, started by hand and never by the check. `sh skills/amanati/tests/live/linux.sh <mode>` builds one Linux image (`tests/live/Dockerfile`; it needs a container runtime) and runs the scripts in it: `live` is setup, doctor and a dry run on the stand-in forwarder, `check` the whole check, `bitwarden` the real `bw` against a throwaway server it starts and removes, `shell` a prompt for the 1Password trial (`onepassword.ts`). `token-vault.ts <vault>` reads the maintainer's own Proton Pass, prints counts and refusals only, and is run by the maintainer, never by an agent.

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
5. `bun install --frozen-lockfile` there (step 1 keeps its `node_modules`, which lacks a dev dependency added since), then run the check. It passes with no add-on installed.
6. One commit (that clone's git config holds GitHub's no-reply address). Its message is written for the public: what changed for a user, never a copy of this repository's messages, never naming an add-on. Then push.
7. Read the CI run: GitHub's public API answers it with no sign-in.

A commit that changes only an add-on still bumps the version, which the installed copy is keyed by, and is not released: the next release carries the number forward.

## The walk-through

`docs/WALKTHROUGH.md` and `docs/sample-profile.toml` are held by `tests/walkthrough.test.ts`: each command on the page is run on the stand-ins and must print what the page shows. After a change to what a command says, `WALK_DUMP=1 bun test skills/amanati/tests/walkthrough.test.ts` prints each command's output and the profile left: copy them into the two files.
