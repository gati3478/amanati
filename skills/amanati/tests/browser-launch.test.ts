// Offline tests for browser-launch.ts against fake Chromium binaries: shell scripts that write the
// port file a headless launch reads, and stand-in probes for ensureBrowser.

import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserError, NoBrowserError } from "../scripts/browser.ts";
import { ensureBrowser, isUsersChromium, launchDetached, launchHeadless } from "../scripts/browser-launch.ts";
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

  async function leaveWith(ending: "exit" | "SIGTERM"): Promise<{ pid: number; profile: string; signal: NodeJS.Signals | number | null }> {
    const dir = tempDir();
    fakeBin(dir, "chromium", RECORDS_PID);
    const pidFile = join(dir, "pid");
    const script = `import { launchHeadless } from ${JSON.stringify(join(SCRIPTS, "browser-launch.ts"))};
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
    if (ending === "SIGTERM") {
      proc.kill("SIGTERM");
    }

    await proc.exited;
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    for (let i = 0; i < 40 && alive(pid); i++) {
      await Bun.sleep(50);
    }

    return { pid, profile: readFileSync(`${pidFile}.profile`, "utf8").trim(), signal: proc.signalCode };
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
  const URL_9333 = "http://127.0.0.1:9333";

  test("a browser that answers is left alone", async () => {
    const { calls, d } = deps({ answers: [true], running: true });
    await ensureBrowser(URL_9333, "/bin/chromium", d);
    expect(calls).toEqual(["probe"]);
  });

  test("no Chromium running: it is started with the port, and waited for", async () => {
    const { calls, d } = deps({ answers: [false, false, true], running: false });
    await ensureBrowser(URL_9333, "/bin/chromium", d);
    expect(calls).toEqual(["probe", "launch", "probe", "probe"]);
  });

  test("Chromium running without the port: never killed, the user is told how", async () => {
    const { calls, d } = deps({ answers: [false], running: true });
    await expect(ensureBrowser(URL_9333, "/bin/chromium", d)).rejects.toThrow(
      "Chromium is running without its debugging port: quit it (⌘Q), then run this again; the script starts it with --remote-debugging-port=9333",
    );
    expect(calls).not.toContain("launch");
  });

  test("started but never answering: said, with the port", async () => {
    const { d } = deps({ answers: [], running: false });
    await expect(ensureBrowser(URL_9333, "/bin/chromium", d)).rejects.toThrow(
      "started /bin/chromium with --remote-debugging-port=9333, but it did not answer",
    );
  });
});

describe("the user's Chromium, and one started for them", () => {
  const BIN = "/Applications/Chromium.app/Contents/MacOS/Chromium";

  test("only the binary itself, not headless, counts as the user's browser", () => {
    expect(isUsersChromium(BIN, BIN)).toBe(true);
    expect(isUsersChromium(`${BIN} --remote-debugging-port=9333`, BIN)).toBe(true);
    expect(isUsersChromium(`${BIN} --headless=new --user-data-dir=/tmp/x`, BIN)).toBe(false);
    expect(isUsersChromium(`grep ${BIN}`, BIN)).toBe(false);
    expect(isUsersChromium(`${BIN}X --flag`, BIN)).toBe(false);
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
