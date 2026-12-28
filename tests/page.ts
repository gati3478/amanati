// page.ts — the dashboard page's own code, loaded for a test without a browser: its script runs
// against a stand-in for the Data type's `dash` that records what the page declares, and gives back
// the page's views (pure: rows in, a tree of elements out) and the words its HTML holds.

import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_ROOT } from "./harness.ts";

export const PAGE = join(SKILL_ROOT, "dashboard", "index.html");

// The chart colours a test's `dash` hands the page: a name each, so a test reads which was used.
export const COLORS = ["c0", "c1", "c2", "c3", "c4"];

export type Node = string | { tag: string; attrs: Record<string, unknown>; children: Node[] };
type Rows = Record<string, unknown>[];
// What a view is handed: the datasets' rows by name, with `limits` its one row.
export type Data = { parcels: Rows; lines: Rows; todo: Rows; flights: Rows; months: Rows; limits: Record<string, unknown> };
export const dataOf = (sets: Record<string, { rows: Rows }>): Data =>
  ({ ...Object.fromEntries(Object.entries(sets).map(([id, set]) => [id, set.rows])), limits: sets.limits!.rows[0] }) as Data;

export type Page = {
  html: string;
  views: Record<string, (...args: never[]) => unknown> & {
    summary(parcels: Rows, todo: Rows): Rows;
    older(limits: unknown): boolean;
    behind(limits: unknown): boolean;
    errand(d: Data, now: number, w: Word): Node[];
    next(d: Data, w: Word): Node | null;
    route(d: Data, w: Word): Node[];
    reach(flights: Rows): number;
    air(d: Data, w: Word): Node;
    list(station: string, d: Data, w: Word): Node[];
    folded(rows: Node[], key: string, w: Word, over?: number, to?: number): Node[];
    orders(d: Data, w: Word): Node[];
    customs(d: Data, w: Word): Node[];
    rates(rows: Rows, w: Word): Node[];
    records(flights: Rows, w: Word): Node[];
  };
  word: Word;
  declared: { loaders: string[]; calcs: string[]; drawings: string[] };
};
type Word = (key: string, fill?: Record<string, unknown>) => string;

// `html`: another page than the shipped one, as an add-on's panel makes it (dashboard-page.ts, withPanels).
export function loadPage(html: string = readFileSync(PAGE, "utf8")): Page {
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const declared = { loaders: [] as string[], calcs: [] as string[], drawings: [] as string[] };
  const dash = {
    colors: COLORS,
    loader: (id: string) => declared.loaders.push(id),
    calc: (id: string) => declared.calcs.push(id),
    draw: (name: string) => declared.drawings.push(name),
    onData: () => {},
    data: () => ({ status: "loading", data: [] }),
  };
  const window: { pd?: Page["views"] } = {};
  // The script touches the document only inside its drawings, which no test here runs.
  new Function("dash", "window", "document", script)(dash, window, undefined);

  const words = new Map(
    [...html.matchAll(/data-word="([\w-]+)">([^<]*)</g)].map((m) => [m[1], m[2]!.replace(/&amp;/g, "&").replace(/&nbsp;/g, "\u00a0")]),
  );
  const word: Word = (key, fill = {}) =>
    (words.get(key) ?? key).replace(/\{(\w+)\}/g, (all, name: string) => (name in fill ? String(fill[name]) : all));
  return { html, views: window.pd!, word, declared };
}

// A tree's text as it was written, and as a reader gets it: a space that breaks no line is a space.
export const writtenIn = (n: Node | Node[]): string =>
  Array.isArray(n) ? n.map(writtenIn).join("") : typeof n === "string" ? n : n.children.map(writtenIn).join("");
export const textOf = (n: Node | Node[]): string => writtenIn(n).replaceAll("\u00a0", " ");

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
// `hidden` are skipped, as the type skips them. `before` runs on the window ahead of the page;
// `draw` draws it again, with what the export then holds, as a source's new answer does.
export function mountPage(
  datasets: Sets,
  status: Record<string, string> = {},
  html: string = readFileSync(PAGE, "utf8"),
  { colors = COLORS, before = () => {} }: { colors?: string[]; before?: (window: Window) => void } = {},
): { window: Window; document: Document; text: (selector: string) => string[]; draw: () => void } {
  const window = new Window();
  before(window);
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
      data: calcs[id] ? calcs[id].fn(...calcs[id].inputs.map((i) => data(i).data)) : loaders[id]!.fn({ answer: datasets }).data,
    };
  };
  const dash = {
    colors,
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
  new Function("dash", "window", "document", /<script>([\s\S]*)<\/script>/.exec(html)![1]!)(dash, window, document);
  const draw = (): void => {
    ons.forEach((f) => f());
    for (const [name, f] of draws) {
      document.querySelectorAll(`[data-draw="${name}"]`).forEach((el) => {
        if (!el.closest("[hidden]")) {
          f(el);
        }
      });
    }
  };
  draw();

  const shown = (el: Element): boolean => !el.closest("[hidden]");
  return {
    window,
    document,
    draw,
    text: (selector) =>
      [...document.querySelectorAll(selector)].filter(shown).map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()),
  };
}
