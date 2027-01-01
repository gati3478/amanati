// gmail-ask.ts — what the scripts ask of the user's Gmail through the session's own Gmail tools, which
// no script can call. A script leaves the calls it needs in the cache (a job) and stops, naming them;
// the session makes them; the plugin's hook (keep-answer.ts) puts each answer beside them, so no mail
// enters the conversation; and the script, run again, reads the answers and goes on. Nothing counts
// the steps: each run works out what it needs from what is kept, so a call left out is asked for again.
// A job is one session's, its answers hold no mail but one being saved as an invoice, and it goes
// when its command ends. One never finished goes an hour after it began, by whatever sweeps next.

import { readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureCacheDir } from "../core/cache.ts";
import { cacheDir } from "../core/dirs.ts";
import { ParcelError } from "../core/errors.ts";
import { writeOwnerOnly } from "../core/files.ts";
import { type Call, type Head, isReadWhole, isWhole, keyOf, type Mail, nextPage, pdfCall, type Thread } from "./gmail-read.ts";

type Env = Record<string, string | undefined>;

const FOLDER = "gmail";
const ASKED = "asked.json";
const ANSWER = /^[0-9a-f]{64}\.json$/;
const SESSION = /^[\w-]{1,64}$/;
const JOB_LIFE_MS = 60 * 60_000;
// A month of a busy mailbox is under ten pages of fifty threads; each page is a call the session makes.
export const GMAIL_MAX_PAGES = 40;

// What is kept of an answer: a body only as the order ids it names, a mail whole only for an invoice.
export type Kept =
  | { kind: "listing"; account: string | null; threads: Thread[]; next: string | null }
  | { kind: "thread"; heads: Head[] }
  | { kind: "orders"; ids: string[] }
  | { kind: "mail"; mail: Mail }
  | { kind: "file"; path: string }
  | { kind: "failed"; why: string };
// `connection`: the set of Gmail tools that gave it. A user may have connected more than one Gmail.
// `named`: it says itself that it is the job's own account's; an empty listing or a failure says nothing.
type Answer = Kept & { connection: string; named: boolean };
type KeptAs<K extends Kept["kind"]> = Extract<Kept, { kind: K }>;

// `user`: whose Gmail is to answer. `command`: what the session runs next. `without`: what to do in a
// session that has no Gmail tools for that address. `withPdf`: a mail's first PDF is wanted with it.
export type Job = { dir: string; user: string; command: string; without: string; withPdf: boolean };
// `owed`: the keys of the calls that had no answer as it stopped.
type Asked = Omit<Job, "dir"> & { at: number; calls: Call[]; owed: string[] };

// Only Claude Code runs the hook that keeps the answers.
export const inClaudeCode = (env: Env = process.env): boolean => env.CLAUDECODE === "1";

// The jobs of the session this runs in, a script or its hook: both are told its id.
function sessionDir(env: Env = process.env): string {
  const id = env.CLAUDE_CODE_SESSION_ID ?? "";
  return join(cacheDir(env), FOLDER, SESSION.test(id) ? id : "session");
}

function askedIn(dir: string): Asked | null {
  try {
    return JSON.parse(readFileSync(join(dir, ASKED), "utf8")) as Asked;
  } catch {
    return null;
  }
}

const isLive = (asked: Asked | null, now: number): asked is Asked => asked !== null && now - asked.at < JOB_LIFE_MS && asked.at <= now;

const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

// Every session's jobs that are over an hour old, gone: a run the user left may hold one mail.
export function sweepJobs(now = Date.now(), env: Env = process.env): void {
  const root = join(cacheDir(env), FOLDER);
  for (const session of namesIn(root).map((name) => join(root, name))) {
    const jobs = namesIn(session).map((name) => join(session, name));
    jobs.filter((dir) => !isLive(askedIn(dir), now)).forEach((dir) => dropJob({ dir }));
    rmEmpty(session);
  }

  rmEmpty(root);
}

// The hook looks no further where no folder of jobs is.
function rmEmpty(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {}
}

const jobDir = (name: string): string => join(sessionDir(), name);

// The session's job `name`, with the answers kept for it, or begun anew where it is over an hour old.
export function jobFor(name: string, of: Omit<Job, "dir" | "withPdf"> & { withPdf?: boolean }, now = Date.now()): Job {
  const job = { withPdf: false, ...of, dir: jobDir(name) };
  const before = askedIn(job.dir);
  if (!isLive(before, now) || before.user !== job.user) {
    dropJob(job);
  }

  // An answer that named no account, from tools that since proved to be another's, is asked for again.
  const mine = connectionsOf(job);
  for (const { path, answer } of mine.size ? answersIn(job) : []) {
    if (!answer.named && !mine.has(answer.connection)) {
      rmSync(path, { force: true });
    }
  }

  return job;
}

export const dropNamed = (name: string): void => dropJob({ dir: jobDir(name) });

export function dropJob({ dir }: Pick<Job, "dir">): void {
  rmSync(dir, { recursive: true, force: true });
  rmEmpty(dirname(dir));
  rmEmpty(dirname(dirname(dir)));
}

// The session's jobs, each with what it asked, for the hook: one too old to be taken up again as well,
// since an answer to it is still no reading for the session.
export type Asking = Job & { calls: Call[]; live: boolean };
export function jobsAsking(now = Date.now(), env: Env = process.env): Asking[] {
  const dir = sessionDir(env);
  return namesIn(dir).flatMap((name) => {
    const asked = askedIn(join(dir, name));
    return asked ? [{ ...asked, dir: join(dir, name), live: isLive(asked, now) }] : [];
  });
}

// When a job's first call was asked for: what its answers show is the mailbox from then on.
export const begunAt = ({ dir }: Pick<Job, "dir">): number | null => askedIn(dir)?.at ?? null;

const answerPath = ({ dir }: Pick<Job, "dir">, call: Call): string => join(dir, `${keyOf(call)}.json`);

export const keep = (job: Pick<Job, "dir">, call: Call, answer: Answer): void =>
  writeOwnerOnly(answerPath(job, call), JSON.stringify(answer));

function answerAt(path: string): Answer | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Answer;
  } catch {
    return null;
  }
}

export const keptOf = (job: Pick<Job, "dir">, call: Call): Answer | null => answerAt(answerPath(job, call));

const answersIn = ({ dir }: Pick<Job, "dir">): { path: string; answer: Answer }[] =>
  namesIn(dir)
    .filter((name) => ANSWER.test(name))
    .map((name) => join(dir, name))
    .flatMap((path) => {
      const answer = answerAt(path);
      return answer ? [{ path, answer }] : [];
    });

// The sets of tools that answered for the job's own address; none until an answer has named it.
export const connectionsOf = (job: Pick<Job, "dir">): Set<string> =>
  new Set(answersIn(job).flatMap(({ answer }) => (answer.named ? [answer.connection] : [])));
export const holdsNothing = (user: string): ParcelError =>
  new ParcelError(`the Gmail that answered holds no mail, so nothing says it is ${user}'s`);

// A file's name is its sender's words: one the session could not pass back letter for letter, or that
// could hide what it says or seem to end, is never put in a call.
const NAME_MAX = 100;
export const isPassable = (filename: string): boolean => filename.length <= NAME_MAX && !/["`\\\p{Cc}\p{Cf}]|[^\S ]/u.test(filename);

// A call and those its answers lead to: a listing's next pages, the PDF a mail carries.
export function chainOf(job: Pick<Job, "dir" | "withPdf">, call: Call): Call[] {
  const chain = [call];
  for (let last = call; chain.length <= GMAIL_MAX_PAGES; ) {
    const kept = keptOf(job, last);
    const pdf = kept?.kind === "mail" && job.withPdf ? kept.mail.pdfs[0] : undefined;
    if (pdf && isWhole(last) && isPassable(pdf.filename)) {
      return [...chain, pdfCall(String(last.input.messageId), pdf)];
    }

    if (kept?.kind !== "listing" || kept.next === null || !isReadWhole(call) || chain.length === GMAIL_MAX_PAGES) {
      break;
    }

    last = nextPage(call, kept.next);
    chain.push(last);
  }

  return chain;
}

// The calls of a job that have no answer yet.
export const unanswered = (job: Pick<Job, "dir" | "withPdf">, calls: readonly Call[]): Call[] =>
  calls.flatMap((c) => chainOf(job, c)).filter((c) => keptOf(job, c) === null);

// An answer of the kind its call gives. One that failed is an error, in the words Gmail failed it with.
export function answerOf<K extends Kept["kind"]>(job: Pick<Job, "dir">, call: Call, kind: K): KeptAs<K> {
  const kept: Kept | null = keptOf(job, call);
  if (kept?.kind === "failed") {
    throw new ParcelError(`Gmail answered: ${kept.why}`);
  }

  if (kept?.kind !== kind) {
    throw new ParcelError(`no answer of Gmail's is kept for ${call.tool}`);
  }

  return kept as KeptAs<K>;
}

// The stop of a script that waits on the session's calls: what to call, and what to run then.
export class Owed extends ParcelError {}

const inputText = (call: Call): string => `${call.tool} ${JSON.stringify(call.input)}`;

// The calls as the session is told them: bodies, of which a first search asks dozens, as one line of ids.
function listed(calls: readonly Call[]): string[] {
  const isBody = (c: Call): boolean => c.tool === "get_message" && Object.keys(c.input).length === 1;
  const bodies = calls.filter(isBody).map((c) => String(c.input.messageId));
  return [
    ...calls.filter((c) => !isBody(c)).map(inputText),
    ...(bodies.length > 1
      ? [`get_message {"messageId": "<id>"}, a call for each of these ${bodies.length} ids, several at a time: ${bodies.join(" ")}`]
      : bodies.map((messageId) => inputText({ tool: "get_message", input: { messageId } }))),
  ];
}

const andThen = (job: Pick<Job, "command">): string => `run \`${job.command}\` again`;

// What the session is told once an answer is kept: the one call that follows it, or how many of the
// list are left, or what to run.
export function nextStep(job: Job & { calls: readonly Call[] }, answered: Call): string {
  const left = unanswered(job, job.calls);
  const follows = job.calls
    .map((c) => chainOf(job, c))
    .find((chain) => chain.some((c) => keyOf(c) === keyOf(answered)))
    ?.find((c) => keptOf(job, c) === null);
  if (follows) {
    return `It goes on. Now call ${inputText(follows)}`;
  }

  return left.length
    ? `${left.length} of the calls asked for ${left.length === 1 ? "is" : "are"} left.`
    : `That was the last call: ${andThen(job)}.`;
}

// Leaves `calls` for the hook and stops, where any has no answer yet; else returns.
export function ask(job: Job, calls: Call[], now = Date.now()): void {
  const owed = unanswered(job, calls);
  if (!owed.length) {
    return;
  }

  const { dir, ...of } = job;
  const before = askedIn(dir);
  const keys = owed.map(keyOf);
  ensureCacheDir();
  writeOwnerOnly(join(dir, ASKED), JSON.stringify({ ...of, at: before?.at ?? now, calls, owed: keys } satisfies Asked));
  const silent = before?.owed.every((key) => keys.includes(key))
    ? `\n\nNo answer was kept since this was last asked: no call was made, or not as it is written above, or with another account's tools. Only if these very calls, made with ${job.user}'s tools, showed their whole answers does the plugin's hook not run in this session: it is loaded as a session starts, so after an install or an update the user starts a new one.`
    : "";
  throw new Owed(
    `${job.user}'s Gmail is asked through this session's own Gmail tools, which a script cannot call. Call ${owed.length === 1 ? "this" : "each of these"}, with the tools whose description names ${job.user} as their account, then ${andThen(job)}. The plugin keeps each answer for the script and shows one line in its place, which says what follows.\n\n${listed(
      owed,
    )
      .map((l) => `  ${l}`)
      .join("\n")}\n\n${job.without}${silent}`,
  );
}

// A word of a command as a shell reads it back.
const PLAIN_WORD = /^[\w@%+=:,./-]+$/;
export const commandLine = (words: readonly string[]): string =>
  words.map((w) => (PLAIN_WORD.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`)).join(" ");
