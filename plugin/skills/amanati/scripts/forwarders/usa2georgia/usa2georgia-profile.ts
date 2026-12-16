// usa2georgia-profile.ts — the [forwarders.usa2georgia] table: its login, beside the name and room
// codes every forwarder's table has. Pure.

import { apiUrl, optionalStr, str, type Table } from "../../core/toml-check.ts";
import type { ForwarderTable } from "../forwarder-table.ts";

const DEFAULT_U2G_API = "https://core.usa2georgia.com/api/client/v1/";

export type U2gSettings = { name: string; roomCodes: string[]; login: string; api: string };

function u2gSettings(t: Table, at: string, roomCodes: string[], ref: (v: unknown, at: string) => string): U2gSettings {
  return {
    name: str(t.name, `${at}.name`),
    roomCodes,
    login: ref(t.login, `${at}.login`),
    api: apiUrl(optionalStr(t.api, `${at}.api`, DEFAULT_U2G_API), `${at}.api`),
  };
}

export const U2G_TABLE: ForwarderTable<U2gSettings> = {
  name: "USA2Georgia",
  site: "usa2georgia.com",
  ships: "from the USA",
  defaults: {},
  questions: [],
  roomCode: "read",
  required: ["login"],
  optional: ["api"],
  parse: u2gSettings,
};
