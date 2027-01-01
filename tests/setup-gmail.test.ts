// `setup.ts add mailbox` where the session may already have the address's Gmail: it is tried first, by
// one call the stand-in session makes (fake-gmail.ts), and offered only once it answered for that
// address. Anything else goes on over IMAP, as it does outside Claude Code.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asked, type Connection, drive, type FakeMail, jobsLeft, SERVER, type Session, session } from "./fake-gmail.ts";
import { runScript } from "./harness.ts";
import { calls, installable, stopWorlds, stored, world, type World, written } from "./setup-world.ts";

afterEach(stopWorlds);

const ADDRESS = "ana@gmail.com";
const SECRETS = '[secrets]\nmanager = "proton-pass"\n';
const ADD = ["setup.ts", "add", "mailbox", ADDRESS];
const MAIL: FakeMail = { id: "1a2b3c4d5e6f7081", date: "2026-12-20T10:00:00Z", from: "a@shop.example", subject: "Hello" };
// More than the one thread the trial asks for, as any real mailbox holds.
const MAILS = [1, 2, 3].map((n): FakeMail => ({ ...MAIL, id: `1a2b3c4d5e6f708${n}` }));
const gmailOf = (address: string, mails = MAILS, server = SERVER): Connection => ({ server, address, mails });

function seeded(gmails: Connection[], boxes = ""): { w: World; s: Session } {
  const w = world();
  mkdirSync(dirname(w.profile), { recursive: true });
  writeFileSync(w.profile, SECRETS + boxes);
  return { w, s: session(w.env, gmails) };
}

const boxes = (w: World): unknown => written(w).mailboxes;
const TAKEN = { name: "gmail", through: "gmail-tools", user: ADDRESS };
const IMAP_TWIN = `\n[[mailboxes]]\nname = "gmail"\nimap = "imaps://imap.gmail.com:993"\nuser = "a.na@gmail.com"\npassword = "Personal/Mail"\nsearch = ["INBOX"]\n`;

describe("a Gmail connected to the account", () => {
  test("is tried by one call, then offered; yes writes the mailbox, and no password or server is asked for", async () => {
    const { w, s } = seeded([gmailOf(ADDRESS)]);
    const offered = await drive(s, ADD);
    expect(offered.code).toBe(1);
    expect(offered.err).toContain(`The Gmail of ${ADDRESS} is connected to this Claude account. Read its order mail through that?`);
    expect(offered.err).toMatch(/^--gmail$/m);
    expect(offered.err).toContain("  n  needs an app password; quicker, can archive arrived orders' mail");
    expect(s.calls.map((c) => [c.tool, c.input])).toEqual([["search_threads", { query: "in:anywhere", pageSize: 1 }]]);
    expect(readFileSync(w.profile, "utf8")).toBe(SECRETS);

    const r = await drive(s, [...ADD, "--gmail", "y"]);
    expect(r.err).toBe("");
    expect(r.out).toContain(`  ok   gmail: the Gmail of ${ADDRESS} answers through this session`);
    expect(boxes(w)).toEqual([TAKEN]);
    expect(s.calls.length).toBe(1);
    expect(calls(w).filter((c) => /pass-cli|himalaya/.test(c))).toEqual([]);
    expect(jobsLeft(s)).toBe(false);
  });

  test("--gmail y from the start needs the one call and no question", async () => {
    const { w, s } = seeded([gmailOf(ADDRESS)]);
    const r = await drive(s, [...ADD, "--gmail", "y"]);
    expect(r.err).toBe("");
    expect(s.stops[0]).toContain(`\`setup.ts add mailbox ${ADDRESS} --gmail y\``);
    expect(boxes(w)).toEqual([TAKEN]);
  });

  test("no goes on over IMAP, as does a session with no Gmail tools, whose stop names the command", async () => {
    const { w, s } = seeded([gmailOf(ADDRESS)]);
    stored(w, { vault: "Personal", title: "Mail", urls: ["https://myaccount.google.com/apppasswords"], email: ADDRESS });
    const first = await runScript("setup.ts", ADD.slice(1), s.env);
    expect(asked(first.err).length).toBe(1);
    expect(first.err).toContain(`make no call: run \`setup.ts add mailbox ${ADDRESS} --gmail n\`, which goes on over IMAP.`);

    await runScript("setup.ts", [...ADD.slice(1), "--gmail", "n"], s.env);
    expect(calls(w).some((c) => c.includes("pass-cli"))).toBe(true);
    expect(s.calls).toEqual([]);
    expect(jobsLeft(s)).toBe(false);
  });

  test("of a domain whose mail goes to Google's is tried; of any other domain, or outside Claude Code, nothing is", async () => {
    const { s } = seeded([]);
    const at = async (address: string, env = s.env, more: string[] = []) =>
      asked((await runScript("setup.ts", ["add", "mailbox", address, ...more], env)).err).length;
    expect(await at("me@workspace.test")).toBe(1);
    expect(await at("me@googlemail.com")).toBe(1);
    expect(await at("me@provider.test")).toBe(0);
    expect(await at("me@filtered.test")).toBe(0);
    expect(await at("me@proton.me")).toBe(0);
    expect(await at(ADDRESS, { ...s.env, CLAUDECODE: "" })).toBe(0);
    // A flag only IMAP has is that choice made.
    expect(await at("me@workspace.test", s.env, ["--imap", "imap.gmail.com:993"])).toBe(0);
  });

  test("another account's Gmail is not taken for it, and one with no mail names no account", async () => {
    const other = seeded([gmailOf("bea@gmail.com")]);
    await runScript("setup.ts", ADD.slice(1), other.s.env);
    await expect(drive(other.s, ADD)).rejects.toThrow("still asking");
    expect(other.s.shown[0]).toContain("Not kept. These Gmail tools are another account's.");
    expect(other.s.shown[0]).toContain(`run \`setup.ts add mailbox ${ADDRESS} --gmail n\``);
    expect(boxes(other.w)).toBeUndefined();

    const empty = seeded([gmailOf(ADDRESS, [])]);
    const r = await drive(empty.s, ADD);
    expect(r.err.trim()).toBe(
      `setup: the Gmail that answered holds no mail, so nothing says it is ${ADDRESS}'s. Run this again to ask once more; \`setup.ts add mailbox ${ADDRESS} --gmail n\` goes on over IMAP`,
    );
    expect(jobsLeft(empty.s)).toBe(false);
  });
});

describe("what does not go with it is refused, before any call", () => {
  const refused = async (args: string[], box = "", env: Record<string, string> = {}): Promise<string> => {
    const { s } = seeded([gmailOf(ADDRESS)], box);
    const r = await runScript("setup.ts", ["add", "mailbox", ADDRESS, ...args], { ...s.env, ...env });
    expect(r.code).toBe(1);
    expect(asked(r.err)).toEqual([]);
    return r.err.trim();
  };

  test("archiving, a server, another word than y or n, and a run outside Claude Code", async () => {
    expect(await refused(["--gmail", "y", "--archive", "y"])).toBe(
      "setup: a mailbox read through the session's Gmail tools takes no --archive: leave it out, or give --gmail n",
    );
    expect(await refused(["--gmail", "y", "--imap", "imap.gmail.com:993"])).toContain("takes no --imap");
    expect(await refused(["--gmail", "maybe"])).toBe("setup: --gmail takes y or n, not maybe");
    expect(await refused(["--gmail", "y"], "", { CLAUDECODE: "" })).toContain("only a Claude Code session has the Gmail");
  });

  test("an address the profile has, in either kind and however it is dotted", async () => {
    expect(await refused([], IMAP_TWIN)).toBe(
      `setup: ${ADDRESS} is in the profile, as mailbox gmail: \`setup.ts set mailboxes.gmail.archive y\` has its received mail archived, \`setup.ts remove mailbox gmail\` takes it out`,
    );
    const TWIN = `\n[[mailboxes]]\nname = "gmail"\nthrough = "gmail-tools"\nuser = "an.a@googlemail.com"\n`;
    for (const args of [[], ["--gmail", "n"], ["--gmail", "y"]]) {
      expect(await refused(args, TWIN)).toBe(
        `setup: ${ADDRESS} is in the profile, as mailbox gmail: \`setup.ts remove mailbox gmail\` takes it out`,
      );
    }
  });
});

test("it needs what an invoice is read and printed with, and not himalaya", async () => {
  const { w, s } = seeded([gmailOf(ADDRESS)]);
  rmSync(join(w.dir, "himalaya"));
  const r = await drive(s, [...ADD, "--gmail", "y"]);
  expect(r.err).toBe("");

  const bare = seeded([gmailOf(ADDRESS)]);
  rmSync(join(bare.w.dir, "himalaya"));
  rmSync(join(bare.w.dir, "pdftotext"));
  installable(bare.w, ["pdftotext"]);
  const stop = await drive(bare.s, [...ADD, "--gmail", "y"]);
  expect(stop.err).toContain("poppler");
  expect(stop.err).not.toContain("himalaya");
  expect(boxes(bare.w)).toBeUndefined();
});

describe("once it is in the profile", () => {
  const TABLE = `\n[[mailboxes]]\nname = "gmail"\nthrough = "gmail-tools"\nuser = "${ADDRESS}"\n`;
  const run = async (args: string[]): Promise<{ w: World; code: number; out: string; err: string }> => {
    const { w, s } = seeded([], TABLE);
    return { w, ...(await runScript("setup.ts", args, s.env)) };
  };

  test("show says how it is read, and never whose it is", async () => {
    const r = await run(["show"]);
    expect(r.out).toContain("mailbox gmail: through the session's own Gmail tools, archives nothing");
    expect(r.out).not.toContain(ADDRESS);
  });

  test("its archiving is no answer to set: refused with the way to IMAP, and no one is told to set it", async () => {
    const r = await run(["set", "mailboxes.gmail.archive", "y"]);
    expect(r.err.trim()).toBe(
      `setup: mailbox gmail is read through the session's own Gmail tools, so its mail is never moved: \`setup.ts remove mailbox gmail\`, then \`setup.ts add mailbox ${ADDRESS} --gmail n --archive y\`, reads it over IMAP`,
    );
    expect((await run(["set", "nothing.here", "y"])).err).not.toContain("mailboxes.gmail.archive");
  });

  test("remove takes it out", async () => {
    const r = await run(["remove", "mailbox", "gmail"]);
    expect(r.out).toContain("mailbox gmail removed");
    expect(readFileSync(r.w.profile, "utf8")).not.toContain("gmail");
  });
});
