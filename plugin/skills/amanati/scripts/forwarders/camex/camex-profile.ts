// camex-profile.ts — the [forwarders.camex] table: Camex's login, beside the name and room codes
// every forwarder's table has. Pure.

import { apiUrl, fail, int, list, optionalStr, str, type Table } from "../../core/toml-check.ts";
import type { ForwarderTable } from "../forwarder-table.ts";

const DEFAULT_CAMEX_API = "https://camex.ge/";

// `handedOver`: parcels the site still lists in a stage tab though the user has them.
export type CamexSettings = { name: string; roomCodes: string[]; login: string; api: string; handedOver: number[] };

function camexSettings(t: Table, at: string, roomCodes: string[], ref: (v: unknown, at: string) => string): CamexSettings {
  // Camex's pages are not read for the room code, so the profile is its one source: the address
  // gate and the dashboard's leak check both need it.
  if (!roomCodes.length) {
    fail(`${at}.room_codes must list the room code Camex gave this account`);
  }

  return {
    name: str(t.name, `${at}.name`),
    roomCodes,
    login: ref(t.login, `${at}.login`),
    api: apiUrl(optionalStr(t.api, `${at}.api`, DEFAULT_CAMEX_API), `${at}.api`),
    handedOver: t.handed_over === undefined ? [] : list(t.handed_over, `${at}.handed_over`, int),
  };
}

export const CAMEX_TABLE: ForwarderTable<CamexSettings> = {
  name: "Camex",
  site: "camex.ge",
  ships: "from the UK and Germany",
  defaults: {},
  questions: [],
  roomCode: "asked",
  required: ["login"],
  optional: ["api", "handed_over"],
  parse: camexSettings,
};
