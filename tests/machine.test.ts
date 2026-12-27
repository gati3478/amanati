// What differs by operating system sits in one table: where Chromium is, and how a program the
// scripts run is installed. Doctor and setup say a hint from it beside what is missing.

import { describe, expect, test } from "bun:test";
import {
  appAt,
  BREWED_BROWSER,
  browserAt,
  browserName,
  chromiumAt,
  headlessAt,
  install,
  installFirst,
  installPlan,
  printBrowser,
  quitIt,
  upgrade,
} from "../plugin/skills/amanati/scripts/setup/machine.ts";
import { MANAGERS } from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { PROVIDERS } from "../plugin/skills/amanati/scripts/managers/managers.ts";
import { MAIL_PROGRAMS } from "../plugin/skills/amanati/scripts/setup/checks.ts";

describe("where Chromium is", () => {
  const MAC = "/Applications/Chromium.app/Contents/MacOS/Chromium";

  test("the first place of the system's that holds one", () => {
    expect(chromiumAt("darwin", (p) => p === MAC)).toBe(MAC);
    expect(chromiumAt("linux", (p) => p === "/usr/bin/chromium-browser" || p === "/snap/bin/chromium")).toBe("/usr/bin/chromium-browser");
    expect(chromiumAt("linux", (p) => p === "/snap/bin/chromium")).toBe("/snap/bin/chromium");
  });

  test("with none anywhere, the system's first place: what doctor then says is missing", () => {
    expect(chromiumAt("darwin", () => false)).toBe(MAC);
    expect(chromiumAt("linux", () => false)).toBe("/usr/bin/chromium");
  });

  test("a system that is not macOS is read as Linux", () => {
    expect(chromiumAt("freebsd", () => false)).toBe("/usr/bin/chromium");
  });
});

// A new profile's browser (D14): Chrome, Brave, Edge, then Chromium. macOS's from Homebrew's cask
// app names; Linux's the packages' commands, seen in Debian on 15-12-2026.
describe("which browser a new profile's is", () => {
  const APPS = "/Apps";
  const mac = (bundle: string, binary = bundle): string => `${APPS}/${bundle}.app/Contents/MacOS/${binary}`;
  const CHROME = mac("Google Chrome");
  const BRAVE = mac("Brave Browser");
  const EDGE = mac("Microsoft Edge");
  const CHROMIUM = mac("Chromium");
  const PATH = "/usr/local/bin:/usr/bin:/snap/bin";
  const holding =
    (...paths: string[]) =>
    (path: string): boolean =>
      paths.includes(path);

  test("macOS: Chrome, Brave, Edge, then Chromium, each its bundle's binary in the Applications folder given", () => {
    expect(browserAt("darwin", holding(CHROME, BRAVE, EDGE, CHROMIUM), APPS, PATH)).toEqual({ name: "Google Chrome", binary: CHROME });
    expect(browserAt("darwin", holding(BRAVE, EDGE, CHROMIUM), APPS, PATH)).toEqual({ name: "Brave", binary: BRAVE });
    expect(browserAt("darwin", holding(EDGE, CHROMIUM), APPS, PATH)).toEqual({ name: "Microsoft Edge", binary: EDGE });
    expect(browserAt("darwin", holding(CHROMIUM), APPS, PATH)).toEqual({ name: "Chromium", binary: CHROMIUM });
    // Only the folder given is looked in, and PATH not at all.
    expect(
      browserAt("darwin", holding("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/chromium"), APPS, PATH),
    ).toBeNull();
  });

  test("Linux: each package's commands on PATH, in the same order, the folder first on PATH winning", () => {
    const at = (...paths: string[]) => browserAt("linux", holding(...paths), APPS, PATH);
    expect(at("/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/bin/brave-browser")).toEqual({
      name: "Google Chrome",
      binary: "/usr/bin/google-chrome-stable",
    });
    expect(at("/usr/bin/google-chrome", "/usr/bin/brave-browser")).toEqual({ name: "Google Chrome", binary: "/usr/bin/google-chrome" });
    expect(at("/usr/bin/brave-browser", "/usr/bin/microsoft-edge-stable")).toEqual({ name: "Brave", binary: "/usr/bin/brave-browser" });
    expect(at("/usr/bin/microsoft-edge", "/usr/bin/chromium")).toEqual({ name: "Microsoft Edge", binary: "/usr/bin/microsoft-edge" });
    expect(at("/usr/bin/microsoft-edge-stable")).toEqual({ name: "Microsoft Edge", binary: "/usr/bin/microsoft-edge-stable" });
    expect(at("/usr/bin/chromium-browser")).toEqual({ name: "Chromium", binary: "/usr/bin/chromium-browser" });
    expect(at("/snap/bin/chromium", "/usr/local/bin/chromium")).toEqual({ name: "Chromium", binary: "/usr/local/bin/chromium" });
    // Off PATH, or a bundle in the Applications folder: not looked for.
    expect(at("/opt/google/chrome/chrome", CHROME)).toBeNull();
    expect(browserAt("linux", holding("/usr/bin/chromium"), APPS, "")).toBeNull();
    // A relative folder on PATH is skipped: the profile would name a binary relative to wherever setup ran.
    expect(browserAt("linux", holding("bin/brave-browser", "/usr/bin/chromium"), APPS, `bin:${PATH}`)).toEqual({
      name: "Chromium",
      binary: "/usr/bin/chromium",
    });
  });

  test("a system that is not macOS is read as Linux", () => {
    expect(browserAt("freebsd", holding("/usr/bin/brave-browser"), APPS, PATH)).toEqual({
      name: "Brave",
      binary: "/usr/bin/brave-browser",
    });
  });

  test("a browser is named as a user knows it, from its binary; one of no known place by its file's name", () => {
    expect(browserName(CHROME)).toBe("Google Chrome");
    expect(browserName("/Users/someone/Applications/Brave Browser.app/Contents/MacOS/Brave Browser")).toBe("Brave");
    expect(browserName("/usr/bin/microsoft-edge-stable")).toBe("Microsoft Edge");
    expect(browserName("/Applications/Chromium.app/Contents/MacOS/Chromium")).toBe("Chromium");
    expect(browserName("/snap/bin/chromium")).toBe("Chromium");
    expect(browserName("/opt/thorium/thorium")).toBe("thorium");
  });

  // A mailbox's mail is printed headless on a throwaway profile, which any of these can do (D14's
  // order): a Mac with Chrome and no Chromium printed nothing before 5.5.0.
  test("a headless job runs the profile's browser where its binary is there, else the first found, else none", () => {
    expect(headlessAt(CHROMIUM, "darwin", holding(CHROMIUM, CHROME), APPS, PATH)).toBe(CHROMIUM);
    expect(headlessAt(CHROMIUM, "darwin", holding(BRAVE, EDGE), APPS, PATH)).toBe(BRAVE);
    expect(headlessAt("/gone/chromium", "linux", holding("/usr/bin/chromium"), APPS, PATH)).toBe("/usr/bin/chromium");
    expect(headlessAt(CHROMIUM, "darwin", holding(), APPS, PATH)).toBeNull();
  });

  test("where none is found, the one setup installs: Google Chrome through Homebrew on macOS, Chromium elsewhere", () => {
    expect(printBrowser("darwin")).toBe(BREWED_BROWSER);
    expect(printBrowser("linux")).toBe("chromium");
    expect(installPlan([printBrowser("darwin")], "darwin", (c) => c === "brew").run).toBe("brew install google-chrome");
    expect(installPlan([printBrowser("linux")], "linux", (c) => c === "apt-get").paste).toBe("sudo apt install chromium");
  });
});

test("how the user is told to quit the browser: the key where the system has one for it", () => {
  expect(quitIt("darwin")).toBe("quit it (⌘Q)");
  expect(quitIt("linux")).toBe("quit it");
});

describe("how a program is installed", () => {
  test("by the system's own means, and a program with one way everywhere says that", () => {
    expect(install("himalaya", "darwin")).toBe("brew install himalaya");
    // Distributions carry himalaya 2 or none (repology, 07-12-2026); the mail search needs 3.
    expect(install("himalaya", "linux")).toBe(
      "cargo install himalaya, or its release binary (github.com/pimalaya/himalaya): distributions carry an older one or none",
    );
    expect(install("pdftotext", "darwin")).toBe("brew install poppler");
    expect(install("pdftotext", "linux")).toBe(
      "install poppler's tools (apt install poppler-utils, dnf install poppler-utils, pacman -S poppler)",
    );
    expect(install("secret-tool", "linux")).toBe(
      "install libsecret's tools (apt install libsecret-tools, dnf install libsecret, pacman -S libsecret)",
    );
  });

  // Each command as its maker's own install page gave it on 11-12-2026.
  // install() is only ever asked about these: a new manager's program without its line fails here,
  // not in a user's setup.
  test("every program a registry names has its line on both systems", () => {
    const programs = [
      ...MANAGERS.map((m) => PROVIDERS[m].cli),
      ...MAIL_PROGRAMS,
      "chromium",
      BREWED_BROWSER,
      "secret-tool",
      "bun",
      "curl",
      "jq",
    ];
    expect(programs.length).toBeGreaterThanOrEqual(10);
    for (const os of ["darwin", "linux"]) {
      for (const p of programs) {
        expect(install(p, os).length).toBeGreaterThan(0);
      }
    }
  });

  test("bun and the password managers' programs: the command itself, never a description of one", () => {
    expect(install("bun", "linux")).toBe("curl -fsSL https://bun.com/install | bash");
    expect(install("bun", "darwin")).toBe(install("bun", "linux"));
    // Homebrew 7 refuses a third-party tap not added by hand; the formula is in its own (seen 15-12-2026).
    expect(install("pass-cli", "darwin")).toBe("brew install proton-pass-cli");
    expect(install("pass-cli", "linux")).toBe("curl -fsSL https://proton.me/download/pass-cli/install.sh | bash");
    expect(install("op", "darwin")).toBe("brew install 1password-cli");
    expect(install("op", "linux")).toBe("1Password's package for your distribution (developer.1password.com/docs/cli/get-started)");
    expect(install("bw", "darwin")).toBe("brew install bitwarden-cli");
    expect(install("bw", "linux")).toBe("its release binary (bitwarden.com/help/cli), snap install bw, or npm install -g @bitwarden/cli");
  });

  test("Chromium: Homebrew's cask is disabled, so macOS names the download; Linux its package", () => {
    expect(install("chromium", "darwin")).toBe(
      "install Chromium (chromium.org; Homebrew carries none), or set [browser] chromium in the profile to the binary of one you have",
    );
    expect(install("chromium", "linux")).toBe(
      "install Chromium (apt install chromium, on Ubuntu chromium-browser; dnf install chromium; pacman -S chromium), or set [browser] chromium in the profile to the binary of one you have",
    );
  });

  test("an older one's upgrade is a command: Homebrew's own, or what installs a first one on Linux", () => {
    expect(upgrade("himalaya", "darwin")).toBe("brew upgrade himalaya");
    expect(upgrade("himalaya", "linux")).toBe(
      'mkdir -p "$HOME/.local/bin" && curl -fsSL "https://github.com/pimalaya/himalaya/releases/latest/download/himalaya.$(uname -m)-linux.tgz" | tar -xz -C "$HOME/.local/bin" himalaya',
    );
    expect(upgrade("bw", "linux")).toBe(install("bw", "linux"));
  });
});

// Missing programs as one command run on one yes where no sudo is needed, one line for the user to
// paste where it is, and the rest by hand. Homebrew's names and himalaya's release assets were
// seen on 15-12-2026.
describe("the plan that installs what is missing", () => {
  const having =
    (...commands: string[]) =>
    (command: string): boolean =>
      commands.includes(command);
  const HIMALAYA_RELEASE =
    'mkdir -p "$HOME/.local/bin" && curl -fsSL "https://github.com/pimalaya/himalaya/releases/latest/download/himalaya.$(uname -m)-linux.tgz" | tar -xz -C "$HOME/.local/bin" himalaya';
  const HOMEBREW = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

  test("macOS with Homebrew: one brew install of every formula, in the programs' order, op's cask among them", () => {
    expect(installPlan(["pass-cli", "himalaya", "pdftotext", "op", "bw"], "darwin", having("brew"))).toEqual({
      run: "brew install proton-pass-cli himalaya poppler 1password-cli bitwarden-cli",
      paste: null,
      byHand: [],
    });
  });

  test("macOS: Chromium, which Homebrew does not carry, is by hand; bun, which runs the scripts, is never in a plan", () => {
    expect(installPlan(["bun", "chromium", "himalaya"], "darwin", having("brew"))).toEqual({
      run: "brew install himalaya",
      paste: null,
      byHand: [`chromium: ${install("chromium", "darwin")}`],
    });
  });

  test("macOS without Homebrew: nothing runs, and Homebrew's own installer is the line to paste", () => {
    expect(installPlan(["himalaya", "chromium"], "darwin", having())).toEqual({
      run: null,
      paste: HOMEBREW,
      byHand: [`chromium: ${install("chromium", "darwin")}`],
    });
    // With nothing Homebrew would install, it is not asked for.
    expect(installPlan(["chromium"], "darwin", having())).toEqual({
      run: null,
      paste: null,
      byHand: [`chromium: ${install("chromium", "darwin")}`],
    });
  });

  test("Linux: himalaya's release binary and Proton's installer, into ~/.local/bin with no sudo, as one command", () => {
    expect(installPlan(["himalaya", "pass-cli"], "linux", having("apt-get", "curl", "jq"))).toEqual({
      run: `${HIMALAYA_RELEASE} && curl -fsSL https://proton.me/download/pass-cli/install.sh | bash`,
      paste: null,
      byHand: [],
    });
  });

  test("Linux: what needs sudo is one line by the first package manager found, apt before dnf before pacman", () => {
    const sudo = ["pdftotext", "chromium", "secret-tool"];
    expect(installPlan(sudo, "linux", having("apt-get", "dnf", "pacman")).paste).toBe(
      "sudo apt install poppler-utils chromium libsecret-tools",
    );
    expect(installPlan(sudo, "linux", having("dnf", "pacman")).paste).toBe("sudo dnf install poppler-utils chromium libsecret");
    expect(installPlan(sudo, "linux", having("pacman")).paste).toBe("sudo pacman -S poppler chromium libsecret");
    expect(installPlan(["himalaya", "pdftotext"], "linux", having("dnf", "curl"))).toEqual({
      run: HIMALAYA_RELEASE,
      paste: "sudo dnf install poppler-utils",
      byHand: [],
    });
  });

  test("Linux with no package manager it knows: what needs sudo is by hand, as install() says it", () => {
    expect(installPlan(["pdftotext", "chromium"], "linux", having())).toEqual({
      run: null,
      paste: null,
      byHand: [`pdftotext: ${install("pdftotext", "linux")}`, `chromium: ${install("chromium", "linux")}`],
    });
  });

  test("Linux: op and bw have no command of their own here and stay by hand; another system is read as Linux", () => {
    expect(installPlan(["op", "bw", "pass-cli"], "freebsd", having("apt-get", "curl", "jq"))).toEqual({
      run: "curl -fsSL https://proton.me/download/pass-cli/install.sh | bash",
      paste: null,
      byHand: [`op: ${install("op", "linux")}`, `bw: ${install("bw", "linux")}`],
    });
  });

  // Seen 15-12-2026 in a Debian container: Proton's installer stops at once without jq.
  test("Linux: an installer whose own needs are missing waits a round, and curl and jq join the sudo line", () => {
    expect(installPlan(["himalaya", "pass-cli"], "linux", having("apt-get", "curl"))).toEqual({
      run: HIMALAYA_RELEASE,
      paste: "sudo apt install jq",
      byHand: [],
    });
    expect(installPlan(["pass-cli", "himalaya", "pdftotext"], "linux", having("pacman"))).toEqual({
      run: null,
      paste: "sudo pacman -S curl jq poppler",
      byHand: [],
    });
    expect(installPlan(["pass-cli"], "linux", having("curl"))).toEqual({
      run: null,
      paste: null,
      byHand: [`jq: ${install("jq", "linux")}`],
    });
  });

  // Seen 17-12-2026 in a bare Debian 13 from the README alone: the line a stop gave stopped on jq.
  test("Linux: a program's line where setup cannot run it names first what that line needs and this machine lacks", () => {
    const proton = install("pass-cli", "linux");
    expect(installFirst("pass-cli", "linux", having("apt-get", "curl"))).toBe(`sudo apt install jq, then ${proton}`);
    expect(installFirst("pass-cli", "linux", having("dnf"))).toBe(`sudo dnf install curl jq, then ${proton}`);
    expect(installFirst("pass-cli", "linux", having())).toBe(`${install("curl", "linux")}, ${install("jq", "linux")}, then ${proton}`);
    expect(installFirst("pass-cli", "linux", having("curl", "jq"))).toBe(proton);
    expect(installFirst("op", "linux", having())).toBe(install("op", "linux"));
    expect(installFirst("pass-cli", "darwin", having())).toBe(install("pass-cli", "darwin"));
  });

  // Homebrew carries Chrome, Brave and Edge as casks, and no Chromium (15-12-2026); Chrome's asks for no password.
  test("a browser where none is found: Google Chrome's cask in the one brew install on macOS; by hand elsewhere", () => {
    expect(installPlan(["himalaya", BREWED_BROWSER], "darwin", having("brew"))).toEqual({
      run: "brew install himalaya google-chrome",
      paste: null,
      byHand: [],
    });
    expect(installPlan([BREWED_BROWSER], "linux", having("apt-get"))).toEqual({
      run: null,
      paste: null,
      byHand: [`${BREWED_BROWSER}: ${install(BREWED_BROWSER, "linux")}`],
    });
  });

  test("nothing missing, nothing to do", () => {
    expect(installPlan([], "darwin", having("brew"))).toEqual({ run: null, paste: null, byHand: [] });
    expect(installPlan(["bun"], "linux", having())).toEqual({ run: null, paste: null, byHand: [] });
  });
});

test("where a password manager's app is: a bundle in the Applications folder on macOS, a binary elsewhere", () => {
  const app = { darwin: "Shop Keeper.app", linux: "shop-keeper" };
  expect(appAt(app, "darwin", "/Apps")).toEqual({ path: "/Apps/Shop Keeper.app" });
  expect(appAt(app, "linux", "/Apps")).toEqual({ binary: "shop-keeper" });
});
