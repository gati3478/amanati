// The layer rule over the import graph: domain modules (pure) import only domain modules; drivers
// (network, browser, password manager, files) and the profile import domain modules, drivers and
// the profile; commands import anything, another command only if HELPERS names it. No cycle
// anywhere. A module missing from LAYER fails by name, so a new file is placed on purpose. The
// graph is the compiler's own, every folder under scripts/ walked: type-only, re-exported and
// dynamic imports all count, and a module is named by its path there ("core/order",
// "forwarders/boxette/boxette-client"). Each rule also runs on a planted tree of nested folders,
// where it must find exactly the edge planted for it.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { FORWARDERS } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { REPO_ROOT, SCRIPTS, tempDir } from "./harness.ts";

type Layer = "domain" | "config" | "driver" | "command";

const LAYER: Record<string, Layer> = {
  "amazon/amazon-pages": "domain",
  "amazon/amazon-signin": "domain",
  "amazon/amazon-order": "domain",
  "amazon/amazon-tab": "driver",
  "etsy/etsy-page": "domain",
  "etsy/etsy-order": "domain",
  "forwarders/boxette/boxette-plan": "domain",
  "forwarders/boxette/boxette-profile": "domain",
  "forwarders/boxette/boxette-rules": "domain",
  "forwarders/camex/camex-plan": "domain",
  "forwarders/camex/camex-profile": "domain",
  "forwarders/camex/camex-rules": "domain",
  "forwarders/usa2georgia/usa2georgia-plan": "domain",
  "forwarders/usa2georgia/usa2georgia-profile": "domain",
  "forwarders/usa2georgia/usa2georgia-rules": "domain",
  "core/customs": "domain",
  "dashboard/dashboard-data": "domain",
  "dashboard/flights": "domain",
  "dashboard/dashboard-page": "domain",
  "mail/eml": "domain",
  "mail/gmail-read": "domain",
  "core/errors": "domain",
  "forwarders/forwarder": "domain",
  "forwarders/forwarders": "domain",
  "forwarders/forwarder-table": "domain",
  "core/invoice": "domain",
  "ledger/ledger-entry": "domain",
  "core/money": "domain",
  "core/order": "domain",
  "core/shop": "domain",
  "core/parcel": "domain",
  "core/toml-check": "domain",
  "forwarders/rulings": "domain",
  "core/track": "domain",
  "core/carriers": "domain",
  "core/status-items": "domain",
  "mail/mail-orders": "domain",
  "mail/mail-search": "domain",
  "mail/mail-waiting": "domain",
  "mail/mail-words": "domain",
  "core/plain": "domain",
  "core/calendar": "domain",
  "managers/credentials": "domain",
  "ledger/ledger-format": "domain",
  "core/profile": "config",
  "mail/himalaya-config": "config",
  "forwarders/parcel-sources": "config",
  "forwarders/boxette/boxette-client": "driver",
  "forwarders/camex/camex-client": "driver",
  "forwarders/usa2georgia/usa2georgia-client": "driver",
  "core/nbg": "driver",
  "browser/browser": "driver",
  "browser/browser-launch": "driver",
  "browser/carrier-track": "driver",
  "core/cache": "driver",
  "core/dirs": "driver",
  "core/files": "driver",
  "core/launch": "driver",
  "ledger/ledger-store": "driver",
  "mail/mail-driver": "driver",
  "mail/gmail-ask": "driver",
  "mail/gmail-find": "driver",
  secret: "command",
  "managers/secrets": "driver",
  "addon/addon-files": "driver",
  "core/proc": "driver",
  "core/state": "driver",
  "dashboard/hand-over": "driver",
  "mail/mail-ids": "driver",
  "mail/mail-bodies": "driver",
  "mail/waiting-store": "driver",
  amazon: "command",
  etsy: "command",
  boxette: "command",
  camex: "command",
  usa2georgia: "command",
  "core/cli": "command",
  dashboard: "command",
  "dashboard/dashboard-write": "command",
  mail: "command",
  "addon/addon": "command",
  "addon/api": "command",
  "forwarders/filing": "command",
  "ledger/dismiss": "command",
  "ledger/wait": "command",
  status: "command",
  "setup/checks": "command",
  doctor: "command",
  setup: "command",
  "setup/draft": "command",
  "setup/install-step": "command",
  "setup/secrets-step": "command",
  "setup/login-step": "command",
  "setup/rulings-step": "command",
  "setup/forwarders-step": "command",
  "setup/mailbox-step": "command",
  "setup/gmail-step": "command",
  "mail/keep-answer": "command",
  "setup/amazon-step": "command",
  "setup/addon-step": "command",
  "setup/named": "command",
  ledger: "command",
  "ledger/ledger-check": "command",
  "setup/setup-mail": "domain",
  "setup/machine": "domain",
  "core/profile-text": "domain",
  "setup/setup-io": "command",
  "managers/vault-setup": "driver",
  "managers/manager-proton-pass": "driver",
  "managers/manager-1password": "driver",
  "managers/manager-bitwarden": "driver",
  "managers/managers": "driver",
};

// Who may import whom.
const MAY: Record<Layer, Layer[]> = {
  domain: ["domain"],
  config: ["domain", "driver", "config"],
  driver: ["domain", "driver"],
  command: ["domain", "driver", "config", "command"],
};

// Commands that only help other commands; every other command is an entry point no one imports.
const HELPERS = new Set([
  "core/cli",
  "addon/addon",
  "forwarders/filing",
  "ledger/dismiss",
  "ledger/wait",
  "ledger/ledger-check",
  "setup/checks",
  "setup/setup-io",
  "setup/draft",
  "setup/install-step",
  "setup/secrets-step",
  "setup/login-step",
  "setup/rulings-step",
  "setup/forwarders-step",
  "setup/mailbox-step",
  "setup/gmail-step",
  "setup/amazon-step",
  "setup/addon-step",
  "setup/named",
  "dashboard/dashboard-write",
]);

// A forwarder's client is reached through its own command and the parcel sources, so no other
// command can read or write a forwarder around the ParcelSource seam.
// Read from the registry: a forwarder named there has its client held with no line here.
const CLIENT_USERS: Record<string, string[]> = Object.fromEntries(
  FORWARDERS.map(({ id }) => [`forwarders/${id}/${id}-client`, [id, "forwarders/parcel-sources"]]),
);

// The edges scripts/ held on 10-12-2026. A reader that went blind (a folder it does not walk, a
// changed line of the compiler's output) finds fewer: lower it only when imports were cut on purpose.
const EDGES_AT_LEAST = 383;

// Every module under `root` with the modules it imports, as the compiler resolved them from
// `project`; `outside` holds each relative import that leaves `root`.
type Graph = { modules: Map<string, string[]>; outside: string[] };

const TSC = join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
const IMPORTED = /^\s+Imported via (["'])(.+?)\1 from file '(.+?)'/;

function graphOf(project: string, root: string): Graph {
  const cwd = dirname(project);
  const run = Bun.spawnSync([process.execPath, TSC, "--noEmit", "--pretty", "false", "--explainFiles", "-p", project], { cwd });
  const key = (file: string): string => relative(root, file).replace(/\.ts$/, "");
  const under = (file: string): boolean => !relative(root, file).startsWith("..");
  const modules = new Map<string, string[]>(
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts"))
      .map((f) => [key(join(root, f)), []]),
  );
  const outside: string[] = [];

  // A file the program holds starts a line; the lines indented under it say who imports it.
  let file: string | null = null;
  for (const line of run.stdout.toString().split("\n")) {
    const via = line.match(IMPORTED);
    if (!via) {
      file = /^\S/.test(line) && existsSync(resolve(cwd, line)) ? resolve(cwd, line) : file;
      continue;
    }

    const from = resolve(cwd, via[3]!);
    if (!file || !under(from)) {
      continue;
    }

    if (under(file)) {
      modules.get(key(from))?.push(key(file));
    } else if (via[2]!.startsWith(".")) {
      outside.push(`${key(from)} → ${via[2]}`);
    }
  }

  return { modules, outside };
}

const edges = (g: Graph): number => [...g.modules.values()].reduce((n, tos) => n + tos.length, 0);

const unplaced = (g: Graph, layers: Record<string, Layer>): string[] => [...g.modules.keys()].filter((m) => !(m in layers));

// An edge from or to a module with no layer is a hole too.
const allowed = (from: Layer | undefined, to: Layer | undefined): boolean =>
  from !== undefined && to !== undefined && MAY[from].includes(to);

const holes = (g: Graph, layers: Record<string, Layer>): string[] =>
  [...g.modules].flatMap(([from, tos]) =>
    tos.filter((to) => !allowed(layers[from], layers[to])).map((to) => `${from} (${layers[from]}) → ${to} (${layers[to]})`),
  );

const entryImports = (g: Graph, layers: Record<string, Layer>, helpers: Set<string>): string[] =>
  [...g.modules].flatMap(([from, tos]) => tos.filter((to) => layers[to] === "command" && !helpers.has(to)).map((to) => `${from} → ${to}`));

function cycles(g: Graph): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const visit = (m: string, path: string[]): void => {
    const at = path.indexOf(m);
    if (at >= 0) {
      found.push([...path.slice(at), m].join(" → "));
      return;
    }

    if (seen.has(m)) {
      return;
    }

    for (const next of g.modules.get(m) ?? []) {
      visit(next, [...path, m]);
    }

    seen.add(m);
  };
  [...g.modules.keys()].forEach((m) => visit(m, []));
  return found;
}

const unheldClients = (g: Graph, users: Record<string, string[]>): string[] =>
  [...g.modules.keys()].filter((m) => basename(m).endsWith("-client") && !(m in users));

const strayClients = (g: Graph, users: Record<string, string[]>): string[] =>
  [...g.modules].flatMap(([from, tos]) => tos.filter((to) => to in users && !users[to]!.includes(from)).map((to) => `${from} → ${to}`));

// A filing ends at the ledger: the spending sheet is an add-on's (addon.ts), a skill of its own
// that the public plugin leaves out. So no script here is the sheet's, and none reaches outside
// the skill's folder for one: an add-on is found at run time (addon-files.ts), never imported.
const isSheet = (m: string): boolean => {
  const name = basename(m);
  return name === "sheet" || name.startsWith("sheet-") || name === "filing-sheet";
};

const sheetWeave = (g: Graph): string[] =>
  [...g.modules].flatMap(([from, tos]) => [...(isSheet(from) ? [from] : []), ...tos.filter(isSheet).map((to) => `${from} → ${to}`)]);

describe("the rules, on a planted tree of nested folders", () => {
  const dir = tempDir();
  const plant = (files: Record<string, string>): void => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  const options = {
    noEmit: true,
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "bundler",
    allowImportingTsExtensions: true,
    types: [],
  };
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: options, include: ["**/*.ts"] }));
  const exports = "export const v = 1;\nexport type T = number;\n";
  plant({
    // Every form of import, each across folders.
    "scripts/forms/all.ts": [
      'import { v } from "../to/one.ts";',
      'import type { T } from "../to/two.ts";',
      'import "../to/three.ts";',
      'export const four = () => import("../to/four.ts");',
      'export { v as five } from "../to/five.ts";',
      'export type { T as Six } from "../to/six.ts";',
      'import { type T as Seven } from "../to/seven.ts";',
      "export const x: T | Seven = v;",
    ].join("\n"),
    ...Object.fromEntries(["one", "two", "three", "four", "five", "six", "seven"].map((n) => [`scripts/to/${n}.ts`, exports])),
    // One edge each rule must find.
    "scripts/core/pure.ts": 'import type { T } from "../net/fetcher.ts";\nexport type U = T;\n',
    "scripts/net/fetcher.ts": exports,
    "scripts/loop/a.ts": 'import { v } from "../ring/b.ts";\nexport const a = v;\n',
    "scripts/ring/b.ts": 'import { a } from "../loop/a.ts";\nexport const v = 1;\nexport const b = a;\n',
    "scripts/cmd/run.ts": 'import { v } from "../cmd/other-run.ts";\nexport const r = v;\n',
    "scripts/cmd/other-run.ts": exports,
    "scripts/fw/shop-client.ts": exports,
    "scripts/fw/shop.ts": 'import { v } from "./shop-client.ts";\nexport const s = v;\n',
    "scripts/stray.ts": 'import { v } from "./fw/shop-client.ts";\nexport const s = v;\n',
    "scripts/fw/lone-client.ts": exports,
    "scripts/addon/sheet-sync.ts": exports,
    "scripts/leaves.ts": 'import { v } from "../elsewhere/far.ts";\nexport const l = v;\n',
    "elsewhere/far.ts": exports,
  });
  const g = graphOf(join(dir, "tsconfig.json"), join(dir, "scripts"));
  const layers: Record<string, Layer> = {
    ...Object.fromEntries([...g.modules.keys()].map((m) => [m, "command" as Layer])),
    "core/pure": "domain",
    "net/fetcher": "driver",
  };
  delete layers["addon/sheet-sync"];

  test("the graph sees every form of import, across folders", () => {
    expect(g.modules.get("forms/all")?.sort()).toEqual(["to/five", "to/four", "to/one", "to/seven", "to/six", "to/three", "to/two"]);
  });

  test("each rule finds the edge planted for it", () => {
    expect(unplaced(g, layers)).toEqual(["addon/sheet-sync"]);
    expect(holes(g, layers)).toEqual(["core/pure (domain) → net/fetcher (driver)"]);
    expect(
      entryImports(
        g,
        layers,
        new Set([
          "fw/shop-client",
          "to/one",
          "to/two",
          "to/three",
          "to/four",
          "to/five",
          "to/six",
          "to/seven",
          "ring/b",
          "loop/a",
          "net/fetcher",
        ]),
      ),
    ).toEqual(["cmd/run → cmd/other-run"]);
    // Where a cycle is entered follows the folder's listing order, which differs by file system.
    expect(cycles(g).map((c) => c.split(" → ").slice(1).sort())).toEqual([["loop/a", "ring/b"]]);
    expect(unheldClients(g, { "fw/shop-client": ["fw/shop"] })).toEqual(["fw/lone-client"]);
    expect(strayClients(g, { "fw/shop-client": ["fw/shop"] })).toEqual(["stray → fw/shop-client"]);
    expect(sheetWeave(g)).toEqual(["addon/sheet-sync"]);
    expect(g.outside).toEqual(["leaves → ../elsewhere/far.ts"]);
  });
});

describe("the rules, on scripts/", () => {
  const g = graphOf(join(REPO_ROOT, "tsconfig.json"), SCRIPTS);

  test(`the graph holds at least ${EDGES_AT_LEAST} edges`, () => {
    expect(edges(g)).toBeGreaterThanOrEqual(EDGES_AT_LEAST);
  });

  test("every module has a layer", () => {
    expect(unplaced(g, LAYER)).toEqual([]);
  });

  test("each import goes to a layer its importer may use", () => {
    expect(holes(g, LAYER)).toEqual([]);
  });

  test("no command imports an entry point", () => {
    expect(entryImports(g, LAYER, HELPERS)).toEqual([]);
  });

  test("no import cycle", () => {
    expect(cycles(g)).toEqual([]);
  });

  test("every client is held to it", () => {
    expect(unheldClients(g, CLIENT_USERS)).toEqual([]);
  });

  test("only a forwarder's own command and the sources import its client", () => {
    expect(strayClients(g, CLIENT_USERS)).toEqual([]);
  });

  test("no script is the sheet's, or imports one", () => {
    expect(sheetWeave(g)).toEqual([]);
  });

  test("no script imports from outside the skill's folder", () => {
    expect(g.outside).toEqual([]);
  });
});

// Each password manager is one module behind one protocol, registered in managers.ts: code
// anywhere else asks the provider and never names a manager, and only secrets.ts reads an item.
describe("the password managers, on scripts/", () => {
  const OWN = new Set([
    "managers/manager-proton-pass.ts",
    "managers/manager-1password.ts",
    "managers/manager-bitwarden.ts",
    "managers/managers.ts",
  ]);
  // The id union and the id list: the two places credentials.ts names each manager.
  const ID_LIST = new Set([
    'export type Manager = "proton-pass" | "1password" | "bitwarden";',
    'export const MANAGERS: readonly Manager[] = ["proton-pass", "1password", "bitwarden"];',
  ]);
  const NAMES_ONE = /(["'`])(?:proton-pass|1password|bitwarden)\1|\bmanager\s*[!=]==/;
  const READS = /\.(?:readItem|field)\(/;
  const files = readdirSync(SCRIPTS, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  const lines = (pattern: RegExp, skip: (file: string) => boolean): string[] =>
    files
      .filter((f) => !skip(f))
      .flatMap((f) =>
        readFileSync(join(SCRIPTS, f), "utf8")
          .split("\n")
          .flatMap((line, i) =>
            pattern.test(line) && !(f === "managers/credentials.ts" && ID_LIST.has(line)) ? [`${f}:${i + 1}: ${line.trim()}`] : [],
          ),
      );

  test("no file but a manager's own module and the registry compares or names a manager id", () => {
    expect(lines(NAMES_ONE, (f) => OWN.has(f))).toEqual([]);
  });

  test("no file but secrets.ts reads an item through a provider", () => {
    expect(lines(READS, (f) => f === "managers/secrets.ts")).toEqual([]);
  });
});
