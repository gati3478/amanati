// released.ts — the files a release carries: what `git archive` takes, less what .gitattributes marks
// export-ignore. The leak tests read these, and the plugin folder's test holds no test file among them.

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
