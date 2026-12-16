// released.ts — the files a release carries: what `git archive` takes, less what .gitattributes marks
// export-ignore, and the add-on's words none of them may say. The leak tests read these, the plugin
// folder's test holds no test file among them, and tools/release.ts scans the public clone with them.

export const EXPORT_IGNORE = "export-ignore";

// A path and each folder above it: "a/b/c.md" gives "a", "a/b", "a/b/c.md".
const withAncestors = (path: string): string[] => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

// The paths a release leaves out: `git archive` skips a path .gitattributes marks export-ignore,
// and never enters a folder marked so, though git reports the mark on the folder alone.
async function leftOutOfReleases(root: string, paths: string[]): Promise<Set<string>> {
  const asked = [...new Set(paths.flatMap(withAncestors))];
  const answer = await new Response(
    Bun.spawn(["git", "check-attr", "-z", "--stdin", EXPORT_IGNORE], { cwd: root, stdin: new Blob([asked.join("\0")]) }).stdout,
  ).text();
  // Each answer is three fields: the path, the attribute, its value.
  const fields = answer.split("\0");
  const marked = new Set(asked.filter((_, i) => fields[i * 3 + 2] === "set"));

  return new Set(paths.filter((p) => withAncestors(p).some((a) => marked.has(a))));
}

// Every file a release would carry: what git tracks or would add (a file not yet staged is read
// too, one deleted on disk is not), less what .gitattributes keeps out of `git archive`. The
// public copy has no .gitattributes, so there every file is read.
export async function releaseFiles(root: string): Promise<string[]> {
  const listed = (await Bun.$`git ls-files -z --cached --others --exclude-standard`.cwd(root).text()).split("\0");
  const present = await Promise.all(listed.map((f) => f !== "" && !f.endsWith(".lock") && Bun.file(`${root}/${f}`).exists()));
  const there = listed.filter((_, i) => present[i]);
  const leftOut = await leftOutOfReleases(root, there);

  return there.filter((f) => !leftOut.has(f));
}

// The first add-on keeps one person's spending sheet, and no release carries it (ruled 30-11-2026).
// What a visitor reads first, and a release's public message, say nothing of an add-on at all.
export const OF_THE_ADDON = /spending|planner|\bsheets?\b|\badd-?ons?\b/i;

// The core names no add-on's product. A release's files say "an add-on" where one has a part, and
// never what the first one is for (the plan's ADDON-5 and ADDON-6, 12-12-2026). The files that
// may, each with why: a new one is added here by name, never by a wider pattern.
export const OF_THE_SHEET = /spending|planner|\bsheets?\b/i;
export const MAY_NAME_THE_SHEET: Record<string, string> = {
  "docs/DECISIONS.md": "dated decisions, kept as they were written",
  "plugin/skills/amanati/forwarders/usa2georgia-rulings.md": "dated rulings, kept as they were written",
  "tests/released.ts": "this rule's own words",
  "tests/leaks.test.ts": "this rule's own tests",
  "tests/addon-words.ts": "the first add-on's id and file names, said once for the tests that hold the core silent without it",
  "tests/layers.test.ts": "holds that no core script is the sheet's or imports one, so it names them",
  "tests/harness-neutral.test.ts": "lists a harness's own tool names, a Sheets connector among them, as words the skill may not say",
};
const TEXT = /\.(ts|md|json|toml|html|sh|yml|yaml|css|txt|snap)$/;

// Each line of a file a release under `root` carries that names the sheet, as "file:line", but in
// the files allowed above.
export async function sheetLines(root: string): Promise<string[]> {
  const said: string[] = [];
  for (const f of (await releaseFiles(root)).filter((f) => TEXT.test(f) && !(f in MAY_NAME_THE_SHEET))) {
    (await Bun.file(`${root}/${f}`).text()).split("\n").forEach((line, i) => {
      if (OF_THE_SHEET.test(line)) {
        said.push(`${f}:${i + 1}`);
      }
    });
  }

  return said;
}
