// moved.ts — proves that code moved between files and folders and nothing else changed. Every
// top-level statement of the folders at <ref> is found in the working tree as often as there, its
// own comment (the lines right above it) and a comment on its last line with it, a leading
// `export` aside; an import is the same names from the file of the same name, whatever its path or
// wrapping; the import graph holds no cycle. It lists what may change in a move without changing
// what runs: exports added or dropped, imports, and the comments that stand apart (a file's header,
// a section's title). Exit 1 on a changed statement or a cycle.
//   bun tests/differential/moved.ts <ref> [--under <folder>]… [--differentials <baseline>]
// --under is a folder from the repository's top, read on each side that holds it; by default every
// skill's scripts, under skills/ or plugin/skills/. A side that reads no statement fails: a folder
// misnamed would prove nothing. --differentials runs run.ts and io.ts against the baseline after,
// for the whole proof in one command.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type ExportDeclaration, type ImportDeclaration, type Statement, type StringLiteral, SyntaxKind } from "typescript/unstable/ast";
import { API } from "typescript/unstable/async";

const SHOWN = 40;

type Unit = { file: string; key: string; shown: string; exported: boolean };
type Parsed = { code: Unit[]; imports: Unit[]; comments: Unit[]; edges: Map<string, string[]> };

function usage(): never {
  console.error("usage: moved.ts <git ref> [--under <folder>]… [--differentials <baseline>]");
  process.exit(2);
}

const args = process.argv.slice(2);
const ref = args[0];
if (!ref || ref.startsWith("--")) {
  usage();
}

const under: string[] = [];
let baseline: string | null = null;
for (let i = 1; i < args.length; i += 2) {
  const value = args[i + 1];
  if (value === undefined) {
    usage();
  }

  if (args[i] === "--under") {
    under.push(value);
  } else if (args[i] === "--differentials") {
    baseline = value;
  } else {
    usage();
  }
}

const repo = (await Bun.$`git rev-parse --show-toplevel`.quiet().text()).trim();
// Where a skill may sit: the plugin at the repository's top, or in its own folder (16-12-2026).
const SKILL_FOLDERS = ["skills", join("plugin", "skills")];
const skillsHere = SKILL_FOLDERS.flatMap((top) =>
  existsSync(join(repo, top)) ? readdirSync(join(repo, top)).map((s) => join(top, s)) : [],
);
const skillsThen = (await Bun.$`git -C ${repo} ls-tree --name-only ${ref} -- ${SKILL_FOLDERS.map((top) => `${top}/`)}`.quiet().text())
  .split("\n")
  .filter(Boolean);
const named = [...new Set([...skillsHere, ...skillsThen].map((at) => at.split("/").at(-1) ?? at))];
const roots = under.length > 0 ? under : SKILL_FOLDERS.flatMap((top) => named.map((s) => join(top, s, "scripts")));

const tsFiles = (top: string): string[] =>
  roots
    .filter((root) => existsSync(join(top, root)))
    .flatMap((root) =>
      readdirSync(join(top, root), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".ts") && !f.includes("node_modules"))
        .map((f) => join(top, root, f)),
    );

// A file as the lists show it: from its folder when one folder is read, else from the top.
const shownPath = (top: string, file: string): string => {
  const root = roots.find((r) => !relative(join(top, r), file).startsWith(".."));
  return roots.length === 1 && root ? relative(join(top, root), file) : relative(top, file);
};

// Comments and blank lines from `i` on: their end.
function skipTrivia(text: string, i: number): number {
  for (;;) {
    while (i < text.length && /\s/.test(text[i]!)) {
      i++;
    }

    if (text.startsWith("//", i) || (i === 0 && text.startsWith("#!"))) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 ? text.length : close + 2;
    } else {
      return i;
    }
  }
}

// Trivia between two statements: a comment still on the last one's line belongs to it; of the
// rest, the paragraph touching the next statement is its own, and the paragraphs before it stand apart.
function splitTrivia(trivia: string): { trail: string; apart: string[]; own: string } {
  const nl = trivia.indexOf("\n");
  const trail = (nl < 0 ? trivia : trivia.slice(0, nl)).trim();
  const paragraphs = (nl < 0 ? "" : trivia.slice(nl + 1)).split(/\n[ \t]*\n/);
  const own = (paragraphs.pop() ?? "").trim();
  return { trail, apart: paragraphs.map((p) => p.trim()).filter((p) => p !== ""), own };
}

const EXPORTED = /^export (?!\{|\*|default\b)/;

// The module an import or a re-export names, if it is one. The AST's Statement is a bare base type,
// so the declaration is read as its kind says.
function specifierOf(st: Statement): string | null {
  if (st.kind !== SyntaxKind.ImportDeclaration && st.kind !== SyntaxKind.ExportDeclaration) {
    return null;
  }

  const spec = (st as ImportDeclaration | ExportDeclaration).moduleSpecifier;
  return spec?.kind === SyntaxKind.StringLiteral ? (spec as StringLiteral).text : null;
}

async function parse(top: string, label: string): Promise<Parsed> {
  const files = tsFiles(top);
  const names = new Map<string, string[]>();
  for (const f of files) {
    names.set(basename(f), [...(names.get(basename(f)) ?? []), f]);
  }

  const twice = [...names].filter(([, fs]) => fs.length > 1);
  if (twice.length > 0) {
    console.error(`moved: ${label} holds two files of one name, so an import cannot say which: ${twice.map(([n]) => n).join(", ")}`);
    process.exit(2);
  }

  const dir = mkdtempSync(join(tmpdir(), "moved-"));
  const config = join(dir, "tsconfig.json");
  const options = {
    noEmit: true,
    noLib: true,
    noResolve: true,
    types: [],
    allowImportingTsExtensions: true,
    module: "ESNext",
    target: "ESNext",
  };
  writeFileSync(config, JSON.stringify({ compilerOptions: { ...options, moduleResolution: "bundler" }, files }));
  const api = new API({ cwd: dir });
  const parsed: Parsed = { code: [], imports: [], comments: [], edges: new Map() };
  try {
    const project = (await api.updateSnapshot({ openProjects: [config] })).getProjects()[0]!;
    for (const file of files) {
      const sf = await project.program.getSourceFile(file);
      if (!sf) {
        throw new Error(`moved: the compiler did not read ${file}`);
      }

      const at = shownPath(top, file);
      const module = at.replace(/\.ts$/, "");
      parsed.edges.set(module, []);
      const text = sf.text;
      const statements = [...sf.statements];
      let last: Unit | null = null;
      const close = (trail: string): void => {
        if (last && trail !== "") {
          last.key += ` ${trail}`;
        }
      };

      for (let n = 0; n <= statements.length; n++) {
        const st = statements[n];
        const from = n === 0 ? 0 : statements[n - 1]!.end;
        const start = st ? skipTrivia(text, st.pos) : text.length;
        const { trail, apart, own } = splitTrivia(n === 0 ? `\n${text.slice(0, start)}` : text.slice(from, start));
        close(trail);
        for (const p of [...apart, ...(st ? [] : [own])].filter((c) => c !== "")) {
          parsed.comments.push({ file: at, key: p, shown: p.split("\n")[0]!, exported: false });
        }

        if (!st) {
          break;
        }

        const code = text.slice(start, st.end);
        const target = specifierOf(st);
        if (target !== null) {
          const local = target.startsWith(".");
          const to = local ? resolve(dirname(file), target) : target;
          const named = local ? `«${basename(to)}»` : `"${target}"`;
          const canon = code
            .replace(/(["'])[^"']*\1(\s*(with\s*\{[^}]*\})?\s*;?)$/, `${named}$2`)
            .replace(/\s+/g, " ")
            .replace(/,\s*\}/g, " }");
          const unit = { file: at, key: `${basename(at)}\n${own}\n${canon}`, shown: canon.replace(/«([^»]+)»/, '"$1"'), exported: false };
          parsed.imports.push(unit);
          last = unit;
          if (local && files.includes(to)) {
            parsed.edges.get(module)?.push(shownPath(top, to).replace(/\.ts$/, ""));
          }
        } else {
          const exported = EXPORTED.test(code);
          const unit = { file: at, key: `${own}\n${code.replace(EXPORTED, "")}`, shown: code.split("\n")[0]!, exported };
          parsed.code.push(unit);
          last = unit;
        }
      }
    }
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }

  return parsed;
}

// Units of `a` not matched in `b`, counted by key: what is gone, and the other way what is new.
function unmatched(a: Unit[], b: Unit[]): Unit[] {
  const left = new Map<string, number>();
  for (const u of b) {
    left.set(u.key, (left.get(u.key) ?? 0) + 1);
  }

  return a.filter((u) => {
    const n = left.get(u.key) ?? 0;
    left.set(u.key, n - 1);
    return n <= 0;
  });
}

// Of the statements found on both sides, those exported on one side more often than on the other.
function exportShift(was: Unit[], now: Unit[]): { added: Unit[]; dropped: Unit[] } {
  const count = (us: Unit[]): Map<string, Unit[]> => {
    const m = new Map<string, Unit[]>();
    for (const u of us.filter((x) => x.exported)) {
      m.set(u.key, [...(m.get(u.key) ?? []), u]);
    }

    return m;
  };
  const [before, after] = [count(was), count(now)];
  const keys = new Set([...before.keys(), ...after.keys()]);
  const added: Unit[] = [];
  const dropped: Unit[] = [];
  for (const k of keys) {
    const [b, a] = [before.get(k) ?? [], after.get(k) ?? []];
    added.push(...a.slice(b.length));
    dropped.push(...b.slice(a.length));
  }

  return { added, dropped };
}

// Walked in name order, so a cycle reads the same whatever order a file system lists the files in
// (CI's Linux runner printed money → errors → money where a Mac prints errors → money → errors).
function cycles(edges: Map<string, string[]>): string[] {
  const found: string[] = [];
  const done = new Set<string>();
  const visit = (m: string, path: string[]): void => {
    const at = path.indexOf(m);
    if (at >= 0) {
      found.push([...path.slice(at), m].join(" → "));
      return;
    }

    if (done.has(m)) {
      return;
    }

    for (const next of [...(edges.get(m) ?? [])].sort()) {
      visit(next, [...path, m]);
    }

    done.add(m);
  };
  [...edges.keys()].sort().forEach((m) => visit(m, []));
  return found;
}

const list = (sign: string, units: Unit[]): string[] => [
  ...units.slice(0, SHOWN).map((u) => `  ${sign} ${u.file}: ${u.shown}`),
  ...(units.length > SHOWN ? [`  ${sign} … and ${units.length - SHOWN} more`] : []),
];

const old = mkdtempSync(join(tmpdir(), "moved-ref-"));
try {
  // Read blob by blob: `git archive` leaves out what .gitattributes marks export-ignore, an add-on included.
  const listed = (await Bun.$`git -C ${repo} ls-tree -r --name-only ${ref} -- ${roots}`.quiet().text())
    .split("\n")
    .filter((f) => f.endsWith(".ts"));
  for (const path of listed) {
    mkdirSync(dirname(join(old, path)), { recursive: true });
    writeFileSync(join(old, path), new Uint8Array(await Bun.$`git -C ${repo} show ${`${ref}:${path}`}`.quiet().arrayBuffer()));
  }

  for (const root of roots) {
    mkdirSync(join(old, root), { recursive: true });
  }

  const [was, now] = [await parse(old, ref), await parse(repo, "the working tree")];
  const [gone, fresh] = [unmatched(was.code, now.code), unmatched(now.code, was.code)];
  const shift = exportShift(was.code, now.code);
  const [importsGone, importsNew] = [unmatched(was.imports, now.imports), unmatched(now.imports, was.imports)];
  const [commentsGone, commentsNew] = [unmatched(was.comments, now.comments), unmatched(now.comments, was.comments)];
  const loops = cycles(now.edges);
  const edgeCount = [...now.edges.values()].reduce((n, tos) => n + tos.length, 0);

  const out = [
    `moved: ${ref} → the working tree, under ${roots.join(", ")}`,
    `statements: ${was.code.length} at ${ref}, ${now.code.length} here: ${Math.max(gone.length, fresh.length)} changed (${gone.length} gone, ${fresh.length} new)`,
    ...list("-", gone),
    ...list("+", fresh),
    `exports: ${shift.added.length} added, ${shift.dropped.length} dropped`,
    ...list("+", shift.added),
    ...list("-", shift.dropped),
    `imports: ${importsNew.length} new, ${importsGone.length} gone`,
    ...list("+", importsNew),
    ...list("-", importsGone),
    `comments: ${commentsNew.length} new, ${commentsGone.length} gone`,
    ...list("+", commentsNew),
    ...list("-", commentsGone),
    loops.length > 0 ? loops.map((c) => `cycle: ${c}`).join("\n") : `graph: ${now.edges.size} modules, ${edgeCount} imports, no cycle`,
  ];
  const empty = [
    ...(was.code.length === 0 ? [`read no statement at ${ref}`] : []),
    ...(now.code.length === 0 ? ["read no statement in the working tree"] : []),
  ];
  console.log([...out, ...empty.map((e) => `${e}: no folder read holds a script`)].join("\n"));
  const failed = gone.length + fresh.length > 0 || loops.length > 0 || empty.length > 0;

  if (baseline !== null) {
    for (const script of ["run.ts", "io.ts"]) {
      const run = Bun.spawnSync([process.execPath, join(import.meta.dir, script), baseline], {
        cwd: repo,
      });
      const said = (run.stdout.toString() + run.stderr.toString()).trim().split("\n").slice(-3).join("\n  ");
      console.log(`${script} against ${baseline}: exit ${run.exitCode}\n  ${said}`);
      if (run.exitCode !== 0) {
        process.exitCode = 1;
      }
    }
  }

  if (failed) {
    process.exitCode = 1;
  }
} finally {
  rmSync(old, { recursive: true, force: true });
}
