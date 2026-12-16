// docs/WALKTHROUGH.md is run, not trusted: every command it shows is run here on the stand-ins, in
// order on one machine, and must print what the page says it prints. The profile those commands
// leave is docs/sample-profile.toml, byte for byte, and the parser takes it.

import { afterEach, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { REPO_ROOT, runScript } from "./harness.ts";
import { ALL_MAIL, mailItem, named, put, registry, stopWorlds, stored, world } from "./setup-world.ts";

afterEach(stopWorlds);

const DOCS = join(REPO_ROOT, "docs");
const PROFILE = "~/.config/amanati/profile.toml";
const API = "https://api.boxette.ge/api/v1/";

// Each ```console block: a `$ bun $S/<script> <arguments>` line, then what it prints.
function steps(page: string): { script: string; argv: string[]; printed: string[] }[] {
  return [...page.matchAll(/```console\n([\s\S]*?)```/g)].map(([, block]) => {
    const [command, ...printed] = block!.trimEnd().split("\n");
    const [, script, rest] = /^\$ bun \$S\/([\w-]+\.ts)(.*)$/.exec(command!) ?? [];
    expect(script, `not a command of the skill's: ${command}`).toBeDefined();
    return { script: script!, argv: [...rest!.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!), printed };
  });
}

test("the sample profile is one the parser takes", () => {
  const p = parseProfile(readFileSync(join(DOCS, "sample-profile.toml"), "utf8"), DOCS);
  expect([p.forwarders.map((f) => f.id), p.mailboxes.map((m) => m.name), p.declare]).toEqual([
    ["boxette"],
    ["provider"],
    { shipping: false, giftCards: false },
  ]);
});

test("the walk-through's commands print what it says, and leave the sample profile", async () => {
  const w = world();
  put(w, "folders-provider.json", ALL_MAIL);
  // Ana's logins, which she stored in Proton Pass herself, each under its site's address.
  stored(w, { vault: "Parcels", title: "Boxette", urls: ["https://boxette.ge"] }, { vault: "Parcels", title: "Mail", urls: [] });
  const plain = (text: string): string => text.replaceAll(w.profile, PROFILE).replaceAll(w.boxetteUrl, API).replaceAll(`${w.dir}/`, "");
  // The spec the page files is docs/sample-spec.json, beside the invoice it names.
  const spec = join(w.dir, "spec.json");
  writeFileSync(spec, readFileSync(join(DOCS, "sample-spec.json"), "utf8"));
  writeFileSync(join(w.dir, "invoice.pdf"), "%PDF-1.4 stand-in");
  const walk = steps(readFileSync(join(DOCS, "WALKTHROUGH.md"), "utf8"));
  expect(walk.length).toBeGreaterThanOrEqual(5);

  for (const step of walk) {
    // The stand-in password manager holds one item at a time: the mailbox's while its command runs.
    step.argv[1] === "mailbox" ? put(w, "item", mailItem("ana@provider.test", "ana")) : rmSync(join(w.state, "item"), { force: true });
    const argv = step.argv.map((a) => (a === "spec.json" ? spec : a));
    const r = step.script === "setup.ts" ? await named(w, argv, registry(w, "read")) : await runScript(step.script, argv, w.env);
    const said = plain(`${r.out}${r.err}`).trimEnd().split("\n");
    if (process.env.WALK_DUMP) {
      console.log(`$ bun $S/${step.script} ${step.argv.join(" ")}\n${said.join("\n")}\n`);
      continue;
    }

    expect(said, `$ bun $S/${step.script} ${step.argv.join(" ")}`).toEqual(step.printed);
  }

  // WALK_DUMP=1 prints what each command says and the profile left, to write the page from.
  if (process.env.WALK_DUMP) {
    console.log(`--- sample-profile.toml\n${plain(readFileSync(w.profile, "utf8"))}`);
    return;
  }

  expect(plain(readFileSync(w.profile, "utf8"))).toBe(readFileSync(join(DOCS, "sample-profile.toml"), "utf8"));
});
