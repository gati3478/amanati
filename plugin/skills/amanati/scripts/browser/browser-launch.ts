// browser-launch.ts — a Chromium to talk to: a headless one of its own on an empty throwaway
// profile (launchHeadless, the profile's browser.chromium), or the debugging one, started from its
// binary with the port when none runs and never killed (ensureBrowser, the profile's [browser]):
// the user's own on its default profile, or a new profile's on a profile of its own (D14), beside
// the user's everyday browser. browser.ts opens the tabs.

import { BrowserError, NoBrowserError } from "./browser.ts";
import { ANOTHER_BROWSER, browserName, quitIt } from "../setup/machine.ts";
import { run } from "../core/proc.ts";
import type { Subprocess } from "bun";
import { spawn } from "node:child_process";
import { accessSync, closeSync, constants, openSync, readSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// Chromium writes the port it picked for --remote-debugging-port=0 into this profile file.
const PORT_FILE = "DevToolsActivePort";
const HEADLESS = "--headless";
const LAUNCH_TIMEOUT_MS = 15_000;
const LAUNCH_POLL_MS = 100;
const EXIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const BLANK_PAGE = "about:blank";
const MS_PER_SECOND = 1000;

export type Headless = { base: string; stop: () => Promise<void> };

// A headless Chromium of its own, on a new empty profile that stop() deletes; open tabs on `base`.
// Its control pipe (descriptors 3 and 4) carries nothing: Chromium quits when the pipe closes, which
// it does however this process ends, killed outright too, where no handler runs.
export async function launchHeadless(binary: string, timeoutMs: number = LAUNCH_TIMEOUT_MS): Promise<Headless> {
  if (!(await Bun.file(binary).exists())) {
    throw new BrowserError(`no Chromium at ${binary}: install it, or set browser.chromium in the profile`);
  }

  const profile = await mkdtemp(join(tmpdir(), "parcel-chromium-"));
  let proc: Subprocess;
  try {
    proc = Bun.spawn(
      [
        binary,
        HEADLESS,
        "--remote-debugging-port=0",
        "--remote-debugging-pipe",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        BLANK_PAGE,
      ],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    await rm(profile, { recursive: true, force: true });
    throw new BrowserError(`cannot run ${binary}: ${(e as Error).message}`);
  }

  // A script that exits or is interrupted before stop() still ends the browser: Chromium shuts its
  // helpers down on SIGTERM by itself. On exit nothing can wait, so the profile goes at once; on a
  // signal it goes once Chromium is gone, since Chromium writes to it while shutting down. The
  // signal is then re-raised with the handlers off, so the script still dies of it.
  const abandon = (): void => {
    proc.kill();
    rmSync(profile, { recursive: true, force: true });
  };

  const onSignal = (signal: NodeJS.Signals): void => {
    release();
    proc.kill();
    proc.exited.then(() => {
      rmSync(profile, { recursive: true, force: true });
      process.kill(process.pid, signal);
    });
  };

  const release = (): void => {
    process.off("exit", abandon);
    EXIT_SIGNALS.forEach((s) => process.off(s, onSignal));
  };

  process.once("exit", abandon);
  EXIT_SIGNALS.forEach((s) => process.once(s, onSignal));

  const stop = async (): Promise<void> => {
    release();
    proc.kill();
    await proc.exited;
    await rm(profile, { recursive: true, force: true });
  };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // A fresh handle each pass: one made before the file existed keeps reading it as empty.
    const portFile = Bun.file(join(profile, PORT_FILE));
    const port = (await portFile.exists()) ? (await portFile.text()).split("\n")[0]!.trim() : "";
    if (port) {
      return { base: `http://127.0.0.1:${port}`, stop };
    }

    if (proc.exitCode !== null) {
      break;
    }

    await Bun.sleep(LAUNCH_POLL_MS);
  }

  await stop();
  throw new BrowserError(`headless Chromium did not start within ${timeoutMs / MS_PER_SECOND} s`);
}

// The profile's [browser]: where the debugging port answers, the binary started when none does,
// and the folder of the profile of its own it runs on, where it has one.
export type BrowserSettings = { cdpUrl: string; chromium: string; userDataDir?: string };

// How ensureBrowser looks at the machine; the tests pass stand-ins.
export type BrowserProbe = {
  answers: () => Promise<boolean>; // the debugging port answers
  running: () => Promise<boolean>; // the browser runs, port or none: the user's Chromium, or one on its own profile
  launch: () => Promise<void>; // starts the binary with the port, detached from this script
  sleep: (ms: number) => Promise<void>;
};

const ATTACH_WAIT_MS = 15_000; // a started Chromium answers its port within this
const ATTACH_POLL_MS = 500;

const SCRIPT_START = "#!";
const CHILD_PROCESS = " --type="; // a renderer, a zygote: the browser's own processes, not the browser

// Whether the profile's Chromium is a launcher script and not the browser's binary: Debian's
// /usr/bin/chromium is a shell script that starts /usr/lib/chromium/chromium.
export function isLauncher(binary: string): boolean {
  let file: number;
  try {
    file = openSync(binary, "r");
  } catch {
    return false;
  }

  try {
    const start = Buffer.alloc(SCRIPT_START.length);
    readSync(file, start, 0, start.length, 0);
    return start.toString() === SCRIPT_START;
  } finally {
    closeSync(file);
  }
}

// A process's command line is the user's browser when it runs the binary itself, not headless (as
// launchHeadless runs it for printing). A path compared as text: no pattern can match by accident.
// No process carries a launcher's path: its browser is the binary of the launcher's name, at
// another path, that is no child process.
export function isUsersChromium(args: string, chromium: string, launcher = false): boolean {
  if (args.includes(HEADLESS)) {
    return false;
  }

  if (args === chromium || args.startsWith(`${chromium} `)) {
    return true;
  }

  const program = args.split(" ")[0]!;
  return launcher && program.startsWith("/") && basename(program) === basename(chromium) && !args.includes(CHILD_PROCESS);
}

// A browser on the profile of its own at `userDataDir`: a process started on that folder, not
// headless and no child of the browser's, whatever its binary (Chrome's Linux one is a launcher).
// The user's everyday browser, on its default profile, is not it and may stay open.
export function isOurs(args: string, userDataDir: string): boolean {
  return !args.includes(HEADLESS) && !args.includes(CHILD_PROCESS) && ` ${args} `.includes(` --user-data-dir=${userDataDir} `);
}

// What the debugging browser is started with: the port; on a profile of its own, that profile,
// with no first-run page and no question about the default browser.
export const debuggingArgs = (b: BrowserSettings, port: string): string[] => [
  `--remote-debugging-port=${port}`,
  ...(b.userDataDir === undefined ? [] : [`--user-data-dir=${b.userDataDir}`, "--no-first-run", "--no-default-browser-check"]),
];

const OWN_PROFILE = "Amanati's own profile";

// Started in a session of its own (setsid), so it outlives this script and no signal sent to the
// script's process group, a timeout's included, reaches it. `missing`: what is said when `binary`
// is no program.
export function launchDetached(
  binary: string,
  args: string[],
  missing = `no Chromium at ${binary}: set [browser] chromium in the profile to its binary`,
): void {
  const path = binary.includes("/") ? binary : Bun.which(binary, { PATH: process.env.PATH ?? "" });
  try {
    accessSync(path ?? binary, constants.X_OK);
  } catch {
    throw new NoBrowserError(missing);
  }

  spawn(path ?? binary, args, { detached: true, stdio: "ignore" }).unref();
}

// The machine as it is (never `open -a`, which can attach to a running app without the port).
function realProbe(b: BrowserSettings, port: string): BrowserProbe {
  const { cdpUrl, chromium, userDataDir } = b;
  return {
    answers: async () =>
      fetch(`${cdpUrl}/json/version`).then(
        (r) => r.ok,
        () => false,
      ),
    running: async () => {
      const lines = (await run(["/bin/ps", "-axo", "args="])).out.split("\n").map((line) => line.trim());
      if (userDataDir !== undefined) {
        return lines.some((line) => isOurs(line, userDataDir));
      }

      const launcher = isLauncher(chromium);
      return lines.some((line) => isUsersChromium(line, chromium, launcher));
    },
    launch: async () =>
      launchDetached(
        chromium,
        debuggingArgs(b, port),
        userDataDir === undefined ? undefined : `no program at ${chromium} to start: ${ANOTHER_BROWSER}`,
      ),
    sleep: (ms) => Bun.sleep(ms),
  };
}

// Where the debugging Chromium stands: its port answers, it runs without the port, or none runs.
// On a profile of its own, the port may answer while nothing runs on that profile's folder: a
// browser on another profile holds it ("another").
export type BrowserState = "answers" | "another" | "no-port" | "stopped";

export async function browserState(b: BrowserSettings, probe?: BrowserProbe): Promise<BrowserState> {
  const p = probe ?? realProbe(b, new URL(b.cdpUrl).port);
  if (await p.answers()) {
    return b.userDataDir === undefined || (await p.running()) ? "answers" : "another";
  }

  return (await p.running()) ? "no-port" : "stopped";
}

// The debugging browser, answering: started from its binary when none runs; when one runs without
// the port it is never killed, and the user is told what to do. Without a profile of its own it is
// the user's Chromium; with one, that profile's window, beside the user's everyday browser, and a
// browser answering from another profile is refused: its sessions are the user's own.
export async function ensureBrowser(b: BrowserSettings, probe?: BrowserProbe, platform: string = process.platform): Promise<void> {
  const { chromium, userDataDir } = b;
  const port = new URL(b.cdpUrl).port;
  const p = probe ?? realProbe(b, port);
  const state = await browserState(b, p);
  if (state === "answers") {
    return;
  }

  if (state === "another") {
    throw new NoBrowserError(
      `port ${port} answers from a browser on another profile, not ${browserName(chromium)} on ${OWN_PROFILE} at ${userDataDir}: ${quitIt(platform)}, then run this again; the script starts ${browserName(chromium)} there with --remote-debugging-port=${port}`,
    );
  }

  if (state === "no-port") {
    const running = userDataDir === undefined ? "Chromium" : `the ${browserName(chromium)} window on ${OWN_PROFILE}`;
    throw new NoBrowserError(
      `${running} is running without its debugging port: ${quitIt(platform)}, then run this again; the script starts it with --remote-debugging-port=${port}`,
    );
  }

  await p.launch();
  for (let waited = 0; waited < ATTACH_WAIT_MS; waited += ATTACH_POLL_MS) {
    if (await p.answers()) {
      return;
    }

    await p.sleep(ATTACH_POLL_MS);
  }

  throw new NoBrowserError(
    userDataDir === undefined
      ? `started ${chromium} with --remote-debugging-port=${port}, but it did not answer in ${ATTACH_WAIT_MS / 1_000} s: if Chromium was already open, quit it, then run this again`
      : `started ${browserName(chromium)} on ${OWN_PROFILE} with --remote-debugging-port=${port}, but it did not answer in ${ATTACH_WAIT_MS / 1_000} s: quit its window if one opened, then run this again`,
  );
}
