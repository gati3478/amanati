// What a user meets is held to docs/VOICE.md: one reader a line, a question that says what its
// answer does, budgets that are a question tool's own, a fix that is a command or an action. Each
// surface is read as it is printed, on the stand-ins of tests/setup-world.ts where it takes a run.

import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FORWARDER_TABLES } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { question as gmailQuestion } from "../plugin/skills/amanati/scripts/setup/gmail-step.ts";
import { REPO_ROOT, SKILL_ROOT } from "./harness.ts";
import { named, stopWorlds, stored, world } from "./setup-world.ts";

const read = (...path: string[]): string => readFileSync(join(SKILL_ROOT, ...path), "utf8");
// The maintainer's docs sit at the repository's top.
const inRepo = (...path: string[]): string => readFileSync(join(REPO_ROOT, ...path), "utf8");
const words = (text: string): number => text.trim().split(/\s+/).length;

const VOICE = "docs/VOICE.md";
const VOICE_WORDS_MAX = 400;
const PAIRS = 6;
const TALKING = "## Talking to the user";
const TALKING_WORDS_MAX = 60;

// A section of a page: from its heading to the next of its level.
function section(page: string, heading: string): string | null {
  const from = page.indexOf(`${heading}\n`);
  if (from < 0) {
    return null;
  }

  const body = page.slice(from + heading.length);
  const next = body.search(/\n## /);
  return (next < 0 ? body : body.slice(0, next)).trim();
}

test(`${VOICE} is ${VOICE_WORDS_MAX} words at most, with its rules, its glossary and ${PAIRS} before-and-after pairs`, () => {
  const page = inRepo(VOICE);
  expect(words(page)).toBeLessThanOrEqual(VOICE_WORDS_MAX);
  expect(section(page, "## Rules")).not.toBeNull();
  expect(section(page, "## One word per thing")).not.toBeNull();
  const pairs = section(page, "## Before and after") ?? "";
  expect([...pairs.matchAll(/^before {2}/gm)].length).toBe(PAIRS);
  expect([...pairs.matchAll(/^after {3}/gm)].length).toBe(PAIRS);
});

// Phase 3e's onboarding rule, with pairs from a first run: a found login said, a missing program offered.
test(`${VOICE} has the onboarding rule, and pairs from a first run`, () => {
  const page = inRepo(VOICE);
  expect(section(page, "## Rules")).toMatch(/^\d\. \*\*Onboarding names the thing, the action and what follows\.\*\*/m);
  const pairs = section(page, "## Before and after") ?? "";
  expect(pairs).toContain("found by its address");
  expect(pairs).toContain("install it now?");
});

test(`SKILL.md says how to talk to the user, in ${TALKING_WORDS_MAX} words at most`, () => {
  const said = section(read("SKILL.md"), TALKING);
  expect(said).not.toBeNull();
  expect(words(said!)).toBeLessThanOrEqual(TALKING_WORDS_MAX);
  // What follows the dash in a status line is the agent's: said where the agent reads status.
  expect(said).toContain(" — ");
  expect(read("reference", "status.md")).toContain("after ` — `");
});

test("the guide to adding a forwarder sends its questions to the voice page", () => {
  expect(inRepo("docs", "ADDING-A-FORWARDER.md")).toContain(`\`${VOICE}\``);
});

// --- setup's questions ---------------------------------------------------------------------------

const ASK_WORDS_MAX = 16;
const WHY_WORDS_MAX = 14;
const ANSWER_WORDS_MAX = 10;
const YES_OR_NO_MAX = 4; // a question tool takes four questions a call
const KEY_PRESS = /\bEnter\b|\bpress\b/i;

afterEach(stopWorlds);

test("a forwarder's question is one line ending in ?, and its why and what each answer does stay short", () => {
  for (const [id, t] of Object.entries(FORWARDER_TABLES)) {
    for (const q of t.questions) {
      const at = `${id}.${q.key}`;
      expect(q.ask, at).toMatch(/^[^\n]+\?$/);
      expect(words(q.ask), at).toBeLessThanOrEqual(ASK_WORDS_MAX);
      expect(words(q.why ?? ""), at).toBeLessThanOrEqual(WHY_WORDS_MAX);
      for (const does of "yes" in q ? [q.yes, q.no] : []) {
        expect(words(does), at).toBeLessThanOrEqual(ANSWER_WORDS_MAX);
      }
    }
  }
});

test("so do those of the question on a connected Gmail", () => {
  const [ask, why, yes, no, ...rest] = gmailQuestion("ana@gmail.com").split("\n");
  expect(rest).toEqual([]);
  expect(ask).toMatch(/\?$/);
  expect(words(ask!)).toBeLessThanOrEqual(ASK_WORDS_MAX);
  expect(words(why!)).toBeLessThanOrEqual(WHY_WORDS_MAX);
  for (const [answer, does] of [
    ["y", yes!],
    ["n", no!],
  ] as const) {
    expect(does).toStartWith(`  ${answer}  `);
    expect(words(does) - 1).toBeLessThanOrEqual(ANSWER_WORDS_MAX);
  }
});

// A stop as printed: its first line, and each question under its flag.
function stop(err: string): { first: string; questions: string[] } {
  const [first, ...questions] = err.trim().split(/\n\n(?=--)/);
  return { first: first!, questions };
}

const yesOrNo = (question: string): boolean => /\n {4}y {2}/.test(question) && /\n {4}n {2}/.test(question);

test(`every forwarder's first stop fits a question tool: ${YES_OR_NO_MAX} yes-or-no questions at most, the split said where there are several, no key to press`, async () => {
  for (const id of Object.keys(FORWARDER_TABLES)) {
    const w = world();
    // Two logins at its address, so the stop holds a pick beside the forwarder's own questions.
    const at = `https://${FORWARDER_TABLES[id]!.site}`;
    stored(w, { vault: "Personal", title: id, urls: [at] }, { vault: "Shared", title: id, urls: [at] });
    // The real registry: a first stop is before any sign-in, so no forwarder's site is reached.
    const r = await named(w, ["add", "forwarder", id], "undefined");
    const { first, questions } = stop(r.err);
    const asked = questions.filter(yesOrNo).length;
    const typed = questions.length - asked;
    const split = [typed && `${typed} typed`, asked && `${asked} yes or no`].filter(Boolean).join(", ");
    expect(questions.length, id).toBeGreaterThan(0);
    expect(asked, id).toBeLessThanOrEqual(YES_OR_NO_MAX);
    expect(first, id).toBe(
      questions.length === 1
        ? `setup: add forwarder ${id} needs an answer. Put the question to the user, then run it again with every flag.`
        : `setup: add forwarder ${id} needs ${questions.length} answers: ${split}. Put each to the user, then run it again with every flag.`,
    );
    expect(r.err, id).not.toMatch(KEY_PRESS);
  }
});

test("no question of a named command names a key to press", () => {
  for (const script of [
    "setup.ts",
    "setup/draft.ts",
    "setup/install-step.ts",
    "setup/secrets-step.ts",
    "setup/login-step.ts",
    "setup/rulings-step.ts",
    "setup/forwarders-step.ts",
    "setup/mailbox-step.ts",
    "setup/gmail-step.ts",
    "mail/gmail-ask.ts",
    "mail/gmail-find.ts",
    "setup/amazon-step.ts",
    "setup/addon-step.ts",
    "setup/named.ts",
    "setup/setup-io.ts",
    "managers/vault-setup.ts",
    "forwarders/boxette/boxette-profile.ts",
    "managers/manager-proton-pass.ts",
    "managers/manager-1password.ts",
    "managers/manager-bitwarden.ts",
  ]) {
    const strings = [...read("scripts", script).matchAll(/(["`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map((m) => m[2]!);
    expect(
      strings.filter((s) => KEY_PRESS.test(s)),
      script,
    ).toEqual([]);
  }
});

// --- what a script prints --------------------------------------------------------------------------

// What no printed line holds, and why. Read off the scripts' source, their comments left out.
const NEVER_PRINTED: [RegExp, string][] = [
  [/\b(?:reference|forwarders|stores|docs)\/[\w-]+\.md/, "a doc's path: the fix is a command or an action"],
  [/check [\w-]+\.ts against|\w+\.ts lists them/, "a source file"],
  [/tell the user|ask the user/, "an order to the agent inside the user's words"],
  [/the profile has no \[/, "a profile table to edit, where a command adds it"],
  [/GEL line|customs line|\(line \$\{|not in the ledger|additional insurance/, "a word docs/VOICE.md replaced"],
];

const SCRIPTS_AT_LEAST = 80;

test("no script prints a doc's path, a source file, an order to the agent, a table to edit or a word the glossary replaced", () => {
  const found: string[] = [];
  const scripts = readdirSync(join(SKILL_ROOT, "scripts"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  // Every module, its folders walked: a walk of the top alone would pass on the entry scripts.
  expect(scripts.length).toBeGreaterThan(SCRIPTS_AT_LEAST);
  for (const script of scripts) {
    read("scripts", script)
      .split("\n")
      .forEach((line, i) => {
        const code = line.replace(/^\s*\/\/.*$|\s\/\/ .*$/, "");
        for (const [banned, why] of NEVER_PRINTED) {
          if (banned.test(code)) {
            found.push(`${script}:${i + 1} ${why}`);
          }
        }
      });
  }

  expect(found).toEqual([]);
});

// --- a dry run -----------------------------------------------------------------------------------

const DRY_RUN_LINES_MAX = 10;

test(`the walk-through's dry run is ${DRY_RUN_LINES_MAX} lines at most: what a yes approves, not the request`, () => {
  const dryRun = [...inRepo("docs", "WALKTHROUGH.md").matchAll(/```console\n([\s\S]*?)```/g)]
    .map((m) => m[1]!.trimEnd().split("\n"))
    .find((b) => b.at(-1)?.startsWith("nothing sent"));
  expect(dryRun).toBeDefined();
  // Less its `$` line, and the rulings a new profile was given (D17): said once, before the declaration.
  const opening =
    dryRun![1] === "Set for you, until you rule otherwise:" ? dryRun!.findIndex((l, i) => i > 1 && !l.startsWith("  ")) - 1 : 0;
  expect(opening).toBeGreaterThan(0);
  expect(dryRun!.length - 1 - opening).toBeLessThanOrEqual(DRY_RUN_LINES_MAX);
  expect(dryRun!.join("\n")).not.toContain("{");
});
