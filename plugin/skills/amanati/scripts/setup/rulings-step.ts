// rulings-step.ts — the user's rulings: each a question put once, its answer kept in the profile.

import type { Line300 } from "../core/customs.ts";
import type { Value } from "../core/profile-text.ts";
import type { AccountAnswer, Question } from "../forwarders/forwarder-table.ts";
import { type Io, pickText, Refused } from "./setup-io.ts";
import { yn, yes } from "./draft.ts";

// A question's flag: its key as a command line spells it.
export const flagOf = (key: string): string => key.replaceAll("_", "-");
// A question as it is put, under its flag; a pick's choices are the forwarder's own, from `line`.
export const put = (q: Question, line: Line300 | null): [string, string] => [
  flagOf(q.key),
  "choices" in q ? pickText(q.ask, q.choices(line!)) : "yes" in q ? yn(q.ask, q.why, q.yes, q.no) : q.ask,
];
// The questions known before a sign-in: each a yes or a no.
export const fixed = (questions: readonly Question[]): Question[] => questions.filter((q) => "yes" in q);
// A question put to the user: one with a default is answered by its flag alone (D17).
export const asked = (q: Question): boolean => !("byDefault" in q && q.byDefault);

// Each question's answer: yes or no; the picks off the forwarder's list; or what the account
// itself holds (`held`), said and not asked: another one given is refused, and one off its list is
// the answer only where it holds none.
export async function answers(
  io: Io,
  questions: readonly Question[],
  line: Line300 | null = null,
  held: Record<string, AccountAnswer> = {},
): Promise<Record<string, Value>> {
  const out: Record<string, Value> = {};
  for (const q of questions) {
    const unasked = "byDefault" in q && q.byDefault && io.given(flagOf(q.key)) === undefined ? q.byDefault : null;
    if ("choices" in q) {
      const choices = q.choices(line!);
      // A default the forwarder no longer offers is left out, as an answer off its list would be refused.
      out[q.key] = unasked
        ? (unasked.value as number[]).filter((id) => choices.some((c) => c.id === id))
        : await io.pick(flagOf(q.key), q.ask, choices);
    } else if ("yes" in q) {
      out[q.key] = unasked ? unasked.value : await yes(io, ...put(q, line));
    } else {
      const { own, choices } = held[q.key]!;
      const given = io.given(flagOf(q.key));
      if (own !== null && given !== undefined && given.trim() !== String(own)) {
        const label = choices.find((c) => c.id === own)!.label;
        throw new Refused(
          `${q.account} is the account's own, ${own} ${label}, not ${given}: leave --${flagOf(q.key)} out; \`setup.ts set forwarders.<id>.${q.key} ${given}\` changes it after`,
        );
      }

      out[q.key] = own ?? (await io.one(flagOf(q.key), q.ask, choices));
      if (own !== null) {
        io.say(`  ok   ${q.account}: ${choices.find((c) => c.id === own)!.label}, the account's own`);
      }
    }
  }

  return out;
}
