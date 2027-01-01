// A Claude Code session with the Gmail a user connected, as far as the scripts can tell: a made-up
// mailbox behind the four Gmail tools, and a model that does what it is told, word for word. It makes
// the calls a script's stop lists, puts each answer through the plugin's own hook command, goes on as
// the line shown in its place says, and runs the command that line names. Answers in the forms seen
// 01-01-2027; every mail, id and address here is invented.

import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeBin, PLUGIN_ROOT, type Ran, runScript } from "./harness.ts";

export type FakeMail = {
  id: string;
  thread?: string;
  date: string;
  from: string;
  name?: string;
  subject: string;
  text?: string;
  html?: string;
  files?: { filename: string; mimeType: string; bytes: string }[];
  gone?: boolean; // listed, and refused when asked for
};
// `down`: its every call is refused.
export type Connection = { server: string; address: string; mails: FakeMail[]; down?: boolean };

export const SERVER = "mcp__claude_ai_Gmail__";
export const SESSION = "5e551011-0000-4000-8000-000000000001";
const SHOWN = 5; // the messages of a thread a listing shows
const LONG = 100_000; // an answer past this comes as the path it was saved to
const TOKENS = 10n ** 19n; // page tokens are twenty digits

const threadOf = (m: FakeMail): string => m.thread ?? m.id;
const viewUrl = (c: Connection, id: string): string =>
  `https://mail.google.com/mail/?authuser=${c.address}#all/thread-f:${BigInt(`0x${id}`)}|msg-f:${BigInt(`0x${id}`)}`;

const header = (c: Connection, m: FakeMail): Record<string, unknown> => ({
  id: m.id,
  threadId: threadOf(m),
  date: m.date,
  internalDate: String(Date.parse(m.date)),
  sender: m.from,
  addressDisplayNames: m.name ? [{ emailAddress: m.from, displayName: m.name }] : [],
  toRecipients: [c.address],
  labelIds: ["INBOX"],
  subject: m.subject,
  snippet: `SNIPPET ${m.subject}`,
  sizeEstimate: 1000,
  viewUrl: viewUrl(c, m.id),
});

class Refusal extends Error {}

// What a call of a tool answers; a Refusal is an error of the tool's.
function answer(c: Connection, tool: string, input: Record<string, unknown>, files: string): unknown {
  if (c.down) {
    throw new Refusal("The service is unavailable.");
  }

  if (tool === "search_threads") {
    const { query = "", pageSize = 20, pageToken = "" } = input as { query?: string; pageSize?: number; pageToken?: string };
    const after = /after:(\d+)\/(\d+)\/(\d+)/.exec(query);
    // Gmail's day starts by the Pacific clock.
    const from = after ? Date.parse(`${after.slice(1).join("-")}T08:00:00Z`) : Number.NEGATIVE_INFINITY;
    const words = [...query.matchAll(/"([^"]+)"/g)].map((w) => w[1]!);
    const hits = c.mails.filter(
      (m) =>
        Date.parse(m.date) >= from &&
        (!words.length || words.some((w) => new RegExp(`(^|[^\\w])${w}($|[^\\w])`).test(`${m.subject}\n${m.text ?? ""}\n${m.html ?? ""}`))),
    );
    const threads = [...new Set(hits.map(threadOf))];
    const at = pageToken ? Number(BigInt(pageToken) - TOKENS) : 0;
    const page = threads.slice(at, at + pageSize);
    return {
      ...(page.length
        ? {
            resultCountEstimate: String(threads.length),
            threads: page.map((id) => {
              const all = c.mails.filter((m) => threadOf(m) === id);
              return { id, messageCount: all.length, viewUrl: viewUrl(c, id), messages: all.slice(0, SHOWN).map((m) => header(c, m)) };
            }),
          }
        : {}),
      ...(at + pageSize < threads.length ? { nextPageToken: String(TOKENS + BigInt(at + pageSize)) } : {}),
    };
  }

  if (tool === "get_thread") {
    const messages = c.mails.filter((m) => threadOf(m) === input.threadId);
    if (messages.every((m) => m.gone)) {
      throw new Refusal("Requested entity was not found.");
    }

    return { id: input.threadId, viewUrl: viewUrl(c, String(input.threadId)), messages: messages.map((m) => header(c, m)) };
  }

  const m = c.mails.find((x) => x.id === input.messageId && !x.gone);
  if (!m) {
    throw new Refusal("Requested entity was not found.");
  }

  if (tool === "get_message") {
    return {
      ...header(c, m),
      plaintextBody: m.text ?? "",
      ...(input.messageFormat === "FULL_CONTENT" && m.html ? { htmlBody: m.html } : {}),
      ...(m.files
        ? {
            attachmentIds: m.files.map((_, i) => `a${i}`),
            attachments: m.files.map((f, i) => ({ id: `a${i}`, partId: String(i), filename: f.filename, mimeType: f.mimeType })),
          }
        : {}),
    };
  }

  const file = m.files?.find((f) => f.filename === input.filename);
  if (!file) {
    throw new Refusal("No such attachment.");
  }

  const path = join(files, `mcp-claude_ai_Gmail-blob-1798831945421-${m.id.slice(-6)}.pdf`);
  writeFileSync(path, file.bytes);
  return [
    { type: "text", text: `Attachment 1 of this email's attachments: "${file.filename}" (${file.mimeType}, ${file.bytes.length} bytes).` },
    {
      type: "text",
      text: `[Resource from claude.ai Gmail at gmail-attachment://${m.id}/1] Binary content (${file.mimeType}, ${file.bytes.length} bytes) saved to ${path}`,
    },
  ];
}

export type Call = { tool: string; input: Record<string, unknown> };
export type Session = {
  dir: string;
  env: Record<string, string>;
  gmails: Connection[];
  calls: (Call & { server: string })[];
  shown: string[]; // what the model saw of each call
  stops: string[]; // what each run that waited said
};

// A session in the world of `env`, whose PATH is a folder of the test's own.
export function session(env: Record<string, string>, gmails: Connection[]): Session {
  const dir = env.HOME!;
  fakeBin(env.PATH!, "bun", `exec ${process.execPath} "$@"`);
  symlinkSync("/bin/sh", join(env.PATH!, "sh"));
  mkdirSync(join(dir, "session", "tool-results"), { recursive: true });
  return { dir, env: { ...env, CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: SESSION }, gmails, calls: [], shown: [], stops: [] };
}

const HOOKS = JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks", "hooks.json"), "utf8")).hooks as Record<
  string,
  { matcher: string; hooks: { command: string }[] }[]
>;

// One call as Claude Code makes it: the tool, then the hook that matches it; what the model then sees.
export function call(s: Session, { tool, input }: Call, server = SERVER): string {
  s.calls.push({ tool, input, server });
  const files = join(s.dir, "session", "tool-results");
  const c = s.gmails.find((g) => g.server === server)!;
  let response: unknown;
  let error: string | null = null;
  try {
    response = answer(c, tool, input, files);
  } catch (e) {
    if (!(e instanceof Refusal)) {
      throw e;
    }

    error = e.message;
  }

  const plain = typeof response === "string" || Array.isArray(response) ? response : JSON.stringify(response);
  if (typeof plain === "string" && plain.length > LONG) {
    const path = join(files, `mcp-claude_ai_Gmail-${tool}-${s.calls.length}.txt`);
    writeFileSync(path, plain);
    response = `Error: result (${plain.length.toLocaleString("en-US")} characters) exceeds maximum allowed tokens. Output has been saved to ${path}.\nFormat: JSON with schema: {…}\n- For targeted queries: use jq on ${path} directly.`;
  } else {
    response = plain;
  }

  const event = error === null ? "PostToolUse" : "PostToolUseFailure";
  const name = `${server}${tool}`;
  const hook = HOOKS[event]?.find((h) => new RegExp(`^(${h.matcher})$`).test(name));
  const said = hook
    ? Bun.spawnSync(["/bin/sh", "-c", hook.hooks[0]!.command], {
        env: { ...s.env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT },
        stdin: new TextEncoder().encode(
          JSON.stringify({
            hook_event_name: event,
            session_id: SESSION,
            tool_name: name,
            tool_input: input,
            ...(error === null ? { tool_response: response } : { error }),
          }),
        ),
      })
    : null;
  if (said && (said.exitCode !== 0 || said.stderr.length)) {
    throw new Error(`the hook failed: ${said.stderr.toString()}`);
  }

  const out = said?.stdout.length ? JSON.parse(said.stdout.toString()).hookSpecificOutput : null;
  const shown = error === null ? (out?.updatedToolOutput ?? textOf(response)) : [error, out?.additionalContext].filter(Boolean).join("\n");
  s.shown.push(shown);
  return shown;
}

const textOf = (response: unknown): string =>
  Array.isArray(response) ? response.map((r: { text: string }) => r.text).join("\n") : String(response);

const LISTED = /^ {2}(search_threads|get_thread|get_message|download_gmail_attachment) (\{.*\})$/;
const LISTED_IDS = /^ {2}get_message \{"messageId": "<id>"\}, a call for each of these (\d+) ids, several at a time: (.*)$/;
const GOES_ON = /Now call (\w+) (\{.*\})$/;
const RUN = /run `([^`]+)` again/;

// The calls a stop lists.
export const asked = (stop: string): Call[] =>
  stop.split("\n").flatMap((line): Call[] => {
    const one = LISTED.exec(line);
    const ids = LISTED_IDS.exec(line)?.[2]?.split(" ");
    return one
      ? [{ tool: one[1]!, input: JSON.parse(one[2]!) }]
      : (ids ?? []).map((messageId) => ({ tool: "get_message", input: { messageId } }));
  });

// The words of a command as a shell reads them.
export function wordsOf(command: string): string[] {
  const split = Bun.spawnSync(["/bin/sh", "-c", `for w in ${command}; do printf '%s\\0' "$w"; done`]);
  return split.stdout.toString().split("\0").slice(0, -1);
}

const ROUNDS = 12;

// Runs `command` as the model does, through every stop, to the run that waits on nothing. `server`:
// the tools it takes for a call.
export async function drive(s: Session, command: string[], server: (c: Call) => string = () => SERVER): Promise<Ran> {
  let next = command;
  for (let round = 0; round < ROUNDS; round++) {
    const [script, ...args] = next;
    const ran = await runScript(script!, args, s.env);
    const calls = asked(ran.err);
    if (!calls.length) {
      return ran;
    }

    s.stops.push(ran.err);
    let again = RUN.exec(ran.err)?.[1];
    for (const first of calls) {
      let goesOn: Call | null = first;
      while (goesOn) {
        const shown = call(s, goesOn, server(goesOn));
        again = RUN.exec(shown)?.[1] ?? again;
        const more = GOES_ON.exec(shown);
        goesOn = more ? { tool: more[1]!, input: JSON.parse(more[2]!) } : null;
      }
    }

    next = wordsOf(again!);
  }

  throw new Error(`still asking after ${ROUNDS} rounds: ${s.stops.at(-1)}`);
}

// The folder of the one job the session has.
export function jobDir(s: Session): string {
  const jobs = join(s.dir, ".cache", "amanati", "gmail", SESSION);
  const [only, ...rest] = readdirSync(jobs);
  if (!only || rest.length) {
    throw new Error(`${rest.length + (only ? 1 : 0)} jobs in ${jobs}, not one`);
  }

  return join(jobs, only);
}

// Whether a job of any session is still in the cache.
export const jobsLeft = (s: Session): boolean => existsSync(join(s.dir, ".cache", "amanati", "gmail"));
