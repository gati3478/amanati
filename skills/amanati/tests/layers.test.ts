// The layer rule over the import graph: domain modules (pure) import only domain modules; drivers
// (network, browser, password manager, files) and the profile import domain modules, drivers and
// the profile; commands import anything, entry points included only through cli.ts, addon.ts,
// filing.ts, dismiss.ts, ledger-check.ts and checks.ts, the command helpers. No cycle anywhere. A module missing from LAYER fails by name, so a new
// file is placed on purpose. Type-only, re-exported and dynamic imports all count.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SCRIPTS } from "./harness.ts";

type Layer = "domain" | "config" | "driver" | "command";

const LAYER: Record<string, Layer> = {
  "amazon-pages": "domain", "amazon-signin": "domain", "amazon-order": "domain", "boxette-plan": "domain", "boxette-profile": "domain", "boxette-rules": "domain", "camex-plan": "domain", "camex-profile": "domain", "camex-rules": "domain", "usa2georgia-plan": "domain", "usa2georgia-profile": "domain", "usa2georgia-rules": "domain",
  "customs": "domain", "dashboard-data": "domain", "flights": "domain", "dashboard-page": "domain", "eml": "domain", "errors": "domain", "forwarder": "domain",
  "forwarders": "domain", "invoice": "domain", "ledger-entry": "domain", "money": "domain", "order": "domain",
  "parcel": "domain", "toml-check": "domain",
  "track": "domain", "status-items": "domain", "mail-orders": "domain", "mail-search": "domain", "plain": "domain", "calendar": "domain", "credentials": "domain", "ledger-format": "domain",
  "profile": "config", "parcel-sources": "config",
  "boxette-client": "driver", "camex-client": "driver", "usa2georgia-client": "driver", "nbg": "driver", "browser": "driver", "browser-launch": "driver", "cache": "driver", "dirs": "driver",
  "files": "driver", "ledger-store": "driver", "mail-driver": "driver", "secrets": "driver",
  "addon-files": "driver", "proc": "driver", "state": "driver", "mail-ids": "driver", "mail-bodies": "driver",
  "amazon": "command", "boxette": "command", "camex": "command", "usa2georgia": "command", "cli": "command", "dashboard": "command", "mail": "command",
  "addon": "command", "filing": "command", "dismiss": "command", "status": "command", "checks": "command", "doctor": "command", "setup": "command",
  "ledger": "command", "ledger-check": "command",
  "setup-mail": "domain", "machine": "domain", "profile-text": "domain", "setup-io": "command", "vault-setup": "driver",
};

// Who may import whom.
const MAY: Record<Layer, Layer[]> = {
  domain: ["domain"],
  config: ["domain", "driver", "config"],
  driver: ["domain", "driver"],
  command: ["domain", "driver", "config", "command"],
};

// `from "./x.ts"`, `import './x.ts'`, `import("./x.ts")`, in either quote.
const IMPORT = /(?:from|import)\s*\(?\s*["']\.\/([\w-]+)\.ts["']/g;

// Commands that only help other commands; every other command is an entry point no one imports.
const HELPERS = new Set(["cli", "addon", "filing", "dismiss", "ledger-check", "checks", "setup-io"]);

function graph(): Map<string, string[]> {
  const g = new Map<string, string[]>();
  for (const file of readdirSync(SCRIPTS).filter((f) => f.endsWith(".ts"))) {
    const text = readFileSync(join(SCRIPTS, file), "utf8");
    g.set(file.replace(/\.ts$/, ""), [...text.matchAll(IMPORT)].map((m) => m[1]));
  }

  return g;
}

test("the pattern sees every form of import", () => {
  const forms = ['import { a } from "./one.ts";', "import type { B } from './two.ts';", 'import "./three.ts";', 'await import("./four2.ts");', 'export { c } from "./five.ts";'];
  expect(forms.flatMap((f) => [...f.matchAll(IMPORT)].map((m) => m[1]))).toEqual(["one", "two", "three", "four2", "five"]);
});

test("no command imports an entry point", () => {
  const entries = [...graph()].flatMap(([from, tos]) => tos.filter((to) => LAYER[to] === "command" && !HELPERS.has(to)).map((to) => `${from} → ${to}`));
  expect(entries).toEqual([]);
});

test("every module has a layer", () => {
  expect([...graph().keys()].filter((m) => !(m in LAYER))).toEqual([]);
});

test("each import goes to a layer its importer may use", () => {
  const holes: string[] = [];
  for (const [from, tos] of graph()) {
    for (const to of tos) {
      if (!MAY[LAYER[from]]?.includes(LAYER[to])) {
        holes.push(`${from} (${LAYER[from]}) → ${to} (${LAYER[to]})`);
      }
    }
  }

  expect(holes).toEqual([]);
});

test("no import cycle", () => {
  const g = graph();
  const cycles: string[] = [];
  const seen = new Set<string>();
  const visit = (m: string, path: string[]): void => {
    const at = path.indexOf(m);
    if (at >= 0) {
      cycles.push([...path.slice(at), m].join(" → "));
      return;
    }

    if (seen.has(m)) {
      return;
    }

    for (const next of g.get(m) ?? []) {
      visit(next, [...path, m]);
    }

    seen.add(m);
  };
  [...g.keys()].forEach((m) => visit(m, []));
  expect(cycles).toEqual([]);
});

// A forwarder's client is reached through its own command and the parcel sources, so no other
// command can read or write a forwarder around the ParcelSource seam.
const CLIENT_USERS: Record<string, string[]> = Object.fromEntries(["boxette", "camex", "usa2georgia"].map((id) => [`${id}-client`, [id, "parcel-sources"]]));

test("every client is held to it", () => {
  expect([...graph().keys()].filter((m) => m.endsWith("-client") && !(m in CLIENT_USERS))).toEqual([]);
});

test("only a forwarder's own command and the sources import its client", () => {
  const strays = [...graph()].flatMap(([from, tos]) => tos.filter((to) => to in CLIENT_USERS && !CLIENT_USERS[to].includes(from)).map((to) => `${from} → ${to}`));
  expect(strays).toEqual([]);
});


// A filing ends at the ledger: the spending sheet is an add-on's (addon.ts), a skill of its own
// that the public plugin leaves out. So no script here is the sheet's, and none reaches outside
// the skill's folder for one: an add-on is found at run time (addon-files.ts), never imported.
const isSheet = (m: string): boolean => m === "sheet" || m.startsWith("sheet-") || m === "filing-sheet";

test("no script is the sheet's, or imports one", () => {
  const weave = [...graph()].flatMap(([from, tos]) => [...(isSheet(from) ? [from] : []), ...tos.filter(isSheet).map((to) => `${from} → ${to}`)]);
  expect(weave).toEqual([]);
});

test("no script imports from outside the skill's folder", () => {
  const OUTSIDE = /(?:from|import)\s*\(?\s*["']\.\.\//;
  expect(readdirSync(SCRIPTS).filter((f) => f.endsWith(".ts") && OUTSIDE.test(readFileSync(join(SCRIPTS, f), "utf8")))).toEqual([]);
});
