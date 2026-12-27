// mail-driver.ts — himalaya, the IMAP client, as the mail commands use it: a session over one
// mailbox for reading its mail, and a call of its own for a move, which must never be asked twice,
// and for setup's one question. Both run on a config profile.ts writes.

import { Buffer } from "node:buffer";
import { LOCKED_MARK } from "../managers/credentials.ts";
import { ParcelError } from "../core/errors.ts";
import { install } from "../setup/machine.ts";
import { headOf } from "./eml.ts";
import { type Envelope, type Page, PAGE_SIZE } from "./mail-search.ts";

// himalaya's config in the cache folder, written from the profile before each run.
export const CONFIG_FILE = "himalaya.toml";

function fail(msg: string): never {
  throw new ParcelError(msg);
}

// The password manager locked: every later call fails the same way until the user unlocks it.
export class PassLocked extends ParcelError {
  constructor() {
    super("the password manager session is locked — unlock it and run again");
  }
}

// How long one answer is waited for, the sign-in and the password's read before it included:
// himalaya itself waits for good on a server that takes the connection and says nothing (3.0.0,
// seen 26-12-2026). The slowest real answer seen took four seconds.
const ANSWER_LIMIT_MS = 60_000;
// Replaces it, for the sealed tests; whoever sets the environment is trusted.
const ANSWER_LIMIT_ENV = "AMANATI_MAIL_LIMIT_MS";
const MS_PER_SECOND = 1000;

export const answerLimitMs = (): number => Number(process.env[ANSWER_LIMIT_ENV] || ANSWER_LIMIT_MS);

// `answer`, or null once the limit is up.
async function inTime<T>(answer: Promise<T>): Promise<T | null> {
  let timer: Timer | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), answerLimitMs());
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

const noAnswer = (): string =>
  `no answer in ${answerLimitMs() / MS_PER_SECOND} s: its mail server is silent, or the password manager waits for you`;

const program = (): string =>
  Bun.which("himalaya", { PATH: process.env.PATH ?? "" }) ?? fail(`himalaya is not installed (${install("himalaya")})`);

// One himalaya call, for what must not be asked twice (a move) and setup's one question of a
// mailbox. A locked password manager, which himalaya meets running a mailbox's password command
// (secret.ts), is named as such. `alsoFine` is an exit code that is no failure for this call.
export async function himalaya(config: string, args: string[], alsoFine?: number): Promise<Uint8Array> {
  const run = Bun.spawn([program(), "-c", config, ...args], { stdout: "pipe", stderr: "pipe" });
  const failed = (why: string): never => fail(`himalaya ${args.slice(0, 4).join(" ")} failed: ${why}`);
  const ran = await inTime(Promise.all([new Response(run.stdout).bytes(), new Response(run.stderr).text(), run.exited]));
  if (ran === null) {
    run.kill();
    return failed(noAnswer());
  }

  const [out, err, code] = ran;
  if (code !== 0 && code !== alsoFine) {
    const printed = new TextDecoder().decode(out);
    const text = err + printed;

    if (text.includes(LOCKED_MARK)) {
      throw new PassLocked();
    }

    failed(refusalIn(answerIn(printed) ?? {})?.message ?? text.trim().split("\n")[0]!);
  }

  return out;
}

// What a session answers a command with: its result, or a refusal. `code` names a refusal himalaya
// knows (a message that is not there). It has none for a connection lost, a sign-in that failed, or
// a server that said no to the one command.
type Answer = {
  envelopes?: Envelope[];
  errors?: { id: string | null }[];
  data?: string;
  error?: string;
  code?: string | null;
  sources?: string[];
};

// The answer a line of JSON is, or null: under --json a call says on standard output why it was
// refused, in the session's own form.
function answerIn(printed: string): Answer | null {
  try {
    return JSON.parse(printed) as Answer | null;
  } catch {
    return null;
  }
}

function refusalIn({ error, sources = [] }: Answer): ParcelError | null {
  if (error === undefined) {
    return null;
  }

  const text = [error, ...sources].join(": ");
  return text.includes(LOCKED_MARK) ? new PassLocked() : new ParcelError(text.split("\n")[0]!);
}

// himalaya's exit code once some of the messages named were done and others not (3.0.0, seen 27-12-2026).
const DONE_IN_PART = 3;
// Its code for a message the folder no longer holds.
const MESSAGE_GONE = "message-not-found";
// How many messages a move moved, and each one it did not: gone from the folder, or `why`. The two
// account for every message named.
export type Moved = { count: number; left: { id: string; gone: boolean; why: string }[] };

// Moves messages between two folders of a mailbox: one that is gone leaves the others to move.
export async function moveMessages(config: string, account: string, from: string, to: string, named: string[]): Promise<Moved> {
  const ids = [...new Set(named)];
  const args = ["-a", account, "message", "move", "--json", "-f", from, "-t", to, ...ids];
  const printed = new TextDecoder().decode(await himalaya(config, args, DONE_IN_PART));
  const said = answerIn(printed) as { count?: unknown; queued?: boolean; errors?: (Answer & { id: string | null })[] } | null;
  const left = (said?.errors ?? []).flatMap((e) =>
    e.id === null ? [] : [{ id: e.id, gone: e.code === MESSAGE_GONE, why: refusalIn(e)?.message ?? "" }],
  );
  // `queued` is a write himalaya has only put off.
  if (typeof said?.count !== "number" || said.queued || said.count + left.length !== ids.length) {
    fail(`himalaya did not say what it moved (${printed.trim().split("\n")[0]}): look in ${account}/${from} before moving again`);
  }

  return { count: said.count, left };
}

// A session reads a command a line, its words quoted as a shell's. A line break in a word would end
// the command early, and every later answer would be another question's.
function quoted(word: string): string {
  if (/\p{Cc}/u.test(word)) {
    fail(`a folder's name or a search holds a control character: ${JSON.stringify(word)}`);
  }

  return `'${word.replaceAll("'", `'\\''`)}'`;
}

async function* linesOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string, undefined> {
  const decoder = new TextDecoder();
  let begun: string[] = [];
  for await (const chunk of stream) {
    const [end, ...next] = decoder.decode(chunk, { stream: true }).split("\n");
    begun.push(end!);
    for (const start of next) {
      yield begun.join("");
      begun = [start];
    }
  }
}

function start(config: string, account: string) {
  const run = Bun.spawn([program(), "-c", config, "-a", account, "--json", "repl"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  return {
    input: run.stdin,
    answers: linesOf(run.stdout),
    said: new Response(run.stderr).text(),
    exited: run.exited,
    kill: () => run.kill(),
  };
}

const newestIn = (folder: string): string[] => ["envelope", "list", "-m", folder, "-s", "1"];

// Damaged messages read one by one for a page of a listing.
const DAMAGED_READ_A_PAGE = 20;

// himalaya kept open on one mailbox. It signs in at the first question and stays signed in, where a
// call of its own for each would sign in, and so read the password, each time: some hundreds in
// a few minutes had Proton Pass refuse every login for ten (26-12-2026). Questions are answered one at a
// time, in the order asked. himalaya is not started before the first.
export class MailboxSession {
  private client: ReturnType<typeof start> | null = null;
  private turn: Promise<unknown> = Promise.resolve();
  private signedIn = false;
  // The last question failed with nothing to say whether the server is still there.
  private inDoubt = false;
  // Why nothing more can be asked.
  private over: ParcelError | null = null;

  constructor(
    private readonly config: string,
    private readonly account: string,
  ) {}

  // One page of a folder's messages that match. One whose listing himalaya cannot read (raw 8-bit
  // bytes in a subject break it) is listed from the message's own headers; `unread` counts those
  // that could not be read either way.
  async search(folder: string, query: string, page: number): Promise<Page> {
    const asked = ["envelope", "search", "-m", folder, "-s", String(PAGE_SIZE), "-p", String(page), query];
    const { envelopes, errors = [] } = await this.ask(asked);
    if (!Array.isArray(envelopes)) {
      throw this.outOfStep("no listing");
    }

    const damaged = new Set(errors.map((e) => e.id));
    const listed: Envelope[] = [];
    let toRead = DAMAGED_READ_A_PAGE;
    for (const row of envelopes) {
      if (!damaged.has(row.id)) {
        listed.push(row);
      } else if (toRead-- > 0) {
        listed.push(...(await this.ownEnvelope(folder, row.id)));
      }
    }

    // A message whose very id was not read has an error and no row.
    const rowless = errors.filter((e) => e.id === null).length;
    return { envelopes: listed, unread: envelopes.length + rowless - listed.length };
  }

  // A damaged message's envelope from its own headers, none when it cannot be read.
  private async ownEnvelope(folder: string, id: string): Promise<Envelope[]> {
    try {
      const own = await this.raw(folder, id);
      return own.length ? [{ id, ...headOf(own) }] : [];
    } catch (e) {
      if (e instanceof ParcelError && !this.over) {
        return [];
      }

      throw e;
    }
  }

  // One message as it was sent.
  async raw(folder: string, id: string): Promise<Uint8Array> {
    const { data } = await this.ask(["message", "read", "-m", folder, "--raw", id]);
    if (typeof data !== "string") {
      throw this.outOfStep("no message");
    }

    return new Uint8Array(Buffer.from(data, "base64"));
  }

  // That the folder is there and can be listed.
  async check(folder: string): Promise<void> {
    await this.ask(newestIn(folder));
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.turn;
    // Killed: left saying what nobody reads, it would never end by itself.
    this.client?.kill();
    await this.client?.exited;
  }

  private ask(args: string[]): Promise<Answer> {
    const answer = this.turn.then(() => this.answer(args));
    this.turn = answer.catch(() => {});
    return answer;
  }

  private async answer(args: string[]): Promise<Answer> {
    // Without a code an error may be the server's no to one question, or the server gone or the
    // sign-in refused, when each question more would only read the password again. The inbox's
    // listing tells: it is about no message, and on the connection the mail is read on, where
    // himalaya's `imap` commands have one of their own.
    const afterDoubt = this.inDoubt;
    if (afterDoubt) {
      this.inDoubt = false;
      const there = await this.exchange(newestIn("INBOX"));
      this.over = there.code ? null : refusalIn(there);
    }

    if (this.over) {
      throw this.over;
    }

    // A server may close a connection it was answering on. himalaya says so once, and signs in again
    // for the next question, so the same one is asked again: reading twice changes nothing.
    const mayHaveClosed = this.signedIn && !afterDoubt;
    let said = await this.exchange(args);
    if (mayHaveClosed && said.error !== undefined && !said.code) {
      said = await this.exchange(args);
    }

    const refused = refusalIn(said);
    if (!refused) {
      return said;
    }

    if (refused instanceof PassLocked) {
      this.over = refused;
    } else {
      this.inDoubt = !said.code;
    }

    throw refused;
  }

  private async exchange(args: string[]): Promise<Answer> {
    const line = args.map(quoted).join(" ");
    this.client ??= start(this.config, this.account);
    try {
      await this.client.input.write(`${line}\n`);
      await this.client.input.flush();
    } catch {
      // himalaya ended: its answers have, too.
    }

    const next = await inTime(this.client.answers.next());
    if (next === null) {
      this.client.kill();
      this.over = new ParcelError(noAnswer());
      throw this.over;
    }

    const { value: said } = next;
    if (said === undefined) {
      const why = ((await inTime(this.client.said)) ?? "").trim().split("\n")[0];
      this.over = new ParcelError(`himalaya stopped${why ? `: ${why}` : ""}`);
      throw this.over;
    }

    try {
      const answer: Answer = JSON.parse(said);
      // After a refusal, or a listing with a damaged message in it, himalaya signs in anew.
      this.signedIn = answer.error === undefined && !answer.errors?.length;
      return answer;
    } catch {
      throw this.outOfStep("no JSON");
    }
  }

  // An answer that is not one to the question: whose the next ones would be cannot be told. `what`
  // never quotes it: it may be a mail.
  private outOfStep(what: string): ParcelError {
    this.over = new ParcelError(`himalaya did not answer as asked for ${this.account}: ${what}`);
    return this.over;
  }
}

// A session for each mailbox named, ended together.
export function sessionsOn(config: string, names: string[]): AsyncDisposable & { of: (name: string) => MailboxSession } {
  const sessions = new Map(names.map((name) => [name, new MailboxSession(config, name)]));
  return {
    of: (name) => sessions.get(name)!,
    [Symbol.asyncDispose]: async () => {
      await Promise.all([...sessions.values()].map((s) => s[Symbol.asyncDispose]()));
    },
  };
}
