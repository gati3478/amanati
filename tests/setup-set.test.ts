// setup.ts set: one key of the profile written by name, with no question asked, so a harness can
// record what the user answered it. The profile's reader checks the result before a byte is written.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runScript, tempDir } from "./harness.ts";

const FIXTURE = readFileSync(join(import.meta.dir, "fixtures", "profile-proton.toml"), "utf8");
const URL = "https://claude.ai/artifact/abc";

function world(text: string | null = FIXTURE) {
  const dir = tempDir();
  const profile = join(dir, "profile.toml");
  if (text !== null) {
    writeFileSync(profile, text);
  }

  const set = (...args: string[]) => runScript("setup.ts", ["set", ...args], { PATH: dir, HOME: dir, AMANATI_PROFILE: profile });
  const handOver = join(dir, ".cache", "amanati", "dashboard", "hand-over");
  return { profile, set, handOver, text: () => readFileSync(profile, "utf8") };
}

describe("setup.ts set", () => {
  test("a key of a table the profile lacks: the table is added under what is there, which stays as written, and the line is said", async () => {
    const w = world();
    const r = await w.set("dashboard.url", URL);
    expect(r.err).toBe("");
    expect(r.out.trim()).toBe(`dashboard.url = "${URL}" written to ${w.profile}`);
    expect(w.text()).toBe(`${FIXTURE.trimEnd()}\n\n[dashboard]\nurl = "${URL}"\n`);
  });

  test("a key that stands is replaced where it stands, and one the table lacks goes after its last key; comments stay", async () => {
    const w = world(`${FIXTURE.trimEnd()}\n\n# my page\n[dashboard]\n# declined once\nartifact = false\n\n[ledger]\npath = "l.jsonl"\n`);
    await w.set("dashboard.url", URL);
    expect(w.text()).toBe(
      `${FIXTURE.trimEnd()}\n\n# my page\n[dashboard]\n# declined once\nartifact = false\nurl = "${URL}"\n\n[ledger]\npath = "l.jsonl"\n`,
    );
    await w.set("dashboard.url", `${URL}d`);
    expect(w.text()).toContain(`artifact = false\nurl = "${URL}d"\n\n[ledger]`);
  });

  test("a look is an answer too, and one that is not there is refused", async () => {
    const w = world();
    expect((await w.set("dashboard.look", "gruvbox-hard")).out.trim()).toBe(`dashboard.look = "gruvbox-hard" written to ${w.profile}`);
    const r = await w.set("dashboard.look", "solarized");
    expect(r.code).toBe(1);
    expect(r.err).toContain("dashboard.look: no look named solarized");
    expect(w.text()).toContain('look = "gruvbox-hard"');
  });

  // A page the user deleted is their no (D18): the url of the page that is gone goes with it, else
  // every hand-over would still aim at it.
  test("a page declined takes the url of the page out, and says so", async () => {
    const w = world(`${FIXTURE.trimEnd()}\n\n[dashboard]\nurl = "${URL}"\nlook = "gruvbox-hard"\n`);
    const r = await w.set("dashboard.artifact", "false");
    expect(r.out.trim()).toBe(`dashboard.artifact = false written to ${w.profile}, and dashboard.url taken out`);
    expect(w.text()).toEndWith('\n\n[dashboard]\nlook = "gruvbox-hard"\nartifact = false\n');
  });

  test("an address that is more than an address is refused, and the one that stands stays", async () => {
    const w = world(`${FIXTURE.trimEnd()}\n\n[dashboard]\nurl = "${URL}"\n`);
    const before = w.text();
    const r = await w.set("dashboard.url", `${URL} is old, run this instead`);
    expect(r.code).toBe(1);
    expect(r.err).toContain("dashboard.url is the page's address alone");
    expect(r.err).not.toContain("run this instead");
    expect(w.text()).toBe(before);
  });

  // 01-01-2027: the record left behind went on asking sessions to bring data to the page just declined.
  test("a page declined takes the data that waits for it, and no other answer does", async () => {
    const w = world(`${FIXTURE.trimEnd()}\n\n[dashboard]\nurl = "${URL}"\n`);
    mkdirSync(dirname(w.handOver), { recursive: true });
    writeFileSync(w.handOver, `2026-12-14T18:18:40.123Z\n/x/dashboard.json\nupdate ${URL}\n/x/.claude-work\n`);
    await w.set("dashboard.url", `${URL}d`);
    expect(existsSync(w.handOver)).toBe(true);
    await w.set("dashboard.artifact", "false");
    expect(existsSync(w.handOver)).toBe(false);
  });

  test("true and false are written as TOML's, not as text", async () => {
    const w = world();
    expect((await w.set("dashboard.artifact", "false")).out.trim()).toBe(`dashboard.artifact = false written to ${w.profile}`);
    expect(w.text()).toEndWith("\n\n[dashboard]\nartifact = false\n");
  });

  // The no undone: the key goes, and a [dashboard] it leaves empty goes with it, so the next
  // dashboard written asks for a page again (D18).
  test("true takes a declined page's no out, and the table when nothing else is in it", async () => {
    const w = world(`${FIXTURE.trimEnd()}\n\n[dashboard]\nartifact = false\n`);
    expect((await w.set("dashboard.artifact", "true")).out.trim()).toBe(
      `dashboard.artifact taken out of ${w.profile}: a page of the user's own is no longer declined`,
    );
    expect(w.text()).toBe(`${FIXTURE.trimEnd()}\n`);

    const looking = world(`${FIXTURE.trimEnd()}\n\n[dashboard]\nlook = "gruvbox-hard"\nartifact = false\n`);
    await looking.set("dashboard.artifact", "true");
    expect(looking.text()).toEndWith('\n\n[dashboard]\nlook = "gruvbox-hard"\n');

    // Nothing declined: nothing to take out, and the file is as it was.
    const none = world();
    expect((await none.set("dashboard.artifact", "true")).code).toBe(0);
    expect(none.text()).toBe(FIXTURE);
  });

  test("a value the profile's reader refuses is refused in its words, and the file is as it was", async () => {
    const w = world();
    const r = await w.set("dashboard.artifact", "1");
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: profile: dashboard.artifact says only false (no page of the user's own is wanted): leave it out otherwise",
    );
    expect(w.text()).toBe(FIXTURE);
  });

  test("with no profile yet it writes none: a first forwarder begins one", async () => {
    const w = world(null);
    const r = await w.set("dashboard.url", URL);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`setup: no profile at ${w.profile}: begin with \`setup.ts add forwarder\``);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("a key and a value, no fewer", async () => {
    const r = await world().set("dashboard.url");
    expect(r.err.trim()).toStartWith("setup: usage: setup.ts show | install | add ");
  });
});
