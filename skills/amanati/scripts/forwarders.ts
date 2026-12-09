// forwarders.ts — each forwarder with a script: how its [forwarders.<id>] table is read. A forwarder
// without one has only a name and room codes. Pure.

import { BOXETTE_TABLE } from "./boxette-profile.ts";
import { CAMEX_TABLE } from "./camex-profile.ts";
import type { ForwarderTable } from "./toml-check.ts";
import { U2G_TABLE } from "./usa2georgia-profile.ts";

export const FORWARDER_TABLES: Readonly<Record<string, ForwarderTable>> = {
  boxette: BOXETTE_TABLE,
  camex: CAMEX_TABLE,
  usa2georgia: U2G_TABLE,
};
