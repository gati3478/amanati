// No real tracking code, order id or parcel id in the repo: tests and docs use synthetic ones, visibly
// so (a run of zeros, or a counting pattern), and only a code's last four digits may be real.

import { expect, test } from "bun:test";

const ORDER_AFTER_HASH = /#[A-Z]{0,4}-?\d{6,}\b/g; // a shop's order after # ("#M0000000001", "#MPR-0000001")
const SHAPES = [
  /\b9[2-5]\d{18,24}\b/g, // USPS, bare or behind 420 + ZIP
  /\b1Z[0-9A-Z]{16}\b/g, // UPS
  /\bTBA\d{9,12}\b/g, // Amazon Logistics
  /\b\d{3}-\d{7}-\d{7}\b/g, // an Amazon order
  ORDER_AFTER_HASH,
  /\b(?:parcel |boxette:|camex:|usa2georgia:)\d{6,8}\b/g, // a forwarder's parcel id
];
const SYNTHETIC = /0{6,}|1234567|7654321|^1Z999AA1/;
// A palette's colours are "#" and six hex digits, some of them all digits: in the
// dashboard's looks, and there alone, that shape is no order.
const PALETTE = /\/dashboard\/(look|looks\/[\w-]+)\.json$/;

// Every file git tracks or would add: a file not yet staged is read too, one deleted on disk is not.
async function files(root: string): Promise<string[]> {
  const listed = (await Bun.$`git ls-files -z --cached --others --exclude-standard`.cwd(root).text()).split("\0");
  const present = await Promise.all(listed.map((f) => f !== "" && !f.endsWith(".lock") && Bun.file(`${root}/${f}`).exists()));

  return listed.filter((_, i) => present[i]);
}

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
