// io.ts — runs the same filings through this tree's command scripts and <ref>'s, each against a
// fresh stand-in from this tree's tests, and fails on any difference in what a run prints, every
// request the stand-in records, or the ledger it leaves. run.ts compares the pure Boxette plan over
// many specs; this compares the I/O of all three forwarders' create and update, dry run and --yes.
// A Boxette dry run is run with --body, so the request it would send is compared too.
//   bun skills/amanati/tests/differential/io.ts v5-p3e-baseline [--n 40]
// It prints how many runs of each kind ended in which exit code; IO_WHY=1 adds a refusal's last line.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDir } from "../../plugin/skills/amanati/scripts/core/dirs.ts";
import { startFakeBoxette } from "../fake-boxette.ts";
import { startFakeCamex, type FakeParcel } from "../fake-camex.ts";
import { startFakeU2g, type FakeU2g } from "../fake-usa2georgia.ts";
import { passItem } from "../harness.ts";

const SHOWN = 3;
const KA = "ვიდეო თამაში";
const USER = "user@example.test";
const PASSWORD = "sesame-0000";

const [ref, flag, count] = process.argv.slice(2);
if (!ref || (flag !== undefined && flag !== "--n")) {
  console.error("usage: io.ts <git ref> [--n <scenarios per forwarder>]");
  process.exit(2);
}

const n = count ? Number(count) : 40;
const repo = (await Bun.$`git rev-parse --show-toplevel`.text()).trim();

// A fixed seed keeps a difference reproducible.
let seed = 20261210;
const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const ri = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];

type Line = { title: string; qty: number; price: number; categoryId: number; description?: string; otherParcel?: boolean };

function order(currency: string, categories: readonly number[], shop: string, georgian: boolean, i: number) {
  // A line's price is the line's total, as the invoice prints it. The first line is always in this parcel.
  const lines: Line[] = Array.from({ length: ri(1, 3) }, (_, k) => ({
    title: `item ${ri(1, 9)}`,
    qty: ri(1, 2),
    price: ri(100, 25_000) / 100,
    categoryId: pick(categories),
    ...(georgian ? { description: KA } : {}),
    ...(k > 0 && rnd() < 0.15 ? { otherParcel: true } : {}),
  }));
  const items = lines.reduce((s, l) => s + Math.round(l.price * 100), 0);
  const discount = rnd() < 0.3 ? ri(0, Math.floor(items / 4)) : 0;
  const tax = rnd() < 0.4 ? ri(0, 1_500) : 0;
  const shipping = rnd() < 0.4 ? ri(0, 1_200) : 0;
  return {
    shop,
    orderId: `O-${i}`,
    currency,
    lines,
    discount: discount / 100,
    tax: tax / 100,
    shipping: shipping / 100,
    total: (items - discount + tax + shipping) / 100,
  };
}

type Mode = "dry" | "yes";
// `seeded`: a fixed case, its forwarder's world started in that state.
type Scenario = { forwarder: string; cmd: "create" | "update"; mode: Mode; spec: Record<string, unknown>; seeded?: "locked" };
type Outcome = { code: number; out: string; err: string; requests: unknown; ledger: string };

// The forwarders: each a profile, a stand-in started from the scenario, the parcel an update names.
type World = { url: string; requests: unknown[]; stop: () => void; profile: string; site: string; updateId: string };

const BOXETTE_ROOM = "BX5555";
const BOXETTE_PARCEL = {
  shipmentId: 4,
  commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
  onlineShop: "shop.example",
  declaredUsd: "10.00",
  isDeclared: true,
  services: [113],
  trCode: null,
  description: "",
  shipmentTypeId: 3,
  isPaid: null,
  isDetainedAtCustoms: false,
  commonStatusDate: null,
  receiveTcountryExpectedDate: null,
  editForm: {
    trackCode: null,
    isDeclared: true,
    shipmentServiceIds: [113, 39, 203, 209],
    departIdPreDelivery: 1,
    addressIdPreDelivery: null,
  },
};
// A parcel Boxette registered itself: at the warehouse, not declared, its services locked in the
// order Boxette stored them (4.3.3 re-sends them so; a sorted copy was refused live, 10-12-2026).
const BOXETTE_LOCKED = {
  ...BOXETTE_PARCEL,
  commonStatusCode: "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
  isDeclared: false,
  trCode: "1Z555555",
  services: [203, 39, 113, 209],
  editForm: { ...BOXETTE_PARCEL.editForm, trackCode: "1Z555555", isDeclared: false, shipmentServiceIds: [203, 39, 113, 209] },
};
const CAMEX_ROOM = "CX0000";
const CAMEX_TRACK = "GB000000001GB";
const CAMEX_PARCEL: FakeParcel = {
  id: 20000001,
  tab: 6,
  track: CAMEX_TRACK,
  shop: "games.example",
  amount: "37.2",
  currency: "GBP",
  origin: "gb",
  flight: "LON-TB000",
  invoice: true,
  comment: KA,
  type: "23",
};
const U2G_ROOM = "UG0000";
const U2G_TRACK = "TBA000000000007";
const U2G_STATE = (): FakeU2g => ({
  email: USER,
  password: PASSWORD,
  awaiting: [{ packageId: 20000001, tracking: U2G_TRACK, shipperName: "books.example", price: "39.00" }],
  declarations: { 20000001: { shipper: "books.example", products: [{ code: 4901, unitPrice: 39, unitCount: 1 }] } },
  files: { 20000001: ["a.pdf"] },
});

// The held parcel's track code: an update's, mostly; now and then a create's, which is refused.
const held = (update: boolean): boolean => rnd() < (update ? 0.9 : 0.05);

const FORWARDERS: Record<
  string,
  { scenario: (i: number, update: boolean) => Record<string, unknown>; world: (seeded?: Scenario["seeded"]) => World }
> = {
  boxette: {
    scenario: (i) => ({
      shipTo:
        rnd() < 0.1 ? ["Someone", "9 Other St OF1234", "Newark, DE"] : ["Someone", `1 Warehouse Rd ${BOXETTE_ROOM}`, "Wilmington, DE"],
      trackCode: rnd() < 0.5 ? null : `1Z${ri(100_000, 999_999)}`,
      orders: [order("USD", [3, 16], "shop.example", true, i)],
    }),
    world: (seeded) => {
      const parcel = seeded === "locked" ? BOXETTE_LOCKED : BOXETTE_PARCEL;
      const fake = startFakeBoxette({ token: "fresh-token", roomCode: BOXETTE_ROOM, parcels: [structuredClone(parcel)] });
      const profile = readFileSync(join(import.meta.dir, "..", "fixtures", "profile-proton.toml"), "utf8").replace(
        /^api = .*$/m,
        `api = "${fake.url}"`,
      );
      return { ...fake, profile, site: "https://profile1.boxette.ge/", updateId: "4" };
    },
  },
  camex: {
    scenario: (i, update) => ({
      shipTo:
        rnd() < 0.1
          ? ["A Reader", "Unit 1 EL0000", "London", "United Kingdom"]
          : ["A Reader", `Unit 1 ${CAMEX_ROOM}`, "London", "United Kingdom"],
      trackCode: held(update) ? CAMEX_TRACK : `GB${String(ri(100_000_000, 999_999_999))}GB`,
      orders: [order(pick(["GBP", "EUR"]), [9, 1, 23, 8], "games.example", true, i)],
    }),
    world: () => {
      const fake = startFakeCamex({ username: USER, password: PASSWORD, parcels: [structuredClone(CAMEX_PARCEL)] });
      const profile = `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["${CAMEX_ROOM}"]\napi = "${fake.url}"\n\n[forwarders.boxette-like]\nname = "Elsewhere"\nroom_codes = ["EL0000"]\n`;
      return { ...fake, profile, site: "https://camex.ge/", updateId: "20000001" };
    },
  },
  usa2georgia: {
    scenario: (i, update) => ({
      shipTo:
        rnd() < 0.1
          ? ["A Reader", "1 Warehouse Dr", "BX0000 X", "New Castle, DE 19720", "United States"]
          : ["A Reader", "1 Warehouse Dr", `${U2G_ROOM} X`, "New Castle, DE 19720", "United States"],
      trackCode: held(update) ? U2G_TRACK : `TBA${String(ri(100_000_000_000, 999_999_999_999))}`,
      orders: [order("USD", [4901, 3303, 9503], "books.example", false, i)],
    }),
    world: () => {
      const fake = startFakeU2g(U2G_STATE());
      const profile = `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["${U2G_ROOM}"]\napi = "${fake.url}"\n\n[forwarders.elsewhere]\nname = "Elsewhere"\nroom_codes = ["BX0000"]\n`;
      return { ...fake, profile, site: "https://core.usa2georgia.com/", updateId: "20000001" };
    },
  },
};

// What differs between two runs of one scenario and says nothing of the code: the stand-in's port,
// the run's folder, a clock reading, a multipart boundary.
const normal = (text: string, dir: string): string =>
  text
    .replaceAll(dir, "<dir>")
    .replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, "<time>")
    .replace(/-{2,}[\w-]*(?:[Bb]oundary|formdata)[\w-]*/g, "<boundary>");

async function run(scripts: string, s: Scenario): Promise<Outcome> {
  const forwarder = FORWARDERS[s.forwarder];
  const world = forwarder.world(s.seeded);
  const dir = mkdtempSync(join(tmpdir(), "parcel-io-"));
  try {
    const passCli = join(dir, "pass-cli");
    writeFileSync(
      passCli,
      `#!/bin/sh\necho '${passItem({ email: USER, password: s.forwarder === "boxette" ? "invented-password" : PASSWORD, urls: [world.site] })}'\n`,
    );
    chmodSync(passCli, 0o755);
    writeFileSync(join(dir, "profile.toml"), world.profile);
    writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 an invoice");
    writeFileSync(join(dir, "spec.json"), JSON.stringify({ ...s.spec, invoice: join(dir, "invoice.pdf") }));
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${world.url}nbg` };
    const args = [
      s.cmd,
      ...(s.cmd === "update" ? [world.updateId] : []),
      join(dir, "spec.json"),
      ...(s.mode === "yes" ? ["--yes"] : s.forwarder === "boxette" ? ["--body"] : []),
    ];
    const proc = Bun.spawn([process.execPath, join(scripts, `${s.forwarder}.ts`), ...args], {
      env,
      stdout: "pipe",
      stderr: "pipe",
      cwd: dir,
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const ledgerPath = join(dataDir({ HOME: dir }), "ledger.jsonl");
    const ledger = existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "";
    const requests = JSON.parse(normal(JSON.stringify(world.requests), dir));
    return { code, out: normal(out, dir), err: normal(err, dir), requests, ledger: normal(ledger, dir) };
  } finally {
    world.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

const tree = mkdtempSync(join(tmpdir(), "parcel-io-tree-"));
try {
  await Bun.$`git -C ${repo} archive ${ref} | tar -x -C ${tree}`;
  // The skill's scripts where each tree keeps them: in plugin/ since 16-12-2026, at the top before.
  const scriptsIn = (top: string): string =>
    [join(top, "plugin", "skills", "amanati", "scripts"), join(top, "skills", "amanati", "scripts")].find(existsSync) ??
    join(top, "skills", "amanati", "scripts");
  const here = scriptsIn(repo);
  const there = scriptsIn(tree);

  const scenarios: Scenario[] = Object.entries(FORWARDERS).flatMap(([forwarder, f]) =>
    Array.from({ length: n }, (_, i): Scenario => {
      const cmd = rnd() < 0.25 ? "update" : "create";
      return { forwarder, cmd, mode: rnd() < 0.5 ? "dry" : "yes", spec: f.scenario(i, cmd === "update") };
    }),
  );

  // Seeded, after the generated ones so their sequence stands: no generated update is past expected.
  const lockedSpec = {
    shipTo: ["Someone", `1 Warehouse Rd ${BOXETTE_ROOM}`, "Wilmington, DE"],
    trackCode: null,
    orders: [
      {
        shop: "shop.example",
        orderId: "O-LOCKED",
        currency: "USD",
        lines: [{ title: "item 1", qty: 1, price: 25, categoryId: 16, description: KA }],
        discount: 0,
        tax: 0,
        shipping: 0,
        total: 25,
      },
    ],
  };
  scenarios.push(
    ...(["dry", "yes"] as const).map(
      (mode): Scenario => ({ forwarder: "boxette", cmd: "update", mode, spec: lockedSpec, seeded: "locked" }),
    ),
  );

  const differences: string[] = [];
  const tally = new Map<string, number>();
  for (const [k, s] of scenarios.entries()) {
    const now = JSON.stringify(await run(here, s), null, 1);
    const then = JSON.stringify(await run(there, s), null, 1);
    const ran = JSON.parse(now) as Outcome;
    const key = `${s.forwarder} ${s.cmd} ${s.mode}${s.seeded ? ` (seeded ${s.seeded})` : ""} exit ${ran.code}${process.env.IO_WHY && ran.code ? `: ${ran.err.trim().split("\n").at(-1)?.slice(0, 160)}` : ""}`;
    tally.set(key, (tally.get(key) ?? 0) + 1);
    if (now !== then) {
      differences.push(
        `scenario ${k} (${s.forwarder} ${s.cmd} ${s.mode}${s.seeded ? `, seeded ${s.seeded}` : ""}):\n  ${ref}: ${then}\n  HEAD: ${now}`,
      );
    }
  }

  // What ran, so a run where everything was refused is seen to be one.
  console.log(
    [...tally]
      .sort()
      .map(([k, c]) => `  ${c} × ${k}`)
      .join("\n"),
  );
  if (differences.length) {
    console.log(
      `${differences.length} of ${scenarios.length} differ from ${ref}; the first ${Math.min(SHOWN, differences.length)}:\n${differences.slice(0, SHOWN).join("\n")}`,
    );
    process.exitCode = 1;
  } else {
    console.log(`${scenarios.length} compared with ${ref}, no difference`);
  }
} finally {
  rmSync(tree, { recursive: true, force: true });
}
