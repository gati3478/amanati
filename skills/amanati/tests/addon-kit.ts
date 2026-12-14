// addon-kit.ts — the one door an add-on's tests use into the core besides scripts/addon/api.ts: the
// core's test helpers, and the names of its modules that api.ts does not offer. A module the core
// moves or renames changes this file, and no add-on. It holds no code: each name comes with the file
// that owns it.

// The core's test helpers.
export { startFakeBoxette, writes, type FakeState } from "./fake-boxette.ts";
export { startFakeCamex, type FakeCamex, type FakeParcel } from "./fake-camex.ts";
export { CSV_TYPE, HTML_TYPE, startFakeChromium, toCsv, type ExportAnswer, type FakeChromium } from "./fake-chromium.ts";
export { startFakeU2g, type FakeU2g } from "./fake-usa2georgia.ts";
export { fakeBin, ledgerFile, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";
export { all, COLORS, loadPage, mountPage, PAGE, textOf, type Node } from "./page.ts";
export { scene, withMonths } from "./scenes.ts";
export { named, put, registry, stopWorlds, world, written, type World } from "./setup-world.ts";
export { lacking, type Loose } from "./specs.ts";

// The core's modules, by the names api.ts does not offer.
export { boxetteView, type Limits, type ListedParcel } from "../scripts/boxette-rules.ts";
export { BrowserError } from "../scripts/browser.ts";
export { amazon } from "../scripts/checks.ts";
export { buildDashboard, DATASETS, leaksIn, type DashboardInput, type Secret } from "../scripts/dashboard-data.ts";
export { withPanels } from "../scripts/dashboard-page.ts";
export { parseProfile } from "../scripts/profile.ts";
export { readState } from "../scripts/state.ts";
export { DASHBOARD, itemLine, ledgerGaps, MAIL, rank, storedItems, type Source } from "../scripts/status-items.ts";
