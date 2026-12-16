// No real tracking code, order id or parcel id in the repo: tests and docs use synthetic ones, visibly
// so (a run of zeros, or a counting pattern), and only a code's last four digits may be real.

import { expect, test } from "bun:test";
import { FORWARDERS } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { EXPORT_IGNORE, releaseFiles } from "./released.ts";

const ORDER_AFTER_HASH = /#[A-Z]{0,4}-?\d{6,}\b/g; // a shop's order after # ("#M0000000001", "#MPR-0000001")
// A forwarder's parcel id, after "parcel " or as the ledger names it ("boxette:"), for each
// forwarder of the registry.
const PARCEL_ID = new RegExp(`\\b(?:parcel |${FORWARDERS.map((f) => `${f.id}:`).join("|")})\\d{6,8}\\b`, "g");
const SHAPES = [
  /\b9[2-5]\d{18,24}\b/g, // USPS, bare or behind 420 + ZIP
  /\b1Z[0-9A-Z]{16}\b/g, // UPS
  /\bTBA\d{9,12}\b/g, // Amazon Logistics
  /\b\d{3}-\d{7}-\d{7}\b/g, // an Amazon order
  ORDER_AFTER_HASH,
  PARCEL_ID,
];
const SYNTHETIC = /0{6,}|1234567|7654321|^1Z999AA1/;
// A palette's colours are "#" and six hex digits, some of them all digits: in the
// dashboard's looks, and there alone, that shape is no order.
const PALETTE = /\/dashboard\/(look|looks\/[\w-]+)\.json$/;

test("a parcel id is seen under every forwarder of the registry", () => {
  expect(FORWARDERS.length).toBeGreaterThan(0);
  for (const { id } of FORWARDERS) {
    expect(`${id}:7654321`.match(PARCEL_ID)).toEqual([`${id}:7654321`]);
  }

  expect("parcel 7654321".match(PARCEL_ID)).toEqual(["parcel 7654321"]);
  expect("elsewhere:7654321".match(PARCEL_ID)).toBeNull();
});

test("a file a release leaves out is not read, and every other file is", async () => {
  const root = (await Bun.$`git rev-parse --show-toplevel`.cwd(import.meta.dir).text()).trim();
  const attributes = Bun.file(`${root}/.gitattributes`);
  const all = await releaseFiles(root);
  expect(all).toContain("README.md");
  expect(all).toContain("plugin/skills/amanati/SKILL.md");
  if (await attributes.exists()) {
    const leftOut = (await attributes.text()).split("\n").flatMap((line) => {
      const [path, ...marks] = line.trim().split(/\s+/);
      return marks.includes(EXPORT_IGNORE) ? [path] : [];
    });
    expect(leftOut.length).toBeGreaterThan(0);
    expect(all.filter((f) => leftOut.some((path) => f === path || f.startsWith(`${path}/`)))).toEqual([]);
  }
});

test("every tracking code, order id and parcel id in the repo is synthetic", async () => {
  const root = (await Bun.$`git rev-parse --show-toplevel`.cwd(import.meta.dir).text()).trim();
  const all = await releaseFiles(root);
  expect(all.length).toBeGreaterThan(50);
  const real: string[] = [];
  for (const f of all) {
    const text = await Bun.file(`${root}/${f}`).text();
    for (const shape of SHAPES.filter((s) => !(s === ORDER_AFTER_HASH && PALETTE.test(f)))) {
      for (const m of text.matchAll(shape)) {
        if (!SYNTHETIC.test(m[0])) {
          real.push(`${f}: …${m[0].slice(-4)}`);
        }
      }
    }
  }

  expect(real).toEqual([]);
});

// The skill is written for whoever runs it: no shipped file names the people who wrote it, but
// the licence and the plugin's two manifests, where the author is named on purpose (07-12-2026).
const NAMES_THE_AUTHOR = ["LICENSE", "plugin/.claude-plugin/plugin.json", ".claude-plugin/marketplace.json"];

test("no tracked file but the licence and the manifests names a person who committed to the repo", async () => {
  const root = (await Bun.$`git rev-parse --show-toplevel`.cwd(import.meta.dir).text()).trim();
  const names = [...new Set((await Bun.$`git log --format=%an`.cwd(root).text()).split(/\s+/).filter((w) => w.length > 2))];
  expect(names.length).toBeGreaterThan(0);
  const all = (await releaseFiles(root)).filter((f) => !NAMES_THE_AUTHOR.includes(f));
  const named: string[] = [];
  for (const f of all) {
    const text = await Bun.file(`${root}/${f}`).text();
    if (names.some((n) => new RegExp(`\\b${n}\\b`, "i").test(text))) {
      named.push(f);
    }
  }

  expect(named).toEqual([]);
});

// What a visitor reads first says nothing of an add-on: the one there is keeps one person's
// spending sheet, and no release carries it (ruled 30-11-2026).
const FIRST_READ = ["README.md", "plugin/.claude-plugin/plugin.json", ".claude-plugin/marketplace.json"];
const OF_THE_ADDON = /spending|planner|\bsheets?\b|\badd-?ons?\b/i;

test("the README and the manifests say nothing of an add-on or its sheet", async () => {
  const root = (await Bun.$`git rev-parse --show-toplevel`.cwd(import.meta.dir).text()).trim();
  const said: string[] = [];
  for (const f of FIRST_READ) {
    (await Bun.file(`${root}/${f}`).text()).split("\n").forEach((line, i) => {
      if (OF_THE_ADDON.test(line)) {
        said.push(`${f}:${i + 1}`);
      }
    });
  }

  expect(said).toEqual([]);
});

// The core names no add-on's product. A release's files say "an add-on" where one has a part, and
// never what the first one is for (the plan's ADDON-5 and ADDON-6, 12-12-2026). The files that
// may, each with why: a new one is added here by name, never by a wider pattern.
const OF_THE_SHEET = /spending|planner|\bsheets?\b/i;
const MAY_NAME_THE_SHEET: Record<string, string> = {
  "plugin/skills/amanati/docs/DESIGN.md": "dated decisions, kept as they were written",
  "plugin/skills/amanati/forwarders/usa2georgia-rulings.md": "dated rulings, kept as they were written",
  "tests/leaks.test.ts": "this rule's own words",
  "tests/addon-words.ts": "the first add-on's id and file names, said once for the tests that hold the core silent without it",
  "tests/layers.test.ts": "holds that no core script is the sheet's or imports one, so it names them",
  "tests/harness-neutral.test.ts": "lists a harness's own tool names, a Sheets connector among them, as words the skill may not say",
};
const TEXT = /\.(ts|md|json|toml|html|sh|yml|yaml|css|txt|snap)$/;

test("no file a release carries names the sheet, but those listed by name with why", async () => {
  const root = (await Bun.$`git rev-parse --show-toplevel`.cwd(import.meta.dir).text()).trim();
  const said: string[] = [];
  for (const f of (await releaseFiles(root)).filter((f) => TEXT.test(f) && !(f in MAY_NAME_THE_SHEET))) {
    (await Bun.file(`${root}/${f}`).text()).split("\n").forEach((line, i) => {
      if (OF_THE_SHEET.test(line)) {
        said.push(`${f}:${i + 1}`);
      }
    });
  }

  expect(said).toEqual([]);
  // An entry whose file is gone or says nothing of it is a hole in the list.
  for (const f of Object.keys(MAY_NAME_THE_SHEET)) {
    expect(OF_THE_SHEET.test(await Bun.file(`${root}/${f}`).text()), f).toBe(true);
  }
});
