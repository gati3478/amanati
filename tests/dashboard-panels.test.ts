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
  test("the shipped page has the one slot, after customs and before the orders not shipped, and one script", () => {
    expect(source.split(PANEL_SLOT).length).toBe(2);
    expect(source.indexOf('id="customs"')).toBeLessThan(source.indexOf(PANEL_SLOT));
    expect(source.indexOf(PANEL_SLOT)).toBeLessThan(source.indexOf('id="ordered"'));
    expect(source.match(/<script>/g)).toEqual(["<script>"]);
  });

  test("with no panel the page is the shipped one, less the slot's mark", () => {
    expect(withPanels(source, [])).toBe(source.replace(PANEL_SLOT, ""));
  });

  test("a panel's markup stands at the slot and its script runs after the page's own, in the one script", () => {
    const page = withPanels(source, [PANEL]);
    expect(page).not.toContain(PANEL_SLOT);
    expect(page.match(/<script>/g)).toEqual(["<script>"]);
    expect(page.indexOf('id="demo"')).toBeGreaterThan(page.indexOf('id="customs"'));
    expect(page.indexOf('id="demo"')).toBeLessThan(page.indexOf('id="ordered"'));
    expect(page.indexOf('dash.draw("demo"')).toBeGreaterThan(page.indexOf('dash.draw("theme"'));
    expect(loadPage(page).declared.drawings).toContain("demo");
  });

  test("it draws with the page's own helpers and its own words", () => {
    const datasets = buildDashboard(scene("one", "2026-12-12T08:00:00Z"));
    expect(mountPage(datasets, {}, withPanels(source, [PANEL])).text("#demo p")).toEqual(["Demo of 1"]);
  });

  // A replacement string would read them as places in the page (28-12-2026, a planted fault).
  test("a panel's own dollar signs are its text", () => {
    const priced = PANEL.replace("Demo of", () => "$& $1 $$ of").replace("<h2>Demo", () => "<h2>$` $'");
    const page = withPanels(source, [priced]);
    expect(page).toContain("$& $1 $$ of");
    expect(page).toContain("<h2>$` $'</h2>");
  });

  test("several panels stand in the order given", () => {
    const second = PANEL.replaceAll("demo", "later");
    const page = withPanels(source, [PANEL, second]);
    expect(page.indexOf('id="demo"')).toBeLessThan(page.indexOf('id="later"'));
    expect(page.indexOf('dash.draw("demo"')).toBeLessThan(page.indexOf('dash.draw("later"'));
  });

  test("a panel with two scripts, or a page with no slot, is refused by name", () => {
    expect(() => withPanels(source, [`${PANEL}<script>1</script>`])).toThrow("a panel holds one script at most");
    expect(() => withPanels(source.replace(PANEL_SLOT, ""), [PANEL])).toThrow("the page has no slot for a panel");
  });
});
