// setup-io.ts — the two ways setup's questions are answered. At a terminal, by the user, one
// question at a time. Or from the flags of a named command, each answer under the name of its question
// (`--login`, `--archive`), so none can land on another question; a harness drives that one.

import { ParcelError } from "./errors.ts";
import type { Choice } from "./toml-check.ts";

// A question's text is its first line; the lines under it say what it is for and what each answer
// does. `ask`: a line typed, `fallback` being Enter's answer. `pick`: several of a list, as ids.
// `needs`: the questions a step is about to ask whatever is answered, each [key, text], so a named
// command lacking some names them all in one stop. `passwords`: whether one can be typed here.
export type Io = {
  say: (line: string) => void;
  needs: (asks: readonly (readonly [string, string])[]) => void;
  ask: (key: string, question: string, fallback?: string) => Promise<string>;
  pick: (key: string, question: string, choices: readonly Choice[]) => Promise<number[]>;
  secret: (question: string) => Promise<string>;
  passwords: boolean;
};

// A list to pick from, a line a choice under `numbers`, with how to answer.
const menu = (question: string, choices: readonly Choice[], numbers: number[], none: string): string => {
  const wide = Math.max(...choices.map((c) => c.label.length));
  return [
    question,
    ...choices.map((c, i) => `  ${String(numbers[i]).padStart(3)}  ${c.note ? `${c.label.padEnd(wide)}  ${c.note}` : c.label}`),
    `  Numbers, spaces between; ${none} for none.`,
  ].join("\n");
};

// A pick's question as a named command states it: each choice under its own id.
export const pickText = (question: string, choices: readonly Choice[]): string =>
  menu(
    question,
    choices,
    choices.map((c) => c.id),
    "empty",
  );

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

// `argv` as its words and its `--key value` pairs.
export function flagsOf(argv: string[]): { words: string[]; flags: Map<string, string> } {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) {
      words.push(argv[i]);
    } else if (argv[i + 1] === undefined) {
      throw new ParcelError(`${argv[i]} needs a value`);
    } else {
      flags.set(argv[i].slice(2), argv[++i]);
    }
  }

  return { words, flags };
}

// Each question is answered by the flag of its key, once: a question asked again was not answered
// by what its flag gave, and Enter's answer is never taken for it.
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
    secret: async () => {
      throw new Error("a named command asked for a password");
    },
    passwords: false,
  };
}

// Questions put a line at a time to whoever `read` reads from: the question, what it means under
// it, then a prompt with Enter's answer in brackets. A pick is a menu numbered from 1.
export function asking(read: (prompt: string) => Promise<string>, say: (line: string) => void): Pick<Io, "say" | "needs" | "ask" | "pick"> {
  const ask = async (question: string, fallback?: string): Promise<string> =>
    (await read(`\n${question}\n${fallback ? `[${fallback}] ` : ""}> `)) || fallback || "";
  return {
    say,
    needs: () => {},
    ask: (_key, question, fallback) => ask(question, fallback),
    pick: async (_key, question, choices) => {
      const numbers = choices.map((_, i) => i + 1);
      for (;;) {
        const typed = numbersIn(await ask(menu(question, choices, numbers, "Enter")));
        const off = typed.filter((n) => !numbers.includes(Number(n)));
        if (!off.length) {
          return [...new Set(typed.map((n) => choices[Number(n) - 1].id))];
        }

        say(`  ${off.join(", ")} ${off.length > 1 ? "are" : "is"} not on the list`);
      }
    },
  };
}

// The terminal: questions on standard output, an answer a line from the keyboard, a password with
// the echo off. Nothing else may answer: each answer is taken for the question on screen, and a
// login named at the wrong question is signed in with at the wrong site, so answers piped in, which
// can fall out of step with the questions, are refused before the first one (seen 25-11-2026).
export function terminal(): Io {
  if (!process.stdin.isTTY) {
    throw new ParcelError("setup asks its questions in a terminal, of you: run it there yourself, never with its answers piped in");
  }

  const input = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // The next line typed. Input that ends (Ctrl-D) is never read as Enter: Enter can mean yes.
  const line = async (prompt: string): Promise<string> => {
    process.stdout.write(prompt);
    for (;;) {
      const at = buffer.indexOf("\n");
      if (at >= 0) {
        const typed = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        return typed.trim();
      }

      const { done, value } = await input.read();
      if (done) {
        throw new ParcelError("no answer: the input ended");
      }

      buffer += decoder.decode(value, { stream: true });
    }
  };

  const echo = (on: boolean): unknown => Bun.spawnSync(["stty", on ? "echo" : "-echo"], { stdin: "inherit" });

  return {
    ...asking(line, (text) => console.log(text)),
    secret: async (question) => {
      echo(false);
      try {
        return await line(`\n${question}\n> `);
      } finally {
        echo(true);
        process.stdout.write("\n");
      }
    },
    passwords: true,
  };
}
