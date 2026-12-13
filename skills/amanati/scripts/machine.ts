// machine.ts — what differs by operating system, in one table: where Chromium is, and how each
// program the scripts run is installed. macOS is the system this was built on; every other one is
// read as Linux. Debian's lines ran on 13-12-2026 (tests/live/Dockerfile installs by them):
// /usr/bin/chromium, the apt names, himalaya's release binary. The dnf and pacman names and
// Chromium's other two paths are from memory of the distributions.

export type Os = "darwin" | "linux";
const osOf = (platform: string): Os => (platform === "darwin" ? "darwin" : "linux");

// Chromium's binary, most likely first. Ubuntu's is a snap behind a shim.
const CHROMIUM: Record<Os, string[]> = {
  darwin: ["/Applications/Chromium.app/Contents/MacOS/Chromium"],
  linux: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
};

// The profile's default for [browser] chromium: the first place that holds one, else the first.
export function chromiumAt(platform: string, exists: (path: string) => boolean): string {
  const places = CHROMIUM[osOf(platform)];
  return places.find(exists) ?? places[0];
}

// How the user is told to quit the browser. Linux names no key: its browsers differ.
const QUIT_IT: Record<Os, string> = { darwin: "quit it (⌘Q)", linux: "quit it" };
export const quitIt = (platform: string = process.platform): string => QUIT_IT[osOf(platform)];

const OWN_BINARY = "or set [browser] chromium in the profile to the binary of one you have";

// How each program is installed. One line for both systems where the maker ships it itself.
const INSTALL: Record<string, string | Record<Os, string>> = {
  himalaya: {
    darwin: "brew install himalaya",
    linux: "cargo install himalaya, or its release binary (github.com/pimalaya/himalaya): distributions carry an older one or none",
  },
  pdftotext: {
    darwin: "brew install poppler",
    linux: "install poppler's tools (apt install poppler-utils, dnf install poppler-utils, pacman -S poppler)",
  },
  chromium: {
    darwin: `install Chromium (chromium.org; Homebrew carries none), ${OWN_BINARY}`,
    linux: `install Chromium (apt install chromium, on Ubuntu chromium-browser; dnf install chromium; pacman -S chromium), ${OWN_BINARY}`,
  },
  // Linux's keyring tool; macOS has its Keychain.
  "secret-tool": "install libsecret's tools (apt install libsecret-tools, dnf install libsecret, pacman -S libsecret)",
  // Each as its maker's install page gives it (read 11-12-2026).
  bun: "curl -fsSL https://bun.com/install | bash",
  "pass-cli": {
    darwin: "brew install protonpass/tap/pass-cli",
    linux: "curl -fsSL https://proton.me/download/pass-cli/install.sh | bash",
  },
  op: {
    darwin: "brew install 1password-cli",
    linux: "1Password's package for your distribution (developer.1password.com/docs/cli/get-started)",
  },
  // Seen 13-12-2026: Homebrew's formula, and the release's Linux binaries, snap and npm package.
  bw: {
    darwin: "brew install bitwarden-cli",
    linux: "its release binary (bitwarden.com/help/cli), snap install bw, or npm install -g @bitwarden/cli",
  },
};

export function install(program: string, platform: string = process.platform): string {
  const how = INSTALL[program];
  return typeof how === "string" ? how : how[osOf(platform)];
}

// Homebrew upgrades by name; elsewhere a newer one is installed as a first one is.
export const upgrade = (program: string, platform: string = process.platform): string =>
  osOf(platform) === "darwin" ? `brew upgrade ${program}` : install(program, platform);
