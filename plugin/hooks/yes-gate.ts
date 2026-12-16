// What a harness's gate asks the user about: a command that runs one of the scripts that write
// only on the user's yes (SKILL.md: "add it after the yes"), with a --yes token. It reads the
// command as the shell will, near enough to err toward asking: quotes and backslashes out, case
// ignored (a Mac's disk finds Boxette.ts as boxette.ts). A --yes built at run time, from a variable
// or eval, gets past it: it stops a stray --yes, not one meant to slip by.

export const YES_SCRIPTS = ["boxette.ts", "camex.ts", "usa2georgia.ts", "ledger.ts"];

// Neither may sit inside a longer word: my-boxette.ts and --yesterday are other words, while
// whatever else touches them (a path, a redirect, a backtick, $'…') still counts.
const SCRIPT = new RegExp(`(?<![\\w.-])(?:${YES_SCRIPTS.map((s) => s.replace(".", "\\.")).join("|")})(?![\\w.-])`);
const YES = /(?<![\w-])--yes(?![\w-])/;

export function writesOnYes(command: string): boolean {
  const read = command.replace(/["'\\]/g, "").toLowerCase();
  return SCRIPT.test(read) && YES.test(read);
}
