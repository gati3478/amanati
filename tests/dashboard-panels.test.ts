// An add-on's panel in the page (dashboard-page.ts, withPanels): the core page holds a slot and no
// add-on's section; a panel is a fragment its add-on ships, put in before the page is drawn
// locally or written to the user's own page. Both are one file with one script, one writer.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildDashboard } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { PANEL_SLOT, withPanels } from "../plugin/skills/amanati/scripts/dashboard/dashboard-page.ts";
import { loadPage, mountPage, PAGE } from "./page.ts";
import { scene } from "./scenes.ts";

const source = readFileSync(PAGE, "utf8");
const PANEL = [
  '<template class="pd-words"><span data-word="demo-title">Demo of {n}</span></template>',
  '<section class="pd-sec" id="demo"><h2>Demo</h2><p data-draw="demo" data-source="parcels"></p></section>',
  '<script>dash.draw("demo", (el) => put(el, word("demo-title", { n: rowsOf("parcels").length })));</script>',
].join("\n");

describe("the page's slot for panels", () => {
  test("the shipped page has the one slot, between the parcels and the fold, and one script", () => {
    expect(source.split(PANEL_SLOT).length).toBe(2);
    expect(source.indexOf('id="parcels"')).toBeLessThan(source.indexOf(PANEL_SLOT));
    expect(source.indexOf(PANEL_SLOT)).toBeLessThan(source.indexOf('id="rules"'));
    expect(source.match(/<script>/g)).toEqual(["<script>"]);
  });

  test("with no panel the page is the shipped one, less the slot's mark", () => {
    expect(withPanels(source, [])).toBe(source.replace(PANEL_SLOT, ""));
  });

  test("a panel's markup stands at the slot and its script runs after the page's own, in the one script", () => {
    const page = withPanels(source, [PANEL]);
    expect(page).not.toContain(PANEL_SLOT);
    expect(page.match(/<script>/g)).toEqual(["<script>"]);
    expect(page.indexOf('id="demo"')).toBeGreaterThan(page.indexOf('id="parcels"'));
    expect(page.indexOf('id="demo"')).toBeLessThan(page.indexOf('id="rules"'));
    expect(page.indexOf('dash.draw("demo"')).toBeGreaterThan(page.indexOf('dash.draw("parcels"'));
    expect(loadPage(page).declared.drawings).toContain("demo");
  });

  test("it draws with the page's own helpers and its own words", () => {
    const datasets = buildDashboard(scene("one", "2026-12-12T08:00:00Z"));
    expect(mountPage(datasets, {}, withPanels(source, [PANEL])).text("#demo p")).toEqual(["Demo of 1"]);
  });

  test("several panels stand in the order given", () => {
    const second = PANEL.replaceAll("demo", "other");
    const page = withPanels(source, [PANEL, second]);
    expect(page.indexOf('id="demo"')).toBeLessThan(page.indexOf('id="other"'));
    expect(page.indexOf('dash.draw("demo"')).toBeLessThan(page.indexOf('dash.draw("other"'));
  });

  test("a panel with two scripts, or a page with no slot, is refused by name", () => {
    expect(() => withPanels(source, [`${PANEL}<script>1</script>`])).toThrow("a panel holds one script at most");
    expect(() => withPanels(source.replace(PANEL_SLOT, ""), [PANEL])).toThrow("the page has no slot for a panel");
  });
});
