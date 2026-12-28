// addon-kit.ts — the one door an add-on's tests use into the core besides scripts/addon/api.ts: the
// core's test helpers, and the names of its modules that api.ts does not offer. A module the core
// moves or renames changes this file, and no add-on. It holds no code: each name comes with the file
// that owns it.

// The core's test helpers.
export { startFakeBoxette, writes, type FakeState } from "./fake-boxette.ts";
export { startFakeCamex, type FakeCamex, type FakeParcel } from "./fake-camex.ts";
export { startFakeChromium, type FakeChromium } from "./fake-chromium.ts";
export { startFakeU2g, type FakeU2g } from "./fake-usa2georgia.ts";
export {
  FAKE_CLOCK,
  fakeBin,
  FIXTURES as CORE_FIXTURES,
  himalayaBin,
  keptSignIn,
  ledgerFile,
  passItem,
  runScript,
  SCRIPTS,
  secret,
  tempDir,
} from "./harness.ts";
export { all, dataOf, loadPage, mountPage, PAGE, textOf, type Data, type Node } from "./page.ts";
export { scene, withMonths } from "./scenes.ts";
export { named, OP_OWN, opStored, put, registry, stopWorlds, world, written, type World } from "./setup-world.ts";
export { lacking, type Loose } from "./specs.ts";

// The core's modules, by the names api.ts does not offer.
export { boxetteView, type Limits, type ListedParcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
export { BrowserError } from "../plugin/skills/amanati/scripts/browser/browser.ts";
export { amazon } from "../plugin/skills/amanati/scripts/setup/checks.ts";
export {
  buildDashboard,
  DATASETS,
  leaksIn,
  type DashboardInput,
  type Secret,
} from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
export { withPanels } from "../plugin/skills/amanati/scripts/dashboard/dashboard-page.ts";
export { BUN_FLAGS } from "../plugin/skills/amanati/scripts/core/launch.ts";
export { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
export { readState } from "../plugin/skills/amanati/scripts/core/state.ts";
export {
  DASHBOARD,
  itemLine,
  ledgerGaps,
  MAIL,
  rank,
  storedItems,
  type Source,
} from "../plugin/skills/amanati/scripts/core/status-items.ts";
