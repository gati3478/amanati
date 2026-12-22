// What a harness's gate asks the user about: a command that runs one of the scripts that write
// only on the user's yes (SKILL.md: "add it after the yes"), with a --yes token. It reads the
// command as the shell will, near enough to err toward asking: a backslash before a line's end joins
// the lines, quotes and backslashes go, case is ignored (a Mac's disk finds Boxette.ts as boxette.ts),
// and a script counts without its .ts, which bun finds. A --yes built at run time, from a variable
// or eval, gets past it: it stops a stray --yes, not one meant to slip by.

export const YES_SCRIPTS = ["boxette.ts", "camex.ts", "usa2georgia.ts", "ledger.ts"];

// Shown to the user beside the command, and to the model where no one can be asked: it names the
// gate, or a model reads it as the script's own error.
export const REASON =
  "Amanati's gate asks before this runs: --yes files, changes or deletes. Allow it only if you have seen its dry run and said yes to it.";

// Neither may sit inside a longer word: my-boxette.ts, boxette.json and --yesterday are other
// words, while whatever else touches them (a path, a redirect, a backtick, $'…') still counts.
const NAMES = YES_SCRIPTS.map((s) => s.replace(/\.ts$/, "")).join("|");
const SCRIPT = new RegExp(`(?<![\\w.-])(?:${NAMES})(?:\\.ts)?(?![\\w.-])`);
const YES = /(?<![\w-])--yes(?![\w-])/;

export function writesOnYes(command: string): boolean {
  const read = command
    .replace(/\\\r?\n/g, "")
    .replace(/["'\\]/g, "")
    .toLowerCase();
  return SCRIPT.test(read) && YES.test(read);
}
