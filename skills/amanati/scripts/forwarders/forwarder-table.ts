// forwarder-table.ts — what a forwarder's module gives the profile and setup: its table's keys and
// how they are read, and the questions setup asks for them.

import type { Line300 } from "../core/customs.ts";
import type { Table } from "../core/toml-check.ts";

// What setup asks for a key it writes, in the user's words and few of them (docs/VOICE.md): `ask`
// the question, `why` a line on what it is for where the question does not say. Yes or no, with
// what each answer does, yes being what the law counts or what keeps a parcel insured and
// declared; or several of a list the forwarder itself gives once signed in (`choices`, from its
// customs line as read), none of it being an answer too.
export type Choice = { id: number; label: string; note?: string };
// What an account holds of an `account` question: its own answer (null when it holds none) and
// what it offers to pick one from.
export type AccountAnswer = { own: number | null; choices: Choice[] };
// A yes or a no; several picked off the forwarder's own list; or `account`, an answer the user's
// account there may hold already (named so when said): read, and asked only where it holds none.
// `byDefault`: the answer a new profile takes unasked, and the ruling it makes in words (D17).
export type ByDefault<V> = { value: V; said: string };
export type Question = { key: string; ask: string; why?: string } & (
  | { yes: string; no: string; byDefault?: ByDefault<boolean> }
  | { choices(line: Line300): Choice[]; byDefault?: ByDefault<number[]> }
  | { account: string }
);

// A table's keys beyond name and room_codes, and its settings from them; `ref` checks a password
// manager reference. For setup: the forwarder's `name` and `site` as the user knows them, the
// settings written as shipped (`defaults`), and where its room code comes from: asked of the user,
// read from the signed-in account, or not kept in the profile at all. `ships`: from where.
// `S`: its settings as `parse` gives them, known only where the forwarder is opened
// (parcel-sources.ts); every other reader takes the table with its settings unnamed.
export type ForwarderTable<S = unknown> = {
  name: string;
  site: string;
  ships: string;
  defaults: Record<string, string | number | number[]>; // written as shipped
  questions: readonly Question[]; // asked, so a user's own rulings are never the plugin's
  roomCode: "asked" | "read" | "none";
  required: string[];
  optional: string[];
  parse(t: Table, at: string, roomCodes: string[], ref: (v: unknown, at: string) => string): S;
};
