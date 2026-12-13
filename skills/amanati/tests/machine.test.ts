// What differs by operating system sits in one table: where Chromium is, and how a program the
// scripts run is installed. Doctor and setup say a hint from it beside what is missing.

import { describe, expect, test } from "bun:test";
import { chromiumAt, install, quitIt, upgrade } from "../scripts/machine.ts";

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
  test("bun and the password managers' programs: the command itself, never a description of one", () => {
    expect(install("bun", "linux")).toBe("curl -fsSL https://bun.com/install | bash");
    expect(install("bun", "darwin")).toBe(install("bun", "linux"));
    expect(install("pass-cli", "darwin")).toBe("brew install protonpass/tap/pass-cli");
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

  test("an older one is upgraded the same way", () => {
    expect(upgrade("himalaya", "darwin")).toBe("brew upgrade himalaya");
    expect(upgrade("himalaya", "linux")).toBe(install("himalaya", "linux"));
  });
});
