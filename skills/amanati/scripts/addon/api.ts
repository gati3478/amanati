// addon/api.ts — everything of the core an add-on's code may import, and the only file it imports
// it from. A module here may move or be renamed; this file follows, and no add-on changes. It holds
// no code of its own: a name is added when an add-on needs it, with the module that owns it.

export type { Addon, Filing } from "../addon.ts";
export { NoBrowserError, openTab, type Captured, type Tab } from "../browser.ts";
export { ensureBrowser } from "../browser-launch.ts";
export { DAY_MS, monthSerial, tbilisiMonth, tbilisiTime } from "../calendar.ts";
export { NO_BROWSER, attempt, notChecked, type Verdict } from "../checks.ts";
export { die, parseArgs, runMain, type Shape } from "../cli.ts";
export { TIER, type Extras, type TodoKind, type TodoRow } from "../dashboard-data.ts";
export { ParcelError } from "../errors.ts";
export { writeOwnerOnly } from "../files.ts";
export { NEW_PARCEL } from "../filing.ts";
export { ledgerId, type LedgerEntry, type LedgerLine } from "../ledger-format.ts";
export { readLedger } from "../ledger-store.ts";
export { CENTS, CURRENCY_SYMBOL, formatMinor } from "../money.ts";
export { hasWordRun, isObject, parseKey, shopBrand } from "../order.ts";
export type { ParcelSource, ParcelView } from "../parcel.ts";
export { sourcesFor } from "../parcel-sources.ts";
export { prose } from "../plain.ts";
export { loadProfile, type Profile, type ProfilePart } from "../profile.ts";
export { credentialSource, readSecret } from "../secrets.ts";
export { saveState } from "../state.ts";
export { fail, int, list, str, table } from "../toml-check.ts";
export { SUFFIX_DIGITS, trackSuffix } from "../track.ts";
