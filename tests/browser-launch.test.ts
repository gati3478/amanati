// Offline tests for browser-launch.ts against fake Chromium binaries: shell scripts that write the
// port file a headless launch reads, and stand-in probes for ensureBrowser.

import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserError, NoBrowserError } from "../plugin/skills/amanati/scripts/browser/browser.ts";
import {
  browserState,
  debuggingArgs,
  ensureBrowser,
  isLauncher,
  isOurs,
  isUsersChromium,
  launchDetached,
  launchHeadless,
} from "../plugin/skills/amanati/scripts/browser/browser-launch.ts";
import { fakeBin, SCRIPTS, tempDir } from "./harness.ts";

test("launchDetached finds a bare binary name on PATH, as spawn does", () => {
  const dir = tempDir();
  fakeBin(dir, "my-chromium", "exit 0");
  const path = process.env.PATH;
  process.env.PATH = dir;
  try {
    expect(() => launchDetached("my-chromium", [])).not.toThrow();
  } finally {
    process.env.PATH = path;
  }
});

test("launchDetached names a Chromium binary that is not there, at once", () => {
  expect(() => launchDetached("/nonexistent/chromium", [])).toThrow(
    new NoBrowserError("no Chromium at /nonexistent/chromium: set [browser] chromium in the profile to its binary"),
  );
});

describe("launchHeadless", () => {
  // Chromium writes the port it picked into <profile>/DevToolsActivePort.
  const WRITES_PORT = `for a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done
printf '4242\n/devtools/browser/x\n' > "$d/DevToolsActivePort"
exec /bin/sleep 30`;

  // A launch the test did not expect to succeed is stopped all the same, so no browser outlives
  // the run (three did on 16-11-2026).
  const launchOrError = (binary: string, timeoutMs: number) =>
    launchHeadless(binary, timeoutMs).then(
      async (h) => {
        await h.stop();
        return new Error("launched");
      },
      (e) => e,
    );

  test("reads the port the browser wrote; stop() ends it and deletes the profile", async () => {
    const dir = tempDir();
    fakeBin(dir, "chromium", WRITES_PORT);
    const headless = await launchHeadless(join(dir, "chromium"), 2000);
    try {
      expect(headless.base).toBe("http://127.0.0.1:4242");
    } finally {
      await headless.stop();
    }
  });

  test("a browser that never writes its port is stopped and named", async () => {
    const dir = tempDir();
    fakeBin(dir, "chromium", "exec /bin/sleep 30");
    expect((await launchOrError(join(dir, "chromium"), 300)).message).toMatch(/headless Chromium did not start within 0.3 s/);
  });

  test("no binary: says which setting to fix", async () => {
    const missing = join(tempDir(), "none");
    expect(existsSync(missing)).toBe(false);
    expect((await launchOrError(missing, 300)).message).toMatch(
      /no Chromium at .*none: install it, or set browser\.chromium in the profile/,
    );
  });

  // The fake browser records its pid and profile; the script then leaves without stop().
  const RECORDS_PID = `echo $$ > "$PID_FILE"
for a in "$@"; do case "$a" in --user-data-dir=*) echo "\${a#--user-data-dir=}" > "$PID_FILE.profile";; esac; done
${WRITES_PORT}`;

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  // As Chromium does: with the flag it ends when its control pipe, descriptor 3, closes, and here says so;
  // without it, not.
  const ENDS_WITH_PIPE = RECORDS_PID.replace(
    "exec /bin/sleep",
    'case "$*" in *--remote-debugging-pipe*) /bin/cat <&3 && : > "$PID_FILE.closed"; exit;; esac\nexec /bin/sleep',
  );

  async function leaveWith(
    ending: "exit" | "SIGTERM" | "SIGKILL",
    chromium = RECORDS_PID,
  ): Promise<{ pid: number; closed: boolean; profile: string; signal: NodeJS.Signals | number | null }> {
    const dir = tempDir();
    fakeBin(dir, "chromium", chromium);
    const pidFile = join(dir, "pid");
    const script = `import { launchHeadless } from ${JSON.stringify(join(SCRIPTS, "browser/browser-launch.ts"))};
await launchHeadless(${JSON.stringify(join(dir, "chromium"))}, 2000);
console.log("up");
${ending === "exit" ? "process.exit(0);" : "await new Promise(() => {});"}`;
    const proc = Bun.spawn([process.execPath, "-e", script], {
      env: { PATH: "/bin:/usr/bin", PID_FILE: pidFile },
      stdout: "pipe",
      stderr: "pipe",
    });
    const reader = proc.stdout.getReader();
    await reader.read();
    if (ending !== "exit") {
      proc.kill(ending);
    }

    await proc.exited;
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    for (let i = 0; i < 40 && alive(pid); i++) {
      await Bun.sleep(50);
    }

    return {
      pid,
      closed: existsSync(`${pidFile}.closed`),
      profile: readFileSync(`${pidFile}.profile`, "utf8").trim(),
      signal: proc.signalCode,
    };
  }

  test("a script that exits without stop() takes its browser and profile down", async () => {
    const left = await leaveWith("exit");
    expect(alive(left.pid)).toBe(false);
    expect(existsSync(left.profile)).toBe(false);
  });

  test("a script killed by a signal takes its browser and profile down, and dies of the signal", async () => {
    const left = await leaveWith("SIGTERM");
    expect(alive(left.pid)).toBe(false);
    expect(existsSync(left.profile)).toBe(false);
    expect(left.signal).toBe("SIGTERM");
  });

  // Ten browsers outlived their runs on 31-12-2026: no handler runs in a process killed outright.
  test("a script killed outright takes its browser down: the control pipe closes with it", async () => {
    const left = await leaveWith("SIGKILL", ENDS_WITH_PIPE);
    const outlived = alive(left.pid);
    if (outlived) {
      process.kill(left.pid);
    }

    rmSync(left.profile, { recursive: true, force: true });
    expect([left.signal, outlived, left.closed]).toEqual(["SIGKILL", false, true]);
  });

  test("a Chromium that cannot be run is named, and leaves no profile behind", async () => {
    const dir = tempDir();
    fakeBin(dir, "chromium", "exit 0");
    chmodSync(join(dir, "chromium"), 0o644);
    const before = readdirSync(tmpdir()).filter((n) => n.startsWith("parcel-chromium-")).length;
    const failure = await launchOrError(join(dir, "chromium"), 300);
    expect(failure).toBeInstanceOf(BrowserError);
    expect(failure.message).toMatch(/cannot run .*chromium: /);
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith("parcel-chromium-")).length).toBe(before);
  });
});

describe("ensureBrowser", () => {
  const deps = (o: { answers: boolean[]; running: boolean }) => {
    const calls: string[] = [];
    return {
      calls,
      d: {
        answers: async () => {
          calls.push("probe");
          return o.answers.shift() ?? false;
        },
        running: async () => o.running,
        launch: async () => {
          calls.push("launch");
        },
        sleep: async () => undefined,
      },
    };
  };
  const DEFAULT = { cdpUrl: "http://127.0.0.1:9333", chromium: "/bin/chromium" };

  test("a browser that answers is left alone", async () => {
    const { calls, d } = deps({ answers: [true], running: true });
    await ensureBrowser(DEFAULT, d);
    expect(calls).toEqual(["probe"]);
  });

  test("no Chromium running: it is started with the port, and waited for", async () => {
    const { calls, d } = deps({ answers: [false, false, true], running: false });
    await ensureBrowser(DEFAULT, d);
    expect(calls).toEqual(["probe", "launch", "probe", "probe"]);
  });

  test("Chromium running without the port: never killed, the user is told how, in their system's words", async () => {
    const { calls, d } = deps({ answers: [false], running: true });
    await expect(ensureBrowser(DEFAULT, d, "darwin")).rejects.toThrow(
      new NoBrowserError(
        "Chromium is running without its debugging port: quit it (⌘Q), then run this again; the script starts it with --remote-debugging-port=9333",
      ),
    );
    expect(calls).not.toContain("launch");

    const linux = deps({ answers: [false], running: true });
    await expect(ensureBrowser(DEFAULT, linux.d, "linux")).rejects.toThrow(
      new NoBrowserError(
        "Chromium is running without its debugging port: quit it, then run this again; the script starts it with --remote-debugging-port=9333",
      ),
    );
  });

  // A Chromium the running check did not see (a launcher it cannot follow) takes the new start as
  // a window of its own, and no port opens: the line says what to do about that too.
  test("started but never answering: said, with the port and what to do if one was open", async () => {
    const { d } = deps({ answers: [], running: false });
    await expect(ensureBrowser(DEFAULT, d)).rejects.toThrow(
      new NoBrowserError(
        "started /bin/chromium with --remote-debugging-port=9333, but it did not answer in 15 s: if Chromium was already open, quit it, then run this again",
      ),
    );
  });

  // D14: a browser of a profile of its own, beside the user's everyday one.
  const OWN = { cdpUrl: "http://127.0.0.1:9444", chromium: "/usr/bin/google-chrome-stable", userDataDir: "/data/amanati/browser" };

  test("on a profile of its own, running without the port: the message names that profile's window, not the user's browser", async () => {
    const { calls, d } = deps({ answers: [false], running: true });
    await expect(ensureBrowser(OWN, d, "darwin")).rejects.toThrow(
      new NoBrowserError(
        "the Google Chrome window on Amanati's own profile is running without its debugging port: quit it (⌘Q), then run this again; the script starts it with --remote-debugging-port=9444",
      ),
    );
    expect(calls).not.toContain("launch");
  });

  // The port answers, yet nothing runs on the profile's folder: a browser on another profile holds
  // it, the user's own sessions in it. Driving that is what a profile of its own is for avoiding.
  test("on a profile of its own, the port answered from another profile: refused, never started, the user told to quit it", async () => {
    const { calls, d } = deps({ answers: [true], running: false });
    await expect(ensureBrowser(OWN, d, "darwin")).rejects.toThrow(
      new NoBrowserError(
        "port 9444 answers from a browser on another profile, not Google Chrome on Amanati's own profile at /data/amanati/browser: quit it (⌘Q), then run this again; the script starts Google Chrome there with --remote-debugging-port=9444",
      ),
    );
    expect(calls).not.toContain("launch");
  });

  test("on a profile of its own, answering from it: left alone", async () => {
    const { calls, d } = deps({ answers: [true], running: true });
    await ensureBrowser(OWN, d);
    expect(calls).toEqual(["probe"]);
  });

  // Without a folder of its own there is nothing to tell the user's Chromium from: whatever answers is it.
  test("without a profile of its own, whatever answers is used", async () => {
    const { calls, d } = deps({ answers: [true], running: false });
    await ensureBrowser(DEFAULT, d);
    expect(calls).toEqual(["probe"]);
  });

  test("on a profile of its own, started but never answering: no other window is to blame", async () => {
    const { calls, d } = deps({ answers: [], running: false });
    await expect(ensureBrowser(OWN, d)).rejects.toThrow(
      new NoBrowserError(
        "started Google Chrome on Amanati's own profile with --remote-debugging-port=9444, but it did not answer in 15 s: quit its window if one opened, then run this again",
      ),
    );
    expect(calls.slice(0, 2)).toEqual(["probe", "launch"]);
  });
});

describe("a browser on a profile of its own (D14)", () => {
  const DIR = "/data/amanati/browser";
  const NOTHING_LISTENS = "http://127.0.0.1:9"; // loopback's discard port

  test("is started on that profile with no first-run page and no default-browser question; without one, with the port alone", () => {
    const chromium = "/usr/bin/google-chrome-stable";
    expect(debuggingArgs({ cdpUrl: NOTHING_LISTENS, chromium, userDataDir: DIR }, "9444")).toEqual([
      "--remote-debugging-port=9444",
      `--user-data-dir=${DIR}`,
      "--no-first-run",
      "--no-default-browser-check",
    ]);
    expect(debuggingArgs({ cdpUrl: NOTHING_LISTENS, chromium }, "9444")).toEqual(["--remote-debugging-port=9444"]);
  });

  // Chrome's Linux binary is a launcher script: its browser runs as /opt/google/chrome/chrome.
  test("runs when a browser process, not headless and not a child, was started on that profile's folder, whatever its binary", () => {
    const CHROME = "/opt/google/chrome/chrome";
    expect(isOurs(`${CHROME} --remote-debugging-port=9444 --user-data-dir=${DIR} --no-first-run`, DIR)).toBe(true);
    expect(isOurs(`/Applications/Brave Browser.app/Contents/MacOS/Brave Browser --user-data-dir=${DIR}`, DIR)).toBe(true);
    // The user's everyday browser, on its default profile, may stay open.
    expect(isOurs(`${CHROME} --remote-debugging-port=9333`, DIR)).toBe(false);
    expect(isOurs(CHROME, DIR)).toBe(false);
    expect(isOurs(`${CHROME} --type=renderer --user-data-dir=${DIR}`, DIR)).toBe(false);
    expect(isOurs(`${CHROME} --headless=new --user-data-dir=${DIR}`, DIR)).toBe(false);
    expect(isOurs(`${CHROME} --user-data-dir=${DIR}-old`, DIR)).toBe(false);
    expect(isOurs(`${CHROME} --user-data-dir=${DIR}/Default`, DIR)).toBe(false);
  });

  // The machine's own process list, asked as ensureBrowser asks it: bun stands in for a browser
  // started on the profile's folder.
  test("the real probe: a process on the profile's folder is ours, running without the port; one on another folder is not", async () => {
    const dir = join(tempDir(), "browser");
    const browser = Bun.spawn([process.execPath, "-e", "setTimeout(() => undefined, 30_000)", `--user-data-dir=${dir}`], {
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      await Bun.sleep(200);
      expect(await browserState({ cdpUrl: NOTHING_LISTENS, chromium: "/nowhere", userDataDir: dir })).toBe("no-port");
      expect(await browserState({ cdpUrl: NOTHING_LISTENS, chromium: "/nowhere", userDataDir: `${dir}-other` })).toBe("stopped");
    } finally {
      browser.kill();
      await browser.exited;
    }
  });
});

describe("the user's Chromium, and one started for them", () => {
  const BIN = "/Applications/Chromium.app/Contents/MacOS/Chromium";
  const NOTHING_LISTENS = "http://127.0.0.1:9"; // loopback's discard port

  test("only the binary itself, not headless, counts as the user's browser", () => {
    expect(isUsersChromium(BIN, BIN)).toBe(true);
    expect(isUsersChromium(`${BIN} --remote-debugging-port=9333`, BIN)).toBe(true);
    expect(isUsersChromium(`${BIN} --headless=new --user-data-dir=/tmp/x`, BIN)).toBe(false);
    expect(isUsersChromium(`grep ${BIN}`, BIN)).toBe(false);
    expect(isUsersChromium(`${BIN}X --flag`, BIN)).toBe(false);
  });

  // Debian's /usr/bin/chromium is a shell script that starts /usr/lib/chromium/chromium (seen
  // 13-12-2026): no process carries the launcher's path.
  test("a launcher script is not the process: the binary of its name that it starts is the user's browser", () => {
    const LAUNCHER = "/usr/bin/chromium";
    const RUNS = "/usr/lib/chromium/chromium";
    expect(isUsersChromium(RUNS, LAUNCHER, true)).toBe(true);
    expect(isUsersChromium(`${RUNS} --no-default-browser-check`, LAUNCHER, true)).toBe(true);
    expect(isUsersChromium(`${RUNS} --type=zygote --no-zygote-sandbox`, LAUNCHER, true)).toBe(false);
    expect(isUsersChromium(`${RUNS} --headless=new --user-data-dir=/tmp/x`, LAUNCHER, true)).toBe(false);
    expect(isUsersChromium("/usr/lib/chromium/chrome_crashpad_handler --monitor-self", LAUNCHER, true)).toBe(false);
    expect(isUsersChromium("grep chromium", LAUNCHER, true)).toBe(false);
    expect(isUsersChromium("chromium --flag", LAUNCHER, true)).toBe(false);
    expect(isUsersChromium(`${RUNS} --no-default-browser-check`, LAUNCHER)).toBe(false);
  });

  test("a launcher is a file that begins as a script; a binary, or no file, is not one", () => {
    const dir = tempDir();
    fakeBin(dir, "chromium", "exec /usr/lib/chromium/chromium");
    expect(isLauncher(join(dir, "chromium"))).toBe(true);
    expect(isLauncher(process.execPath)).toBe(false);
    expect(isLauncher(join(dir, "none"))).toBe(false);
  });

  // The machine's own process list, asked as ensureBrowser asks it: bun, under another name, stands
  // in for the browser's binary, started by nobody's launcher but named as one would start it.
  test("the real probe sees a launcher's browser running without the port, and none when only the name is elsewhere", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "lib"));
    const runs = join(dir, "lib", "parcel-fake-chromium");
    symlinkSync(process.execPath, runs);
    fakeBin(join(dir, "bin"), "parcel-fake-chromium", `exec ${runs}`);
    fakeBin(join(dir, "bin"), "parcel-other-chromium", `exec ${runs}`);
    const browser = Bun.spawn([runs, "-e", "setTimeout(() => undefined, 30_000)"], { stdout: "ignore", stderr: "ignore" });
    try {
      expect(await browserState({ cdpUrl: NOTHING_LISTENS, chromium: join(dir, "bin", "parcel-fake-chromium") })).toBe("no-port");
      expect(await browserState({ cdpUrl: NOTHING_LISTENS, chromium: join(dir, "bin", "parcel-other-chromium") })).toBe("stopped");
      expect(await browserState({ cdpUrl: NOTHING_LISTENS, chromium: runs })).toBe("no-port");
    } finally {
      browser.kill();
      await browser.exited;
    }
  });

  test("a started browser is in a session of its own: a signal to this run's group cannot reach it", async () => {
    const dir = tempDir();
    const bin = join(dir, "fake-chromium");
    writeFileSync(bin, `#!/bin/sh\n/bin/ps -o pgid= -p $$ > "${join(dir, "pgid")}"\n`);
    chmodSync(bin, 0o755);
    launchDetached(bin, []);
    for (let i = 0; i < 50 && !existsSync(join(dir, "pgid")); i++) {
      await Bun.sleep(20);
    }
    const ours = (await Bun.$`/bin/ps -o pgid= -p ${process.pid}`.text()).trim();
    expect(readFileSync(join(dir, "pgid"), "utf8").trim()).not.toBe(ours);
  });
});
