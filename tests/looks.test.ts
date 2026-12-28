// The looks the skill ships: `dashboard/look.json`, what a stranger's page wears (no one's taste:
// plain colours, the reader's own fonts), and `dashboard/looks/`, others a profile names with
// `[dashboard] look`. Each is the Data type's own look document, and each can be read.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readLook, type Palette } from "../plugin/skills/amanati/scripts/dashboard/dashboard-page.ts";
import { SKILL_ROOT } from "./harness.ts";

const DASHBOARD = join(SKILL_ROOT, "dashboard");
const LOOKS = join(DASHBOARD, "looks");
const shipped = ["look.json", ...readdirSync(LOOKS).map((f) => join("looks", f))];

// WCAG 2's contrast of two colours as #rrggbb.
function contrast(a: string, b: string): number {
  const luminance = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const TEXT_MIN = 7; // body text on the page and on a card
const SMALL_MIN = 4.5; // muted captions and the three status colours, on either
const MARK_MIN = 3; // a drawn mark (WCAG 1.4.11): a place's boxes and line, in its chart colour
const PLACES = 4; // not shipped, shipped, at the warehouse, in the air; Tbilisi is `good`
// The fifth chart colour is the user's move. It is a fill with words on it, black or white by how
// light it is (the page's --pd-on-move), and ringed in ink where it is a mark, so it is held to its
// words and not to the ground: a yellow on a light gray cannot be both.
const FILL_LIGHT_AT = 0.6;

// The lightness OKLCH gives a colour, which the page's ink turns on.
function lightness(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const [l, m, s] = [
    0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!,
    0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!,
    0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!,
  ].map(Math.cbrt);
  return 0.2104542553 * l! + 0.793617785 * m! - 0.0040720468 * s!;
}

describe.each(shipped)("%s", (file) => {
  const look = readLook(readFileSync(join(DASHBOARD, file), "utf8"));

  test("is a look the page takes, and every word on it can be read in both themes", () => {
    const low: string[] = [];
    for (const [theme, p] of [
      ["light", look.light],
      ["dark", look.dark],
    ] as [string, Palette][]) {
      for (const on of [p.ground, p.card]) {
        const held = (name: string, colour: string, min: number): unknown =>
          contrast(colour, on) < min && low.push(`${theme} ${name} ${colour} on ${on}: ${contrast(colour, on).toFixed(2)}`);
        held("text", p.text, TEXT_MIN);
        (
          [
            ["muted", p.muted],
            ["good", p.good],
            ["warning", p.warning],
            ["bad", p.bad],
          ] as const
        ).forEach(([name, colour]) => held(name, colour, SMALL_MIN));
      }
    }

    expect(low).toEqual([]);
  });

  test("has a chart colour for each of the four places before Tbilisi, each one seen on the page and on a card in both themes", () => {
    const low: string[] = [];
    for (const [theme, p] of [
      ["light", look.light],
      ["dark", look.dark],
    ] as [string, Palette][]) {
      expect(p.charts).toHaveLength(PLACES + 1);
      expect(new Set(p.charts).size).toBe(p.charts.length);
      for (const on of [p.ground, p.card]) {
        low.push(
          ...p.charts
            .slice(0, PLACES)
            .filter((c) => contrast(c, on) < MARK_MIN)
            .map((c) => `${theme} chart ${c} on ${on}: ${contrast(c, on).toFixed(2)}`),
        );
      }
    }

    expect(low).toEqual([]);
  });

  test("the colour of a move carries its words in both themes", () => {
    for (const p of [look.light, look.dark]) {
      const fill = p.charts[PLACES]!;
      expect(contrast(fill, lightness(fill) > FILL_LIGHT_AT ? "#000000" : "#ffffff")).toBeGreaterThanOrEqual(TEXT_MIN);
    }
  });
});

test("the default look is no one's taste: it names its own system, and no font a reader may lack", () => {
  const look = readLook(readFileSync(join(DASHBOARD, "look.json"), "utf8"));
  expect(look.system).toEqual({ name: "Plain" });
  expect(look.fonts.text).toBe("system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif");
  expect(look.fonts.display).toBe(look.fonts.text);
});

test("the others are shipped beside it, by name", () => {
  const names = Object.fromEntries(readdirSync(LOOKS).map((f) => [f, readLook(readFileSync(join(LOOKS, f), "utf8")).system?.name]));
  expect(names).toEqual({ "console.json": "Console", "gruvbox-hard.json": "Gruvbox Hard" });
});
