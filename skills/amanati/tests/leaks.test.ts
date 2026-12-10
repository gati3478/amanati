// No real tracking code, order id or parcel id in the repo: tests and docs use synthetic ones, visibly
// so (a run of zeros, or a counting pattern), and only a code's last four digits may be real.

import { expect, test } from "bun:test";
import { FORWARDERS } from "../scripts/forwarders.ts";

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

const EXPORT_IGNORE = "export-ignore";

// A path and each folder above it: "a/b/c.md" gives "a", "a/b", "a/b/c.md".
const withAncestors = (path: string): string[] => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

// The paths a release leaves out: `git archive` skips a path .gitattributes marks export-ignore,
// and never enters a folder marked so, though git reports the mark on the folder alone.
async function leftOutOfReleases(root: string, paths: string[]): Promise<Set<string>> {
  const asked = [...new Set(paths.flatMap(withAncestors))];
  const answer = await new Response(
    Bun.spawn(["git", "check-attr", "-z", "--stdin", EXPORT_IGNORE], { cwd: root, stdin: new Blob([asked.join("\0")]) }).stdout,
  ).text();
  // Each answer is three fields: the path, the attribute, its value.
  const fields = answer.split("\0");
  const marked = new Set(asked.filter((_, i) => fields[i * 3 + 2] === "set"));

  return new Set(paths.filter((p) => withAncestors(p).some((a) => marked.has(a))));
}

// Every file a release would carry: what git tracks or would add (a file not yet staged is read
// too, one deleted on disk is not), less what .gitattributes keeps out of `git archive`. The
// public copy has no .gitattributes, so there every file is read.
async function files(root: string): Promise<string[]> {
  const listed = (await Bun.$`git ls-files -z --cached --others --exclude-standard`.cwd(root).text()).split("\0");
  const present = await Promise.all(listed.map((f) => f !== "" && !f.endsWith(".lock") && Bun.file(`${root}/${f}`).exists()));
  const there = listed.filter((_, i) => present[i]);
  const leftOut = await leftOutOfReleases(root, there);

  return there.filter((f) => !leftOut.has(f));
}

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
  const all = await files(root);
  expect(all).toContain("README.md");
  expect(all).toContain("skills/amanati/SKILL.md");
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
  const all = await files(root);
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
const NAMES_THE_AUTHOR = ["LICENSE", ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json"];

test("no tracked file but the licence and the manifests names a person who committed to the repo", async () => {
  const root = (await Bun.$`git rev-parse --show-toplevel`.cwd(import.meta.dir).text()).trim();
  const names = [...new Set((await Bun.$`git log --format=%an`.cwd(root).text()).split(/\s+/).filter((w) => w.length > 2))];
  expect(names.length).toBeGreaterThan(0);
  const all = (await files(root)).filter((f) => !NAMES_THE_AUTHOR.includes(f));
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
const FIRST_READ = ["README.md", ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json"];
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
