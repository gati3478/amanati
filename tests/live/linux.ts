// linux.ts — the scripts end to end on a Linux machine, which the suite never is: first contact,
// a token kept in the machine's real keyring, doctor, a Boxette dry run, and a real Chromium.
// The forwarder and the password manager are the suite's stand-ins (tests/setup-world.ts), so no
// account of anyone's is met; secret-tool, Chromium, pdftotext and himalaya are the machine's own.
// Not a test the check runs: tests/live/linux.sh starts it in the machine of tests/live/Dockerfile.
// It prints each command and what it printed. Every value it handles is made up.
//
//   bun tests/live/linux.ts        under a session bus with an unlocked keyring, a display, and
//                                  HOME a temp folder: linux.sh sets all three

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureBrowser, launchDetached, launchHeadless } from "../../plugin/skills/amanati/scripts/browser/browser-launch.ts";
import { openTab, printPage, withTab } from "../../plugin/skills/amanati/scripts/browser/browser.ts";
import { programs as programChecks } from "../../plugin/skills/amanati/scripts/setup/checks.ts";
import { chromiumAt } from "../../plugin/skills/amanati/scripts/setup/machine.ts";
import { run } from "../../plugin/skills/amanati/scripts/core/proc.ts";
import { loadProfile, type Mailbox } from "../../plugin/skills/amanati/scripts/core/profile.ts";
import { runScript, SKILL_ROOT } from "../harness.ts";
import { named, put, registry, stopWorlds, TOKEN, type World, world } from "../setup-world.ts";

const DOCS = join(SKILL_ROOT, "docs");
const VAULT = "Parcels";
const KEYRING_ITEM = ["secret-tool", "lookup", "service", "parcels", "account", "proton-pass-token"];
const MAIL_PROGRAMS = ["himalaya", "pdftotext"];
const DEBUG_PORT = 9333;
const PAGE_WORDS = "amanati linux check: a page printed by Chromium";
const BROWSER_SETTLE_MS = 3_000;

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";
const head = (title: string): void => console.log(`\n== ${title}`);
const show = (command: string, r: { code: number; out: string; err: string }): void =>
  console.log(`$ ${command}\n${`${r.out}${r.err}`.trimEnd()}\n[exit ${r.code}]`);

// The suite's machine, with the stand-in forwarder and password manager on the PATH before the
// real programs, and no stand-in for what this machine has itself.
function machine(): World {
  const w = world({ security: null, himalaya: null, openssl: null });
  w.env.PATH = `${w.dir}:${process.env.PATH ?? ""}`;
  for (const name of ["DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR"]) {
    const value = process.env[name];
    if (value) {
      w.env[name] = value;
    }
  }

  return w;
}

const setup = async (w: World, argv: string[]): Promise<void> =>
  show(`setup.ts ${argv.join(" ")}`, await named(w, argv, registry(w, "read")));
const script = async (w: World, name: string, argv: string[]): Promise<void> =>
  show(`${name} ${argv.join(" ")}`, await runScript(name, argv, w.env));

async function programs(): Promise<void> {
  head("the machine");
  console.log(`${firstLine((await run(["uname", "-srm"])).out)}; bun ${Bun.version}`);
  for (const [program, flag] of [
    ["himalaya", "--version"],
    ["secret-tool", "--version"],
    ["pdftotext", "-v"],
    ["op", "--version"],
    ["openssl", "version"],
  ] as const) {
    const at = Bun.which(program);
    const said = at ? await run([program, flag]) : null;
    console.log(`  ${program}: ${at ?? "not installed"}${said ? `, ${firstLine(said.out) || firstLine(said.err)}` : ""}`);
  }

  const chromium = chromiumAt(process.platform, existsSync);
  const version = existsSync(chromium) ? firstLine((await run([chromium, "--version"])).out) : "no binary there";
  console.log(`  chromium, where machine.ts looks first: ${chromium}, ${version}`);
}

async function firstContact(w: World): Promise<void> {
  head("doctor, no profile");
  await script(w, "doctor.ts", []);

  head("first contact");
  // The machine has two managers' programs (the stand-in pass-cli, the real op), so the first
  // question is which: asked once, answered after.
  const manager = ["--manager", "proton-pass"];
  const answers = [
    ...manager,
    "--login",
    `${VAULT}/Boxette`,
    "--shipping",
    "n",
    "--gift-cards",
    "n",
    "--insurance-top-up",
    "y",
    "--customs-service",
    "y",
  ];
  await setup(w, ["show"]);
  await setup(w, ["add", "forwarder", "boxette"]);
  await setup(w, ["add", "forwarder", "boxette", ...manager]);
  await setup(w, ["add", "forwarder", "boxette", ...answers]);
  await setup(w, ["add", "forwarder", "boxette", ...answers, "--always-on-services", "113 209"]);
}

async function token(w: World): Promise<void> {
  head("a token of the scripts' own, kept by the machine's keyring");
  await setup(w, ["add", "secrets", "--token", "y", "--vault", VAULT]);
  const kept = await run(KEYRING_ITEM, { env: w.env });
  console.log(
    `$ ${KEYRING_ITEM.join(" ")}\n[exit ${kept.code}] holds the token setup made: ${kept.out === TOKEN ? "yes, byte for byte" : "NO"}`,
  );
  const profile = existsSync(w.profile) ? readFileSync(w.profile, "utf8") : "";
  const keys = /\[secrets\]\n((?:.+\n?)*)/
    .exec(profile)?.[1]
    .trimEnd()
    .split("\n")
    .map((l) => l.split(" = ")[0]);
  console.log(`the profile's [secrets] has: ${keys?.join(", ") ?? "NOTHING WRITTEN"}`);
}

async function filing(w: World): Promise<void> {
  head("doctor, with the profile");
  await script(w, "doctor.ts", []);

  // No mailbox is set up here (no mail server to meet), so doctor asked for neither program a
  // mailbox needs: its own check of them, as a profile with one mailbox has it run.
  head("doctor's check of a mailbox's programs, the machine's own");
  const profile = await loadProfile(w.env);
  for (const v of await programChecks({ ...profile, mailboxes: [{} as Mailbox] })) {
    if (MAIL_PROGRAMS.includes(v.name)) {
      console.log(`  ${v.state}  ${v.name}: ${v.fact}`);
    }
  }

  head("a Boxette dry run");
  const spec = join(w.dir, "spec.json");
  writeFileSync(spec, readFileSync(join(DOCS, "sample-spec.json"), "utf8"));
  writeFileSync(join(w.dir, "invoice.pdf"), "%PDF-1.4 stand-in");
  await script(w, "boxette.ts", ["create", spec]);
  await script(w, "status.ts", []);
}

// A headless Chromium of the scripts' own: a page opened, printed, and the print read by pdftotext.
async function headless(w: World, chromium: string): Promise<void> {
  head("Chromium, headless on a throwaway profile (how a mail's body is printed)");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(`<p>${PAGE_WORDS}</p>`, { headers: { "content-type": "text/html" } }),
  });
  const url = `http://127.0.0.1:${server.port}/`;
  try {
    const browser = await launchHeadless(chromium);
    try {
      const tab = await openTab(browser.base);
      const pdf = await withTab(tab, () => printPage(tab, url));
      const file = join(w.dir, "printed.pdf");
      writeFileSync(file, pdf);
      const text = await run(["pdftotext", file, "-"]);
      console.log(
        `launched ${chromium}, printed ${pdf.length} bytes of PDF; pdftotext reads the page's words back: ${text.out.includes(PAGE_WORDS) ? "yes" : `NO (exit ${text.code}: ${firstLine(text.err)})`}`,
      );
    } finally {
      await browser.stop();
    }
  } catch (e) {
    console.log(`FAILED: ${(e as Error).constructor.name}: ${(e as Error).message}`);
  } finally {
    await server.stop(true);
  }
}

// Every Chromium of this machine's: the check's own, the only ones there are.
const stopChromium = async (): Promise<void> => {
  await run(["pkill", "-x", "chromium"]);
  await Bun.sleep(BROWSER_SETTLE_MS);
};

// The user's own Chromium, as amazon.ts needs it: started with its debugging port when none
// runs, and refused, never killed, when one runs without the port.
async function debugging(chromium: string): Promise<void> {
  head("Chromium with its window, on the debugging port (how Amazon is read)");
  const cdp = `http://127.0.0.1:${DEBUG_PORT}`;
  const said = async (what: string, work: () => Promise<unknown>): Promise<void> =>
    console.log(
      `${what}: ${await work().then(
        () => "ok",
        (e: Error) => `${e.constructor.name}: ${e.message}`,
      )}`,
    );
  try {
    await said("none running, ensureBrowser starts one with the port and it answers", () => ensureBrowser({ cdpUrl: cdp, chromium }));
    await said("a tab opens there and closes", async () => (await openTab(cdp)).close());
    await stopChromium();
    console.log(
      `stopped; the port answers: ${await fetch(`${cdp}/json/version`).then(
        (r) => (r.ok ? "STILL" : "no"),
        () => "no",
      )}`,
    );

    launchDetached(chromium, []);
    await Bun.sleep(BROWSER_SETTLE_MS);
    await said("one running without the port, ensureBrowser", () => ensureBrowser({ cdpUrl: cdp, chromium }));
  } finally {
    await stopChromium();
  }
}

await programs();
const w = machine();
try {
  await firstContact(w);
  put(w, "vaults", `${VAULT}\n`);
  await token(w);
  await filing(w);
  const chromium = chromiumAt(process.platform, existsSync);
  await headless(w, chromium);
  await debugging(chromium);
} finally {
  stopWorlds();
}
