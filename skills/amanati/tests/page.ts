// page.ts — the dashboard page's own code, loaded for a test without a browser: its script runs
// against a stand-in for the Data type's `dash` that records what the page declares, and gives back
// the page's views (pure: rows in, a tree of elements out) and the words its HTML holds.

import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_ROOT } from "./harness.ts";

export const PAGE = join(SKILL_ROOT, "dashboard", "index.html");

export type Node = string | { tag: string; attrs: Record<string, unknown>; children: Node[] };
type Rows = Record<string, unknown>[];

export type Page = {
  html: string;
  views: Record<string, (...args: never[]) => unknown> & {
    summary(parcels: Rows, todo: Rows, flights?: Rows): Rows;
    lede(summary: unknown, limits: unknown, now: number, next?: unknown): string[];
    next(row: unknown, w: Word): Node[];
    axis(rows: Rows, w: Word): { ticks: Node[]; today: Node[] };
    flights(rows: Rows, parcels: Rows, lines: Rows, summary: unknown, colors: string[], w: Word): Node[];
    customsSays(summary: unknown): string[];
    todo(rows: Rows, tier: string, w: Word): Node[];
    strip(summary: unknown, w: Word): Node[];
    parcels(parcels: Rows, lines: Rows, todo: Rows, w: Word): Node[];
    customs(parcels: Rows, limits: unknown, colors: string[], w: Word): Node[];
    months(rows: Rows): Node[];
    rates(rows: Rows, w: Word): Node[];
  };
  word: Word;
  declared: { loaders: string[]; calcs: string[]; drawings: string[] };
};
type Word = (key: string, fill?: Record<string, unknown>) => string;

export function loadPage(): Page {
  const html = readFileSync(PAGE, "utf8");
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
  const declared = { loaders: [] as string[], calcs: [] as string[], drawings: [] as string[] };
  const dash = {
    colors: ["c0", "c1", "c2"],
    loader: (id: string) => declared.loaders.push(id),
    calc: (id: string) => declared.calcs.push(id),
    draw: (name: string) => declared.drawings.push(name),
    onData: () => {},
    data: () => ({ status: "loading", data: [] }),
  };
  const window: { pd?: Page["views"] } = {};
  // The script touches the document only inside its drawings, which no test here runs.
  new Function("dash", "window", "document", script)(dash, window, undefined);

  const words = new Map([...html.matchAll(/data-word="([\w-]+)">([^<]*)</g)].map((m) => [m[1], m[2].replace(/&amp;/g, "&")]));
  const word: Word = (key, fill = {}) =>
    (words.get(key) ?? key).replace(/\{(\w+)\}/g, (all, name: string) => (name in fill ? String(fill[name]) : all));
  return { html, views: window.pd!, word, declared };
}

// A tree's text, as a reader gets it.
export const textOf = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(textOf).join("") : typeof n === "string" ? n : n.children.map(textOf).join("");

// Every element of a tree, depth first.
export function all(n: Node | Node[]): Exclude<Node, string>[] {
  if (typeof n === "string") {
    return [];
  }

  return Array.isArray(n) ? n.flatMap(all) : [n, ...n.children.flatMap(all)];
}

type Sets = Record<string, { rows: Rows; meta: unknown }>;

// The whole page in a stand-in document (happy-dom), with `dash` as far as the page uses it: each
// source answers with its part of the export, or with the status a test gives it; drawings under
// `hidden` are skipped, as the type skips them.
export function mountPage(
  datasets: Sets,
  status: Record<string, string> = {},
): { document: Document; text: (selector: string) => string[] } {
  const html = readFileSync(PAGE, "utf8");
  const window = new Window();
  const document = window.document as unknown as Document;
  document.body.innerHTML = html.replace(/<script>[\s\S]*<\/script>/, "");

  type Calc = { inputs: string[]; fn: (...rows: Rows[]) => Rows };
  const loaders: Record<string, { fn: (a: { answer: Sets }) => { data: Rows } }> = {};
  const calcs: Record<string, Calc> = {};
  const draws: [string, (el: Element) => void][] = [];
  const ons: (() => void)[] = [];
  const data = (id: string): { status: string; data: Rows } => {
    const sources = calcs[id]?.inputs ?? [id];
    const odd = sources.map((s) => status[s]).find((s) => s && s !== "ok");
    if (odd) {
      return { status: odd, data: [] };
    }

    return {
      status: "ok",
      data: calcs[id] ? calcs[id].fn(...calcs[id].inputs.map((i) => data(i).data)) : loaders[id].fn({ answer: datasets }).data,
    };
  };
  const dash = {
    colors: ["c0", "c1", "c2"],
    data,
    loader: (id: string, o: (typeof loaders)[string]) => {
      loaders[id] = o;
    },
    calc: (id: string, o: Calc) => {
      calcs[id] = o;
    },
    onData: (f: () => void) => ons.push(f),
    draw: (name: string, f: (el: Element) => void) => draws.push([name, f]),
  };
  new Function("dash", "window", "document", /<script>([\s\S]*)<\/script>/.exec(html)![1])(dash, window, document);
  ons.forEach((f) => f());
  for (const [name, f] of draws) {
    document.querySelectorAll(`[data-draw="${name}"]`).forEach((el) => {
      if (!el.closest("[hidden]")) {
        f(el);
      }
    });
  }

  const shown = (el: Element): boolean => !el.closest("[hidden]");
  return {
    document,
    text: (selector) =>
      [...document.querySelectorAll(selector)].filter(shown).map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()),
  };
}
