// rulings.ts — the user's rulings a new profile takes unasked (D17, ruled 14-12-2026): what a
// declaration counts, and each forwarder's own, set as the forwarders usually operate. A dry run
// says each one still at its default, with the command that changes it, until the forwarder has
// an order on record. Pure.

import type { DeclarePolicy } from "../core/invoice.ts";
import type { Value } from "../core/profile-text.ts";
import type { Question } from "./forwarder-table.ts";

// [declare]: what every declaration counts, yes being what the law counts.
export const DECLARE_QUESTIONS: Question[] = [
  {
    key: "shipping",
    ask: "Declare the shop's shipping charge as part of a parcel's value?",
    why: "The law counts it (Customs Code Art. 44 §6); 18% VAT starts at 300 GEL.",
    yes: "items and shipping",
    no: "items only",
    byDefault: { value: false, said: "postage is left out of a declaration" },
  },
  {
    key: "gift_cards",
    ask: "Declare what a gift card or store credit paid?",
    why: "Customs counts it as price paid.",
    yes: "the full price",
    no: "only what your card was charged",
    byDefault: { value: false, said: "what a gift card or store credit paid is left out of a declaration" },
  },
];

// A forwarder's own rulings as its profile holds them, with the questions that ask them.
export type Ruled = { questions: readonly Question[]; values: Record<string, Value> };

const HEADER = "Set for you, until you rule otherwise:";
// What a list ruling is changed to: the ids the user wants.
const IDS = '"[<ids>]"';

const same = (a: Value | undefined, b: Value): boolean => JSON.stringify(a) === JSON.stringify(b);

// Each ruling of `table` still at its default, with the command that changes it.
function atDefault(table: string, { questions, values }: Ruled): string[] {
  return questions.flatMap((q) => {
    const d = "byDefault" in q ? q.byDefault : undefined;
    if (!d || !same(values[q.key], d.value)) {
      return [];
    }

    const [said, other] = typeof d.value === "boolean" ? [d.said, String(!d.value)] : [`${d.said} (${d.value.join(", ")})`, IDS];
    return [`  ${said} — \`setup.ts set ${table}.${q.key} ${other}\``];
  });
}

// The parcels setup left out of the to-dos (`left`, at the forwarder called `name`), and the command that records one.
export type Left = { left: number; name: string; script: string };
const leftSaid = ({ left, name, script }: Left): string[] =>
  left === 0
    ? []
    : left === 1
      ? [`  a parcel at ${name} from before setup is left out of your to-dos — \`${script}.ts ledger-add entry.json\` records it`]
      : [`  ${left} parcels at ${name} from before setup are left out of your to-dos — \`${script}.ts ledger-add entry.json\` records one`];

// What a dry run opens with: the declaration's rulings and `forwarder`'s own still at their defaults,
// then the parcels setup left out.
export function defaultsSaid(declare: DeclarePolicy | null, forwarder: string, own: Ruled | undefined, left: Left): string[] {
  const lines = [
    ...(declare
      ? atDefault("declare", { questions: DECLARE_QUESTIONS, values: { shipping: declare.shipping, gift_cards: declare.giftCards } })
      : []),
    ...(own ? atDefault(`forwarders.${forwarder}`, own) : []),
    ...leftSaid(left),
  ];
  return lines.length ? [HEADER, ...lines] : [];
}
