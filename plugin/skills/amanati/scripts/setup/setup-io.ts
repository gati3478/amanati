// setup-io.ts — how setup's questions are answered: from the flags of a named command, each answer
// under the name of its question (`--login`, `--archive`), so none can land on another question.
// A harness puts the questions to the user and drives the command.

import { ParcelError } from "../core/errors.ts";
import type { Choice } from "../forwarders/forwarder-table.ts";

// A question's text is its first line; the lines under it say what it is for and what each answer
// does. `ask`: its answer. `pick`: several of a list, as ids; `one`: exactly one of it. `needs`:
// the questions a step is about to ask whatever is answered, each [key, text], so a command
// lacking some names them all in one stop. `given`: an answer offered for a question that is put
// only when it must be, or undefined.
export type Io = {
  say: (line: string) => void;
  needs: (asks: readonly (readonly [string, string])[]) => void;
  ask: (key: string, question: string) => Promise<string>;
  pick: (key: string, question: string, choices: readonly Choice[]) => Promise<number[]>;
  one: (key: string, question: string, choices: readonly Choice[]) => Promise<number>;
  given: (key: string) => string | undefined;
};

// A list to pick from, a line a choice under its own id, with how to answer.
const menu = (question: string, choices: readonly Choice[], how: string): string => {
  const wide = Math.max(...choices.map((c) => c.label.length));
  return [
    question,
    ...choices.map((c) => `  ${String(c.id).padStart(3)}  ${c.note ? `${c.label.padEnd(wide)}  ${c.note}` : c.label}`),
    `  ${how}`,
  ].join("\n");
};

// A pick's question as a named command states it; `oneText`, where one choice is the answer.
export const pickText = (question: string, choices: readonly Choice[]): string =>
  menu(question, choices, "Their numbers, spaces between; empty for none.");
export const oneText = (question: string, choices: readonly Choice[]): string => menu(question, choices, "One number.");

const numbersIn = (typed: string): string[] => typed.split(/[\s,]+/).filter(Boolean);

// A named command stopped at its questions: those it has no flag for, or one whose flag was no answer.
export class Unanswered extends Error {
  constructor(
    readonly lacking: readonly (readonly [string, string])[],
    readonly given: string | null = null,
  ) {
    super(`needs ${lacking.map(([key]) => `--${key}`).join(", ")}`);
  }
}

// An answer refused with what to do instead: no other answer to the step's questions would help, so it
// stops the command.
export class Refused extends ParcelError {}

// `argv` as its words and its `--key value` pairs.
export function flagsOf(argv: string[]): { words: string[]; flags: Map<string, string> } {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i]!.startsWith("--")) {
      words.push(argv[i]!);
    } else if (argv[i + 1] === undefined) {
      throw new ParcelError(`${argv[i]} needs a value`);
    } else if (flags.has(argv[i]!.slice(2))) {
      throw new ParcelError(`${argv[i]} is given twice`);
    } else {
      flags.set(argv[i]!.slice(2), argv[++i]!);
    }
  }

  return { words, flags };
}

// Each question is answered by the flag of its key, once: a question asked again was not answered
// by what its flag gave.
export function flagIo(flags: ReadonlyMap<string, string>): Io {
  const asked = new Set<string>();
  const ask = async (key: string, question: string): Promise<string> => {
    const given = flags.get(key);
    if (given === undefined || asked.has(key)) {
      throw new Unanswered([[key, question]], given ?? null);
    }

    asked.add(key);
    return given;
  };

  return {
    say: (line) => console.log(line),
    needs: (asks) => {
      const lacking = asks.filter(([key]) => !flags.has(key));
      if (lacking.length) {
        throw new Unanswered(lacking);
      }
    },
    ask,
    pick: async (key, question, choices) => {
      const text = pickText(question, choices);
      const ids = numbersIn(await ask(key, text));
      if (ids.some((id) => !choices.some((c) => String(c.id) === id))) {
        throw new Unanswered([[key, text]], flags.get(key)!);
      }

      return [...new Set(ids.map(Number))];
    },
    one: async (key, question, choices) => {
      const text = oneText(question, choices);
      const id = (await ask(key, text)).trim();
      if (!choices.some((c) => String(c.id) === id)) {
        throw new Unanswered([[key, text]], flags.get(key)!);
      }

      return Number(id);
    },
    given: (key) => flags.get(key),
  };
}
