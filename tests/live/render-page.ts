#!/usr/bin/env bun
// render-page.ts — the dashboard drawn to PNGs from stand-in rows (tests/scenes.ts), for looking at
// a changed page before it is deployed, and for a picture in the README. It reads no profile and
// no forwarder: a scene is made up, as of now. Its pictures are judged by eye, so it is run by hand,
// on a real Chromium:
//
//   bun tests/live/render-page.ts --out <dir> [--scene busy|evening|many|one|empty] [--look <name|file>]
//       [--page <file>] [--months] [--screens] [--width <px>] [--height <px>] [--chromium <binary>]
//   --scene: one scene; every scene when left out
//   --look: a shipped look by name (plain, console, gruvbox-hard) or a look file; plain when left out
//   --page: another page source to draw in place of the shipped one (an older page, for a before)
//   --months: a year of made-up parcel money by month, as an add-on that reads a budget gives,
//       drawn by the panels of the add-ons installed beside the skill
//   --screens: at 390 px, each screen the route and the links open, too: <scene>-<theme>-390-<screen>.png
//   --width: that one width in CSS pixels, in place of 1440 and 390
//   --height: only the page's top, that many CSS pixels high (the README's picture is the busy
//       scene's top 830 at 1440)
//
// It writes <scene>-<theme>-<width>.png for light and dark at 1440 and 390 px, and prints each path.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openTab } from "../../plugin/skills/amanati/scripts/browser/browser.ts";
import { launchHeadless } from "../../plugin/skills/amanati/scripts/browser/browser-launch.ts";
import { buildDashboard, NO_EXTRAS } from "../../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { addons } from "../../plugin/skills/amanati/scripts/addon/addon.ts";
import { localPage, readLook, withPanels } from "../../plugin/skills/amanati/scripts/dashboard/dashboard-page.ts";
import { chromiumAt } from "../../plugin/skills/amanati/scripts/setup/machine.ts";
import { SKILL_ROOT } from "../harness.ts";
import { scene, SCENES, withMonths, type SceneName } from "../scenes.ts";

const SHIPPED = join(SKILL_ROOT, "dashboard");
const THEMES = ["light", "dark"] as const;
const WAIT_MS = 5_000;
const SCREENS = `[...document.querySelectorAll('[data-to]:not([data-to=""])')].filter((b) => !b.closest("[hidden]")).map((b) => b.dataset.to)`;
const press = (selector: string): string => `(document.querySelector(${JSON.stringify(selector)}).click(), true)`;

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const out = resolve(opt("--out") ?? fail("render-page: --out <dir> is needed"));
const scenes = opt("--scene") ? [opt("--scene") as SceneName] : [...SCENES];
if (!scenes.every((s) => SCENES.includes(s))) {
  fail(`render-page: --scene is one of ${SCENES.join(", ")}`);
}

const named = opt("--look") ?? "plain";
const lookFile = existsSync(named) ? named : join(SHIPPED, named === "plain" ? "look.json" : join("looks", `${named}.json`));
const look = readLook(readFileSync(lookFile, "utf8"));
// An older page has no slot and its own section for the months: it is drawn as it is.
const budgeted = args.includes("--months");
const panels = budgeted && !opt("--page") ? (await addons()).map((a) => a.dashboard.panel()) : [];
const source = withPanels(readFileSync(opt("--page") ?? join(SHIPPED, "index.html"), "utf8"), panels);
const runtime = readFileSync(join(SHIPPED, "local.js"), "utf8");
const widths = opt("--width") === undefined ? [1440, 390] : [Number(opt("--width"))];
const height = opt("--height") === undefined ? undefined : Number(opt("--height"));
if (height !== undefined && !(Number.isInteger(height) && height > 0)) {
  fail("render-page: --height is a whole number of CSS pixels");
}
if (!widths.every((w) => Number.isInteger(w) && w > 0)) {
  fail("render-page: --width is a whole number of CSS pixels");
}
const at = new Date().toISOString();

mkdirSync(out, { recursive: true });
const browser = await launchHeadless(opt("--chromium") ?? chromiumAt(process.platform, existsSync));
try {
  for (const name of scenes) {
    const datasets = buildDashboard(scene(name, at, budgeted ? withMonths(at) : NO_EXTRAS));
    const page = join(out, `${name}.html`);
    writeFileSync(page, localPage(source, look, runtime, datasets));
    for (const scheme of THEMES) {
      for (const width of widths) {
        const tab = await openTab(browser.base);
        try {
          await tab.navigate(pathToFileURL(page).href);
          // The page as it stands once its entrance is over, in the theme a reader chose.
          await tab.evaluate(
            `document.querySelector("#pd")?.classList.remove("pd-enter"), document.documentElement.setAttribute("data-theme", "${scheme}")`,
          );
          const png = join(out, `${name}-${scheme}-${width}.png`);
          writeFileSync(png, await tab.screenshot(height === undefined ? { width, scheme } : { width, scheme, height }));
          console.log(png);
          const screens =
            width === 390 && args.includes("--screens") ? await tab.waitFor<string[]>(SCREENS, WAIT_MS, "the page's screens") : [];
          for (const screen of screens) {
            await tab.waitFor(press(`[data-to="${screen}"]`), WAIT_MS, `the way to ${screen}`);
            const shot = join(out, `${name}-${scheme}-${width}-${screen}.png`);
            writeFileSync(shot, await tab.screenshot({ width, scheme }));
            console.log(shot);
            await tab.waitFor(press(".pd-back"), WAIT_MS, "the way back");
            await tab.waitFor('document.querySelector(".pd-away") ? null : true', WAIT_MS, "the home screen");
          }
        } finally {
          await tab.close();
        }
      }
    }
  }
} finally {
  await browser.stop();
}
