// dashboard-page.ts — the dashboard as one local file, for whoever has no page to hand the export
// to: the page's source (dashboard/index.html), the look (dashboard/look.json) as the tokens that
// source's CSS names, the datasets inline, and a small `dash` (dashboard/local.js). It loads
// nothing from anywhere. Pure.

import { ParcelError } from "./errors.ts";

// The look as the claude.ai Data type stores one (its `dash/look` document), so one file dresses
// the artifact and the local page alike. `system` is a note of whose look it is.
export type Palette = {
  ground: string;
  card: string;
  text: string;
  muted: string;
  border: string;
  good: string;
  warning: string;
  bad: string;
  charts: string[];
};
export type Look = {
  system?: { name: string };
  light: Palette;
  dark: Palette;
  corners: string;
  sizes: { caption: string; body: string; heading: string; title: string };
  fonts: { text: string; display: string };
};

const COLOURS = ["ground", "card", "text", "muted", "border", "good", "warning", "bad"] as const;
const SIZES = ["caption", "body", "heading", "title"] as const;
const HEX = /^#[0-9a-f]{6}$/i;
const PX = /^\d+px$/;
const FONT_NAMES = /^[\w .,'"-]+$/;

// A look is written into a stylesheet: each value is held to its shape, so none can carry a rule of its own.
export function readLook(text: string): Look {
  const bad = (what: string): never => {
    throw new ParcelError(`look.json: ${what}`);
  };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch (e) {
    return bad(`not JSON (${(e as Error).message})`);
  }

  const part = (name: string): Record<string, unknown> =>
    raw[name] && typeof raw[name] === "object" ? (raw[name] as Record<string, unknown>) : bad(`${name} is missing`);
  const held = (at: string, value: unknown, shape: RegExp, as: string): void => {
    if (typeof value !== "string" || !shape.test(value)) {
      bad(`${at} is not ${as}`);
    }
  };
  for (const theme of ["light", "dark"]) {
    const palette = part(theme);
    COLOURS.forEach((key) => held(`${theme}.${key}`, palette[key], HEX, "a colour as #rrggbb"));
    (Array.isArray(palette.charts) && palette.charts.length ? palette.charts : bad(`${theme}.charts is missing`)).forEach(
      (c: unknown, n: number) => held(`${theme}.charts[${n}]`, c, HEX, "a colour as #rrggbb"),
    );
  }

  held("corners", raw.corners, PX, "a length in px");
  SIZES.forEach((key) => held(`sizes.${key}`, part("sizes")[key], PX, "a length in px"));
  ["text", "display"].forEach((key) => held(`fonts.${key}`, part("fonts")[key], FONT_NAMES, "a list of font names"));
  return raw as unknown as Look;
}

// What a look does not say: the type's own spacing scale and medium weight, stood in for here.
const FIXED: Readonly<Record<string, string>> = {
  "--cds-font-weight-medium": "500",
  "--cds-gap-xs": "4px",
  "--cds-gap-sm": "8px",
  "--cds-gap-md": "12px",
  "--cds-gap-lg": "20px",
  "--cds-gap-xl": "32px",
  "--cds-pad-xs": "4px",
  "--cds-pad-sm": "8px",
  "--cds-pad-md": "12px",
  "--cds-pad-lg": "16px",
  "--cds-pad-xl": "24px",
};

const themed = (p: Palette): Record<string, string> => ({
  "--color-fg": p.text,
  "--color-fg-muted": p.muted,
  "--color-bg": p.ground,
  "--color-panel": p.card,
  "--color-border-line": p.border,
  "--color-ok": p.good,
  "--color-warn": p.warning,
  "--color-bad": p.bad,
  "--cds-text-secondary": p.muted,
  "--cds-chart-muted": p.border,
  "--cds-chart-status-critical": p.bad,
  "--cds-chart-grid": p.border,
  "--cds-chart-axis": p.border,
  "--cds-chart-reference": p.muted,
  ...Object.fromEntries(p.charts.map((c, n) => [`--dash-chart-${n}`, c])),
});

const shared = (look: Look): Record<string, string> => ({
  "--font-anthropic-sans": look.fonts.text,
  "--font-anthropic-serif": look.fonts.display,
  ...Object.fromEntries(SIZES.map((key) => [`--cds-font-size-${key}`, look.sizes[key]])),
  "--cds-radius": look.corners,
  ...FIXED,
});

// The tokens the type guarantees a page (its design reference, read 26-11-2026): the only ones the
// page's CSS may name, and every one of them is filled here.
export const GUARANTEED_TOKENS = [
  "--color-fg",
  "--color-fg-muted",
  "--color-bg",
  "--color-panel",
  "--color-border-line",
  "--color-ok",
  "--color-warn",
  "--color-bad",
  "--font-anthropic-sans",
  "--font-anthropic-serif",
  "--cds-font-size-caption",
  "--cds-font-size-body",
  "--cds-font-size-heading",
  "--cds-font-size-title",
  "--cds-font-weight-medium",
  "--cds-gap-xs",
  "--cds-gap-sm",
  "--cds-gap-md",
  "--cds-gap-lg",
  "--cds-gap-xl",
  "--cds-pad-xs",
  "--cds-pad-sm",
  "--cds-pad-md",
  "--cds-pad-lg",
  "--cds-pad-xl",
  "--cds-radius",
  "--cds-chart-muted",
  "--cds-chart-status-critical",
  "--cds-chart-grid",
  "--cds-chart-axis",
  "--cds-chart-reference",
  "--cds-text-secondary",
] as const;

const rule = (selector: string, tokens: Record<string, string>): string =>
  `${selector}{${Object.entries(tokens)
    .map(([name, value]) => `${name}:${value}`)
    .join(";")}}`;

// The page's frame: what the type's own document gives a page (a ground, the text defaults, a
// gutter, `hidden`, the loading placeholder), a measure the two columns read well at, and
// nothing let in from outside.
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'";
const FRAME = [
  'html{color-scheme:light dark}:root[data-theme="light"]{color-scheme:light}:root[data-theme="dark"]{color-scheme:dark}',
  "body{margin:0;padding:24px 16px 48px;background:var(--color-bg);color:var(--color-fg);font:var(--cds-font-size-body)/1.45 var(--font-anthropic-sans);-webkit-text-size-adjust:100%}",
  "#dash-root{position:relative;max-width:1180px;margin:0 auto}",
  "[hidden]{display:none!important}",
  ".dash-skeleton{color:transparent}",
  "#dash-error{color:var(--color-bad)}",
  "#dash-theme{position:absolute;top:-6px;right:0;z-index:1;padding:2px 10px;font:inherit;font-size:var(--cds-font-size-caption);color:var(--color-fg-muted);background:none;border:1px solid var(--color-border-line);border-radius:var(--cds-radius);cursor:pointer}",
].join("");

// The page follows the system's theme until its reader presses the switch (ruled 26-11-2026); the
// choice is kept in the browser for the next refresh of the same file. It runs before the page is
// drawn, so a kept theme is the first one painted. A browser may refuse a local file its storage:
// the switch then works for the visit.
const THEME_KEY = "parcel-dashboard-theme";
const SWITCH = `(() => {
  const root = document.documentElement;
  const button = document.getElementById("dash-theme");
  const kept = () => { try { return localStorage.getItem("${THEME_KEY}"); } catch { return null; } };
  const now = () => root.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const show = () => { button.textContent = now() === "dark" ? "Light" : "Dark"; button.hidden = false; };
  if (["light", "dark"].includes(kept())) { root.setAttribute("data-theme", kept()); }
  button.addEventListener("click", () => {
    root.setAttribute("data-theme", now() === "dark" ? "light" : "dark");
    try { localStorage.setItem("${THEME_KEY}", now()); } catch {}
    show();
  });
  show();
})();`;

// Where an add-on's panel stands in the page: after the parcels, before the fold.
export const PANEL_SLOT = "<!-- panels -->";
const SCRIPT = /<script>([\s\S]*?)<\/script>/g;
const SCRIPT_END = "</script>";

// The page with its add-ons' panels in it (addon.ts, `dashboard.panel`): each panel's markup, its
// words and styles with it, at the slot; its script after the page's own, inside the page's one
// script, so it runs in that scope and the page keeps one writer. With no panel, the shipped page.
export function withPanels(source: string, panels: string[]): string {
  if (panels.length > 0 && !source.includes(PANEL_SLOT)) {
    throw new Error("the page has no slot for a panel");
  }

  const scripts = panels.flatMap((panel) => {
    const found = [...panel.matchAll(SCRIPT)];
    if (found.length > 1) {
      throw new Error("a panel holds one script at most");
    }

    return found.map((m) => m[1]);
  });
  const placed = source.replace(PANEL_SLOT, () => panels.map((panel) => panel.replace(SCRIPT, "").trim()).join("\n\n"));
  const end = placed.lastIndexOf(SCRIPT_END);
  return scripts.length === 0 ? placed : `${placed.slice(0, end)}${scripts.join("\n")}${placed.slice(end)}`;
}

// JSON inside a <script>: a "<" from outside (an item's title) is written as its escape, so no
// text can close the script or open a comment in it.
const inline = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

export function localPage(source: string, look: Look, runtime: string, datasets: unknown): string {
  const colours = look.light.charts.map((_, n) => `var(--dash-chart-${n})`);
  const dark = themed(look.dark);
  const style = `${rule(":root", { ...shared(look), ...themed(look.light) })}@media (prefers-color-scheme: dark){${rule(':root:not([data-theme="light"])', dark)}}${rule(':root[data-theme="dark"]', dark)}${FRAME}`;
  return [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<meta http-equiv="Content-Security-Policy" content="${POLICY}"><title>Parcels</title><style>${style}</style></head><body>`,
    `<script>${runtime}</script><script>localDash(${inline(datasets)}, ${inline(colours)});</script>`,
    // The switch stands in the page's own column, at its top corner, and is there before the page is drawn.
    `<div id="dash-root"><button id="dash-theme" type="button" aria-label="Switch between light and dark" hidden></button><script>${SWITCH}</script>`,
    `${source}</div><script>dash.run();</script></body></html>`,
  ].join("\n");
}
