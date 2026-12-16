// boxette-profile.ts — the [forwarders.boxette] table: Boxette's login and filing settings, beside
// the name and room codes every forwarder's table has. Pure.

import { SERVICE, type BoxetteSettings, type Limits } from "./boxette-rules.ts";
import type { Value } from "../../core/profile-text.ts";
import { apiUrl, bool, fail, int, list, optionalStr, str, type Table } from "../../core/toml-check.ts";
import type { ForwarderTable, Question } from "../forwarder-table.ts";

const USD_DECIMALS = 2;
const DEFAULT_BOXETTE_API = "https://api.boxette.ge/api/v1/";

// Boxette's own settings from its [forwarders.boxette] table.
function boxetteSettings(t: Table, at: string, roomCodes: string[], ref: (v: unknown, at: string) => string): BoxetteSettings {
  // [] is a choice, e.g. no insurance; the key itself is required (ruled 17-11-2026).
  const alwaysOn = list(t.always_on_services, `${at}.always_on_services`, int, 0);
  const twiceOn = alwaysOn.find((id, i) => alwaysOn.indexOf(id) !== i);
  if (twiceOn !== undefined) {
    fail(`${at}.always_on_services lists ${twiceOn} twice`);
  }

  if (alwaysOn.includes(SERVICE.customs)) {
    fail(`${at}.always_on_services must not list ${SERVICE.customs}: the 300 GEL limit and customs_service decide it per parcel`);
  }

  return {
    name: str(t.name, `${at}.name`),
    roomCodes,
    login: ref(t.login, `${at}.login`),
    api: apiUrl(optionalStr(t.api, `${at}.api`, DEFAULT_BOXETTE_API), `${at}.api`),
    fromCountryId: int(t.from_country_id, `${at}.from_country_id`),
    deliveryTypeId: int(t.delivery_type_id, `${at}.delivery_type_id`),
    pickupOfficeId: int(t.pickup_office_id, `${at}.pickup_office_id`),
    alwaysOnServices: alwaysOn,
    insuranceTopUp: bool(t.insurance_top_up, `${at}.insurance_top_up`),
    customsService: bool(t.customs_service, `${at}.customs_service`),
  };
}

// What setup writes for a new account: from the USA (2), by air (1), the one lane the skill files through.
const SETUP_DEFAULTS = { from_country_id: 2, delivery_type_id: 1 };

// The key of the office a parcel is collected from, as the source answers for it (parcel-sources.ts).
export const OFFICE_KEY = "pickup_office_id";

// The office is the account's own, as Boxette's create form names it, and asked only of an account
// that names none. Then the user's own rulings, asked; yes keeps a parcel insured and declared
// through customs. The services are Boxette's own list as the signed-in account gets it, its
// customs service left out: the 300 GEL line and `customs_service` decide that one per parcel.
const QUESTIONS: Question[] = [
  { key: OFFICE_KEY, ask: "Which Boxette office do you collect your parcels from?", account: "pick-up office" },
  {
    key: "always_on_services",
    ask: "Which Boxette services go on every parcel?",
    choices: (line) =>
      Object.values((line as Limits).services)
        .filter((s) => s.serviceId !== SERVICE.customs)
        .map((s) => ({ id: s.serviceId, label: s.labelEn, note: `$${s.servicePriceUsd.toFixed(USD_DECIMALS)}` })),
    byDefault: {
      value: [SERVICE.decreaseBox, SERVICE.insurance, SERVICE.registration, SERVICE.splitFlights],
      said: "every parcel gets Boxette's decrease box, guarantee, registration and different flights",
    },
  },
  {
    key: "insurance_top_up",
    ask: "When a parcel is worth more than Boxette's insurance covers, pay its extra insurance?",
    yes: "the whole value is insured",
    no: "the rest stays uninsured",
    byDefault: { value: true, said: "extra insurance covers a parcel's value beyond Boxette's own" },
  },
  {
    key: "customs_service",
    ask: "At 300 GEL or more, have Boxette clear the parcel through customs?",
    yes: "its customs service is added to that parcel",
    no: "you clear customs yourself",
    byDefault: { value: true, said: "Boxette clears a parcel through customs at the 300 GEL limit" },
  },
];

// The rulings its questions ask, as the profile holds them, for a dry run to say (rulings.ts).
export const boxetteRulings = (s: BoxetteSettings): Record<string, Value> => ({
  always_on_services: s.alwaysOnServices,
  insurance_top_up: s.insuranceTopUp,
  customs_service: s.customsService,
});

export const BOXETTE_TABLE: ForwarderTable<BoxetteSettings> = {
  name: "Boxette",
  site: "boxette.ge",
  ships: "from the USA",
  defaults: SETUP_DEFAULTS,
  questions: QUESTIONS,
  roomCode: "none", // read live on every filing
  required: [
    "login",
    "from_country_id",
    "delivery_type_id",
    "pickup_office_id",
    "always_on_services",
    "insurance_top_up",
    "customs_service",
  ],
  optional: ["api"],
  parse: boxetteSettings,
};
