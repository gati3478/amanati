// forwarders-step.ts — adding a forwarder: its login, its room code and the rulings it asks for.

import { forwarder } from "./checks.ts";
import { now } from "../forwarders/filing.ts";
import { appendDismissal, readDismissals, readLedger } from "../ledger/ledger-store.ts";
import { BEFORE_SETUP } from "../ledger/ledger-format.ts";
import type { ParcelView } from "../core/parcel.ts";
import { sourcesFor } from "../forwarders/parcel-sources.ts";
import { append, table, type Value } from "../core/profile-text.ts";
import type { ForwarderTable, Question } from "../forwarders/forwarder-table.ts";
import { type Io, oneText } from "./setup-io.ts";
import { DECLARE_QUESTIONS } from "../forwarders/rulings.ts";
import { ledgerGaps, NOT_IN_LEDGER } from "../core/status-items.ts";
import { type Registry, type Draft, managerShut, parse, said, takesTable, yn, yes, save, tried } from "./draft.ts";
import { foundLogin, loginPick, loginOf } from "./login-step.ts";
import { flagOf, put, fixed, asked, answers } from "./rulings-step.ts";

const roomAsk = (t: ForwarderTable): [string, string] => [
  "room-code",
  `Your room code at ${t.name}, from the address it gave you to ship to?`,
];
// Asked only of a `--earlier` given: unasked, the parcels are left out (ruled 22-12-2026), which the first dry run says.
const earlierAsk = (t: ForwarderTable, n: number): [string, string] => [
  "earlier",
  yn(
    `${t.name} already has ${n === 1 ? "a parcel" : `${n} parcels`} from before this setup. Leave ${n === 1 ? "it" : "them"} out of your to-dos?`,
    undefined,
    `${n === 1 ? "it stays" : "they stay"} on the dashboard and ${n === 1 ? "is" : "are"} never raised`,
    `${n === 1 ? "it" : "each"} is raised until you record or dismiss it`,
  ),
];

// Each forwarder of `registry` the profile lacks: its login, a sign-in as proof, then what is
// declared (with the first forwarder) and its own questions. Signed in before those, so a wrong
// login is said at once and a list to pick from is the forwarder's own; written once, whole.
export async function forwardersStep(io: Io, d: Draft, registry: Registry): Promise<void> {
  // Before a question is answered: no for each, nothing picked, for the sign-in alone.
  const unruled = (questions: readonly Question[]): Record<string, Value> =>
    Object.fromEntries(questions.map((q) => [q.key, "choices" in q ? [] : "yes" in q ? false : 0]));
  for (const [id, t] of Object.entries(registry)) {
    takesTable(d, "forwarders", `[forwarders.${id}]`);
    const about: [string, string] = [`${t.name} (${t.site})`, "your login"];
    while (!d.profile!.forwarders.some((f) => f.id === id)) {
      const declare = d.profile!.declare ? [] : DECLARE_QUESTIONS;
      const found = await foundLogin(io, d, { what: t.name, sites: [t.site], purpose: { forwarder: id } });
      io.needs([
        ...loginPick(found),
        ...(t.roomCode === "asked" ? [roomAsk(t)] : []),
        ...[...declare, ...fixed(t.questions)].filter(asked).map((q) => put(q, null)),
      ]);
      const login = await loginOf(io, d, found, about);
      if (!login) {
        break;
      }

      const typed = t.roomCode === "asked" ? await io.ask(...roomAsk(t)) : "";
      const part = (text: string, codes: string[], own: Record<string, Value>, counted: Record<string, Value> | null): string =>
        append(
          counted ? append(text, table("[declare]", counted)) : text,
          table(`[forwarders.${id}]`, { name: t.name, login, room_codes: codes.length ? codes : null, ...t.defaults, ...own }),
        );
      const proven = await tried(io, async () => {
        const source = sourcesFor(
          parse(d, part(d.text, typed ? [typed] : [], unruled(t.questions), declare.length ? unruled(declare) : null)),
        ).find((s) => s.forwarder === id)!;
        const listed = source.parcels();
        const views: ParcelView[] = await listed.catch((e) => (managerShut(e) ? Promise.reject(e) : []));
        if (!said(io, await forwarder(t.name, { ...source, parcels: () => listed }))) {
          return null;
        }

        const line = t.questions.some((q) => "choices" in q) ? await source.line() : null;
        const held = t.questions.some((q) => "account" in q) ? await source.account!() : {};
        const open = t.questions.filter((q) => "account" in q && held[q.key]!.own === null);
        const ledger = d.profile!.ledgerPath;
        const earlier = ledgerGaps(views, readLedger(ledger), readDismissals(ledger))
          .filter((i) => i.text === NOT_IN_LEDGER)
          .map((i) => i.of!.parcel);
        io.needs([
          ...t.questions.filter((q) => "choices" in q && asked(q)).map((q) => put(q, line)),
          ...open.map((q): [string, string] => [flagOf(q.key), oneText(q.ask, held[q.key]!.choices)]),
        ]);
        const counted = declare.length ? await answers(io, declare) : null;
        const own = await answers(io, t.questions, line, held);
        const quiet = earlier.length > 0 && (io.given("earlier") === undefined || (await yes(io, ...earlierAsk(t, earlier.length))));
        const codes = t.roomCode === "read" ? await source.secrets() : [typed].filter(Boolean);
        return { write: (text: string): string => part(text, codes, own, counted), ledger, quiet: quiet ? earlier : [] };
      });
      if (proven) {
        save(d, proven.write);
        for (const parcel of proven.quiet) {
          appendDismissal(proven.ledger, { at: now(), event: "not-filed", forwarder: id, parcel, reason: BEFORE_SETUP });
        }
      }

      // A login nobody was asked for is not tried again: its FIX line is the answer.
      if (found !== null && "login" in found) {
        break;
      }
    }
  }
}
