// forwarders.ts — each forwarder with a script, named once: its id and how its [forwarders.<id>]
// table is read. What else knows the forwarders reads this array: the tables below, the order of a
// profile's sources and each one's opener (parcel-sources.ts), and the tests' leak and client
// rules. A forwarder without a script has only a name and room codes. Pure.

import { BOXETTE_TABLE } from "./boxette-profile.ts";
import { BOXETTE_ID } from "./boxette-rules.ts";
import { CAMEX_TABLE } from "./camex-profile.ts";
import { CAMEX_ID } from "./camex-rules.ts";
import type { ForwarderTable } from "./toml-check.ts";
import { U2G_TABLE } from "./usa2georgia-profile.ts";
import { U2G_ID } from "./usa2georgia-rules.ts";

// `id`: its table's name in the profile, its ledger prefix ("id:n"), its command's file and its
// credential's purpose.
export type ForwarderInfo = { id: string; table: ForwarderTable };

export const FORWARDERS: readonly ForwarderInfo[] = [
  { id: BOXETTE_ID, table: BOXETTE_TABLE },
  { id: CAMEX_ID, table: CAMEX_TABLE },
  { id: U2G_ID, table: U2G_TABLE },
];

export const FORWARDER_TABLES: Readonly<Record<string, ForwarderTable>> = Object.fromEntries(FORWARDERS.map((f) => [f.id, f.table]));
