// What the first add-on is called and what it writes, by its own names: the tests that hold the
// core silent without an add-on look for exactly these, and take them from here. tests/leaks.test.ts
// lets this file name it, so that no other test has to.

export const ADDON_ID = "sheet";
// Its table in a profile, and a line of its part in a command's output.
export const ADDON_TABLE = new RegExp(`^\\[${ADDON_ID}\\]`, "m");
export const ADDON_SAYS = new RegExp(`^(--- the ${ADDON_ID}|${ADDON_ID}:)`, "m");
// What it keeps beside a spec: a dry run's preview, and a filing's records.
export const ADDON_PREVIEW = `.${ADDON_ID}-preview.json`;
export const ADDON_RECORDS = `.${ADDON_ID}.json`;
