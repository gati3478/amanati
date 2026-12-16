// entry.ts — one Boxette create, planned from fixed facts: the seam the differential harness
// (run.ts) compares across commits. Its signature stays; when the modules it calls move, only its
// body changes.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OPEN_STATUS, type EditForm, type ListedParcel } from "../../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { planFiling } from "../../plugin/skills/amanati/scripts/forwarders/boxette/boxette-plan.ts";
import { Refusal } from "../../plugin/skills/amanati/scripts/core/errors.ts";
import { parseSpec } from "../../plugin/skills/amanati/scripts/core/order.ts";
import { SKILL_ROOT } from "../harness.ts";
import { at, FIRST_USER, SETTINGS } from "../specs.ts";

export const ROOM = "BX5555";

const CATEGORY_IDS = new Set(
  (JSON.parse(readFileSync(join(SKILL_ROOT, "boxette-categories.json"), "utf8")) as { id: number }[]).map((c) => c.id),
);

export type Filed =
  | {
      declaration: unknown;
      services: number[];
      body: unknown;
      warnings: string[];
      ledger: unknown;
      changes: string[] | null;
      invoiceNote: string | null;
    }
  | { refused: string };

// What else the filing meets: the account's other parcels (same-store neighbours, a taken track
// code), and for an update the parcel's id and edit form, and its status when it is past expected
// (there Boxette locks the track code and services).
export type Facts = { parcels?: ListedParcel[]; trackTaken?: boolean; update?: { id: number; form: EditForm; status?: string } };

export function fileOne(raw: unknown, rate: number, facts: Facts = {}): Filed {
  try {
    const plan = planFiling({
      cmd: facts.update ? "update" : "create",
      id: facts.update?.id ?? null,
      spec: parseSpec(raw),
      roomCode: ROOM,
      others: [{ id: "usa2georgia", name: "USA2Georgia", roomCodes: ["U00001"] }],
      limits: at(rate),
      parcels: facts.parcels ?? [],
      status: facts.update?.status ?? OPEN_STATUS,
      form: facts.update?.form ?? null,
      trackTaken: facts.trackTaken ?? false,
      invoiceFile: { ext: "pdf", base64: "JVBERi0=" },
      settings: SETTINGS,
      policy: FIRST_USER,
      categoryIds: CATEGORY_IDS,
    });
    const { services, body, warnings, ledger, changes, invoiceNote } = plan;
    // A line's place in the spec (`at`) is for messages, and its postage share (`shipping`, since
    // 29-11-2026) is 0 under the first user's [declare]; what is declared is the rest.
    const declaration = { ...plan.declaration, lines: plan.declaration.lines.map(({ at: _, shipping: __, ...l }) => l) };
    return { declaration, services, body, warnings, ledger, changes, invoiceNote };
  } catch (e) {
    // The family of the refusal, not a subclass a refactor may add: a refusal is "Refusal".
    const family = e instanceof Refusal ? "Refusal" : (e as Error).constructor.name;
    return { refused: `${family}: ${(e as Error).message}` };
  }
}
