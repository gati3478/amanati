// addon/api.ts — everything of the core an add-on's code may import, and the only file it imports
// it from. A module here may move or be renamed; this file follows, and no add-on changes. It holds
// no code of its own: a name is added when an add-on needs it, with the module that owns it.

export type { Addon, Filing } from "./addon.ts";
export { DAY_MS, monthSerial, tbilisiMonth, tbilisiTime } from "../core/calendar.ts";
export { attempt, type Verdict } from "../setup/checks.ts";
export { die, parseArgs, runMain, type Shape } from "../core/cli.ts";
export { TIER, type Extras, type TodoKind, type TodoRow } from "../dashboard/dashboard-data.ts";
export { rewriteDashboard } from "../dashboard/dashboard-write.ts";
export { ParcelError } from "../core/errors.ts";
export { writeOwnerOnly } from "../core/files.ts";
export { NEW_PARCEL, orderedEntry } from "../forwarders/filing.ts";
export { otherSiteWarnings } from "../ledger/ledger-entry.ts";
export { ledgerId, type LedgerEntry, type LedgerLine } from "../ledger/ledger-format.ts";
export { readLedger } from "../ledger/ledger-store.ts";
export { CENTS, CURRENCY_SYMBOL, formatMinor } from "../core/money.ts";
export { atAnotherSite, isObject, type KeyParts, parseKey } from "../core/order.ts";
export type { ParcelSource, ParcelView } from "../core/parcel.ts";
export { sourcesFor } from "../forwarders/parcel-sources.ts";
export { prose } from "../core/plain.ts";
export { loadProfile, type Profile, type ProfilePart } from "../core/profile.ts";
export { credentialSource, readSecret } from "../managers/secrets.ts";
export { hasWordRun, shopBrand } from "../core/shop.ts";
export { saveState } from "../core/state.ts";
export { fail, int, list, str, table } from "../core/toml-check.ts";
export { SUFFIX_DIGITS, trackSuffix } from "../core/track.ts";
