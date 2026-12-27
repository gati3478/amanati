// machine.ts — what differs by operating system, in one table: where Chromium is, and how each
// program the scripts run is installed. macOS is the system this was built on; every other one is
// read as Linux. Debian's lines ran on 13-12-2026 (tests/live/Dockerfile installs by them):
// /usr/bin/chromium, the apt names, himalaya's release binary. The dnf and pacman names and
// Chromium's other two paths are from memory of the distributions.

import { basename, isAbsolute, join } from "node:path";

export type Os = "darwin" | "linux";
const osOf = (platform: string): Os => (platform === "darwin" ? "darwin" : "linux");

const CHROMIUM_APP = "Chromium.app/Contents/MacOS/Chromium";

// Chromium's binary, most likely first. Ubuntu's is a snap behind a shim.
const CHROMIUM: Record<Os, string[]> = {
  darwin: [join("/Applications", CHROMIUM_APP)],
  linux: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
};

// The profile's default for [browser] chromium: the first place that holds one, else the first.
export function chromiumAt(platform: string, exists: (path: string) => boolean): string {
  const places = CHROMIUM[osOf(platform)];
  return places.find(exists) ?? places[0]!;
}

// A new profile's browser (D14), first found first, by the name a user knows it by: on macOS its
// bundle's binary in the Applications folder (Homebrew's cask app names), elsewhere its package's
// commands on PATH, as a password manager's app is found (seen in Debian, 15-12-2026: Chrome's and
// Debian Chromium's are launcher scripts).
const BROWSERS: { name: string; darwin: string; linux: string[] }[] = [
  {
    name: "Google Chrome",
    darwin: "Google Chrome.app/Contents/MacOS/Google Chrome",
    linux: ["google-chrome-stable", "google-chrome"],
  },
  { name: "Brave", darwin: "Brave Browser.app/Contents/MacOS/Brave Browser", linux: ["brave-browser"] },
  {
    name: "Microsoft Edge",
    darwin: "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    linux: ["microsoft-edge-stable", "microsoft-edge"],
  },
  { name: "Chromium", darwin: CHROMIUM_APP, linux: [...new Set(CHROMIUM.linux.map((p) => basename(p)))] },
];

export const BROWSER_NAMES: readonly string[] = BROWSERS.map((b) => b.name);
export type FoundBrowser = { name: string; binary: string };

// The first browser `exists` finds, in the folder `applications` on macOS, in `path`'s absolute
// folders elsewhere; null when there is none.
export function browserAt(platform: string, exists: (path: string) => boolean, applications: string, path: string): FoundBrowser | null {
  const folders = path.split(":").filter((f) => isAbsolute(f));
  for (const { name, darwin, linux } of BROWSERS) {
    const places =
      osOf(platform) === "darwin" ? [join(applications, darwin)] : linux.flatMap((command) => folders.map((f) => join(f, command)));
    const binary = places.find(exists);
    if (binary) {
      return { name, binary };
    }
  }

  return null;
}

// Replaces the Applications folder a manager's app or a browser is looked for in, as AUTOCONFIG_ENV does its address.
export const APPLICATIONS_ENV = "AMANATI_APPLICATIONS";
export const APPLICATIONS = "/Applications";

// A headless job's browser (printing mail, the carrier tracker), on a throwaway profile either way:
// the profile's where its binary is there, else the first found as a new profile's is; null for none.
export function headlessAt(
  chromium: string,
  platform: string,
  exists: (path: string) => boolean,
  applications: string,
  path: string,
): string | null {
  return exists(chromium) ? chromium : (browserAt(platform, exists, applications, path)?.binary ?? null);
}

// How a browser of a profile of its own is replaced by another the user has.
export const ANOTHER_BROWSER = "`setup.ts add amazon --browser <path>` names the binary of one you have";

// A browser's name as a user knows it, from its binary; one of no known place by its file's name.
export const browserName = (binary: string): string =>
  BROWSERS.find((b) => binary.endsWith(`/${b.darwin}`) || b.linux.includes(basename(binary)))?.name ?? basename(binary);

// How the user is told to quit the browser. Linux names no key: its browsers differ.
const QUIT_IT: Record<Os, string> = { darwin: "quit it (⌘Q)", linux: "quit it" };
export const quitIt = (platform: string = process.platform): string => QUIT_IT[osOf(platform)];

const OWN_BINARY = "or set [browser] chromium in the profile to the binary of one you have";

// The browser installed where none is found, on macOS: Homebrew's cask, which asks for no password.
export const BREWED_BROWSER = "Google Chrome";
// What setup installs for a headless job where no browser is found: Homebrew carries no Chromium.
export const printBrowser = (platform: string): string => (osOf(platform) === "darwin" ? BREWED_BROWSER : "chromium");

// Homebrew's name for each program it carries (Homebrew 7, seen 15-12-2026): one `brew install`
// takes formulas and casks (1password-cli, google-chrome) alike, and none asks for a password. It
// carries no Chromium: its cask is disabled.
const BREW: Record<string, string> = {
  himalaya: "himalaya",
  pdftotext: "poppler",
  "pass-cli": "proton-pass-cli",
  op: "1password-cli",
  bw: "bitwarden-cli",
  [BREWED_BROWSER]: "google-chrome",
};
const brewInstall = (program: string): string => `brew install ${BREW[program]}`;
export const HOMEBREW_INSTALLER = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
// Where Homebrew's installer puts brew, on Apple silicon and on Intel, leaving PATH to the user.
export const HOMEBREW_BINS: readonly string[] = ["/opt/homebrew/bin", "/usr/local/bin"];

// How each program is installed. One line for both systems where the maker ships it itself.
const INSTALL: Record<string, string | Record<Os, string>> = {
  himalaya: {
    darwin: brewInstall("himalaya"),
    linux: "cargo install himalaya, or its release binary (github.com/pimalaya/himalaya): distributions carry an older one or none",
  },
  pdftotext: {
    darwin: brewInstall("pdftotext"),
    linux: "install poppler's tools (apt install poppler-utils, dnf install poppler-utils, pacman -S poppler)",
  },
  chromium: {
    darwin: `install Chromium (chromium.org; Homebrew carries none), ${OWN_BINARY}`,
    linux: `install Chromium (apt install chromium, on Ubuntu chromium-browser; dnf install chromium; pacman -S chromium), ${OWN_BINARY}`,
  },
  [BREWED_BROWSER]: {
    darwin: brewInstall(BREWED_BROWSER),
    linux: "Google's package for your distribution (google.com/chrome)",
  },
  // Linux's keyring tool; macOS has its Keychain.
  "secret-tool": "install libsecret's tools (apt install libsecret-tools, dnf install libsecret, pacman -S libsecret)",
  // Each as its maker's install page gives it (read 11-12-2026), but pass-cli on macOS: Homebrew 7 refuses an
  // untapped third-party tap, and the formula is Homebrew's own (proton-pass-cli, seen 15-12-2026).
  bun: "curl -fsSL https://bun.com/install | bash",
  "pass-cli": {
    darwin: brewInstall("pass-cli"),
    linux: "curl -fsSL https://proton.me/download/pass-cli/install.sh | bash",
  },
  op: {
    darwin: brewInstall("op"),
    linux: "1Password's package for your distribution (developer.1password.com/docs/cli/get-started)",
  },
  // What Linux's user-level installers run first, by its distribution's package of that name.
  curl: "its distribution's curl package",
  jq: "its distribution's jq package",
  // Seen 13-12-2026: Homebrew's formula, and the release's Linux binaries, snap and npm package.
  bw: {
    darwin: brewInstall("bw"),
    linux: "its release binary (bitwarden.com/help/cli), snap install bw, or npm install -g @bitwarden/cli",
  },
};

export function install(program: string, platform: string = process.platform): string {
  // Every program a registry names has its line: tests/machine.test.ts holds them to it.
  const how = INSTALL[program]!;
  return typeof how === "string" ? how : how[osOf(platform)];
}

// Homebrew upgrades by name; elsewhere a newer one is installed as setup installs a first one.
export const upgrade = (program: string, platform: string = process.platform): string =>
  osOf(platform) === "darwin" ? `brew upgrade ${program}` : (USER_LEVEL[program] ?? install(program, platform));

// --- installing what is missing ------------------------------------------------------------------

// On Linux, what installs a program for this user alone, with no sudo: himalaya's release binary
// (assets himalaya.<uname -m>-linux.tgz, the binary at the archive's top: seen 15-12-2026), and
// Proton's installer, which writes ~/.local/bin itself (it needs curl and jq).
const USER_LEVEL: Record<string, string> = {
  himalaya:
    'mkdir -p "$HOME/.local/bin" && curl -fsSL "https://github.com/pimalaya/himalaya/releases/latest/download/himalaya.$(uname -m)-linux.tgz" | tar -xz -C "$HOME/.local/bin" himalaya',
  "pass-cli": install("pass-cli", "linux"),
};

// What each of those runs before it can start: Proton's installer stops at once without jq (seen
// 15-12-2026 in a Debian container). Missing, they join the sudo line, and the program waits a round.
const NEEDS: Record<string, string[]> = { himalaya: ["curl"], "pass-cli": ["curl", "jq"] };

// On Linux, what needs sudo: each package manager's names, the first one found used. op and bw
// are in none of them, and stay by hand.
const PACKAGE_MANAGERS: { command: string; line: string; names: Record<string, string> }[] = [
  {
    command: "apt-get",
    line: "sudo apt install",
    names: { curl: "curl", jq: "jq", pdftotext: "poppler-utils", chromium: "chromium", "secret-tool": "libsecret-tools" },
  },
  {
    command: "dnf",
    line: "sudo dnf install",
    names: { curl: "curl", jq: "jq", pdftotext: "poppler-utils", chromium: "chromium", "secret-tool": "libsecret" },
  },
  {
    command: "pacman",
    line: "sudo pacman -S",
    names: { curl: "curl", jq: "jq", pdftotext: "poppler", chromium: "chromium", "secret-tool": "libsecret" },
  },
];
const SUDO_PROGRAMS = new Set(PACKAGE_MANAGERS.flatMap((pm) => Object.keys(pm.names)));

// A program's line where setup cannot run it yet, as a stop names it: its maker's, after the line
// that installs what it needs and this machine lacks (seen 17-12-2026: Proton's installer, named
// alone, stopped on jq in a bare Debian 13).
export function installFirst(program: string, platform: string, has: (command: string) => boolean): string {
  const line = install(program, platform);
  const lacking = (NEEDS[program] ?? []).filter((c) => !has(c));
  if (osOf(platform) === "darwin" || !lacking.length) {
    return line;
  }

  const pm = PACKAGE_MANAGERS.find((m) => has(m.command));
  const first = pm ? `${pm.line} ${lacking.map((p) => pm.names[p]).join(" ")}` : lacking.map((p) => install(p, platform)).join(", ");
  return `${first}, then ${line}`;
}

// What installs `programs`: `run`, one command that needs no sudo, run on the user's yes; `paste`,
// one line for the user to paste in a terminal, where sudo (or Homebrew's own installer) asks for
// their password; `byHand`, each "<program>: how", where neither can. `has` says whether a command
// (brew, apt-get, dnf, pacman) is installed. bun runs the scripts, so it is never in a plan.
const BUN = "bun";
export type InstallPlan = { run: string | null; paste: string | null; byHand: string[] };

export function installPlan(programs: string[], platform: string, has: (command: string) => boolean): InstallPlan {
  const os = osOf(platform);
  const wanted = [...new Set(programs)].filter((p) => p !== BUN);
  const byHand = (ps: string[]): string[] => ps.map((p) => `${p}: ${install(p, os)}`);

  if (os === "darwin") {
    const brewed = wanted.filter((p) => p in BREW);
    const rest = byHand(wanted.filter((p) => !(p in BREW)));
    if (!brewed.length) {
      return { run: null, paste: null, byHand: rest };
    }

    return has("brew")
      ? { run: `brew install ${brewed.map((p) => BREW[p]).join(" ")}`, paste: null, byHand: rest }
      : { run: null, paste: HOMEBREW_INSTALLER, byHand: rest };
  }

  const lacking = (p: string): string[] => (NEEDS[p] ?? []).filter((c) => !has(c));
  const own = wanted.filter((p) => p in USER_LEVEL && !lacking(p).length);
  const sudo = [...[...new Set(wanted.flatMap(lacking))].sort(), ...wanted.filter((p) => SUDO_PROGRAMS.has(p))];
  const pm = PACKAGE_MANAGERS.find((m) => has(m.command));
  return {
    run: own.length ? own.map((p) => USER_LEVEL[p]).join(" && ") : null,
    paste: pm && sudo.length ? `${pm.line} ${sudo.map((p) => pm.names[p]).join(" ")}` : null,
    byHand: byHand([...(pm ? [] : sudo), ...wanted.filter((p) => !(p in USER_LEVEL) && !SUDO_PROGRAMS.has(p))]),
  };
}

// What says a password manager's app is installed: its bundle in the Applications folder on
// macOS, its binary on PATH elsewhere.
export const appAt = (app: Record<Os, string>, platform: string, applications: string): { path: string } | { binary: string } =>
  osOf(platform) === "darwin" ? { path: join(applications, app.darwin) } : { binary: app.linux };
