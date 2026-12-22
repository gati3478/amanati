// The suite is sealed from the user's files and from the network: no test reaches for a folder
// while HOME is not a temp folder, and NBG's address is a dead one unless a test names its own
// stand-in.

import { expect, test } from "bun:test";
import { nbgRates } from "../plugin/skills/amanati/scripts/core/nbg.ts";
import { runScript, tempDir } from "./harness.ts";

const PRINT_NBG = "console.log(process.env.AMANATI_NBG_URL)";

test("in the test process NBG's address is a dead one on loopback", async () => {
  expect(process.env.AMANATI_NBG_URL).toStartWith("http://127.0.0.1:");
  await expect(nbgRates()).rejects.toThrow();
});

test("a script a test runs gets the dead address, unless its env names one", async () => {
  expect((await runScript("-e", [PRINT_NBG], { HOME: tempDir() })).out.trim()).toBe(process.env.AMANATI_NBG_URL!);
  expect((await runScript("-e", [PRINT_NBG], { HOME: tempDir(), AMANATI_NBG_URL: "http://127.0.0.1:1/nbg" })).out.trim()).toBe(
    "http://127.0.0.1:1/nbg",
  );
});

test("the carriers' trackers are a dead address on loopback, in the test process and in a script a test runs", async () => {
  const PRINT_TRACKERS = "console.log(process.env.AMANATI_TRACKERS_URL)";
  expect(process.env.AMANATI_TRACKERS_URL).toStartWith("http://127.0.0.1:");
  expect((await runScript("-e", [PRINT_TRACKERS], { HOME: tempDir() })).out.trim()).toBe(process.env.AMANATI_TRACKERS_URL!);
});

test("run from the tests' folder, where no bunfig.toml seals HOME, a test that reaches for a folder stops", async () => {
  const proc = Bun.spawn([process.execPath, "test", "./state.test.ts"], {
    cwd: import.meta.dir,
    env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent-home-of-a-test" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect(code).not.toBe(0);
  expect(out + err).toContain("HOME is not a temp folder");
});
