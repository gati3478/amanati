#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// keep-answer.ts — Claude Code's hook after a Gmail tool (hooks/gmail.sh): an answer a script asked for
// (gmail-ask.ts) goes to that script's job, and the session sees one line in its place, with what comes
// next. A body is kept as the order ids it names, read here, so its text goes nowhere. Any other use
// of Gmail passes as it is, and so does everything where this fails: the script then asks again.

import { readFileSync } from "node:fs";
import { ParcelError } from "../core/errors.ts";
import { isObject } from "../core/order.ts";
import { plain } from "../core/plain.ts";
import { type Asking, chainOf, connectionsOf, jobsAsking, keep, type Kept, keptOf, nextStep } from "./gmail-ask.ts";
import {
  type Call,
  downloadedTo,
  emlOf,
  isWhole,
  keyOf,
  listingIn,
  longAnswerAt,
  mailIn,
  sameAddress,
  threadIn,
  type Tool,
  TOOLS,
} from "./gmail-read.ts";
import { parseBody } from "./mail-bodies.ts";

const WHY_MAX = 200;

// A tool's answer as its text: a string, or a list of text items.
const textOf = (answer: unknown): string =>
  typeof answer === "string"
    ? answer
    : Array.isArray(answer)
      ? answer.map((item) => (isObject(item) && typeof item.text === "string" ? item.text : "")).join("\n")
      : JSON.stringify(answer ?? null);

function jsonOf(answer: string): Record<string, unknown> {
  const at = longAnswerAt(answer);
  const json: unknown = JSON.parse(at === null ? answer : readFileSync(at, "utf8"));
  if (!isObject(json)) {
    throw new ParcelError("Gmail answered in a form this version does not read");
  }

  return json;
}

// What is kept of the answer to `call`, and whose Gmail gave it, where the answer says.
function read(call: Call, answer: string): { account: string | null; kept: Kept } {
  if (call.tool === "download_gmail_attachment") {
    const path = downloadedTo(answer);
    return { account: null, kept: path === null ? { kind: "failed", why: plain(answer, WHY_MAX) } : { kind: "file", path } };
  }

  const json = jsonOf(answer);
  if (call.tool === "search_threads") {
    const listing = listingIn(json);
    return { account: listing.account, kept: { kind: "listing", ...listing } };
  }

  if (call.tool === "get_thread") {
    const { account, heads } = threadIn(json);
    return { account, kept: { kind: "thread", heads } };
  }

  const { account, mail } = mailIn(json);
  return { account, kept: isWhole(call) ? { kind: "mail", mail } : { kind: "orders", ids: parseBody(emlOf(mail), mail.from) } };
}

function readOrFail(call: Call, answer: string): ReturnType<typeof read> {
  try {
    return read(call, answer);
  } catch (e) {
    const why = e instanceof ParcelError ? e.message : "its answer could not be read";
    return { account: null, kept: { kind: "failed", why } };
  }
}

type Event = { hook_event_name?: string; tool_name?: string; tool_input?: unknown; tool_response?: unknown; error?: unknown };

const callOf = (job: Asking, key: string): Call | undefined => job.calls.flatMap((c) => chainOf(job, c)).find((c) => keyOf(c) === key);

// Which of the jobs that asked for a call its answer is for: two mailboxes searched at once ask the
// same, as do two searches of one. An answer that says whose Gmail it is goes to that address's jobs.
// One that says nothing (a failure, an empty listing) goes to the jobs these tools have answered for;
// failing those, to one address's jobs that no tools have answered for, one without this answer first.
function jobsOf(asking: readonly Asking[], key: string, account: string | null, connection: string): Asking[] {
  if (account !== null) {
    return asking.filter((job) => sameAddress(account, job.user));
  }

  const known = asking.filter((job) => connectionsOf(job).has(connection));
  const open = asking.filter((job) => !connectionsOf(job).size);
  const first = open.find((job) => keptOf(job, callOf(job, key)!) === null) ?? open[0];
  return known.length ? known : open.filter((job) => job.user === first?.user);
}

// What the hook prints for one call of a Gmail tool; null where no script asked for it.
export function answered(event: Event, jobs: Asking[]): object | null {
  const tool = TOOLS.find((t): t is Tool => event.tool_name?.endsWith(`__${t}`) === true);
  if (!tool || !isObject(event.tool_input)) {
    return null;
  }

  const key = keyOf({ tool, input: event.tool_input });
  const all = jobs.filter((job) => callOf(job, key) !== undefined);
  const asking = all.filter((job) => job.live);
  const failed = event.hook_event_name === "PostToolUseFailure";
  const [first] = asking;
  if (!first) {
    return all[0] ? shown(failed, TOO_LATE, `Run \`${all[0].command}\` again, which asks anew.`) : null;
  }

  const connection = event.tool_name!.slice(0, -tool.length);
  const { account, kept } = failed
    ? { account: null, kept: { kind: "failed", why: plain(textOf(event.error), WHY_MAX) } satisfies Kept }
    : readOrFail(callOf(first, key)!, textOf(event.tool_response));
  const own = jobsOf(asking, key, account, connection);
  own.forEach((job) => keep(job, callOf(job, key)!, { ...kept, connection, named: account !== null }));
  if (own[0]) {
    return shown(failed, failed ? NOTED : KEPT, nextStep(own[0], callOf(own[0], key)!));
  }

  const owing = asking.find((job) => keptOf(job, callOf(job, key)!) === null) ?? first;
  return shown(
    failed,
    ANOTHERS,
    `Make the same call with the ones whose description names ${owing.user} as their account. ${owing.without}`,
  );
}

const KEPT = "Kept for the amanati script that asked for it, so there is nothing to read here.";
const NOTED = "It took note of the failure, so do not repeat it.";
const ANOTHERS = "Not kept. These Gmail tools are another account's.";
const TOO_LATE = "Not kept. It was asked for over an hour ago.";

// The line in the answer's place. A call that failed shows its own error: a line can only be added to it.
const shown = (failed: boolean, what: string, next: string): object =>
  failed
    ? {
        hookSpecificOutput: {
          hookEventName: "PostToolUseFailure",
          additionalContext: `An amanati script asked for this call. ${what} ${next}`,
        },
      }
    : { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: `${what} ${next}` } };

if (import.meta.main) {
  const jobs = jobsAsking();
  const said = jobs.length ? answered((await Bun.stdin.json()) as Event, jobs) : null;
  if (said) {
    console.log(JSON.stringify(said));
  }
}
