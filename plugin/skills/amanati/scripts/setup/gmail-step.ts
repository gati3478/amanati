// gmail-step.ts — adding a mailbox read through the Gmail the user connected to their Claude account,
// by the session's own Gmail tools: tried first for an address whose mail is Gmail's, and offered only
// once it answered for that address. Where there is none, the mailbox goes on over IMAP unasked.

import { ParcelError } from "../core/errors.ts";
import { GMAIL_TOOLS, type Mailbox, overImap, throughGmail } from "../core/profile.ts";
import { append, table } from "../core/profile-text.ts";
import { answerOf, ask, dropJob, dropNamed, holdsNothing, inClaudeCode, type Job, jobFor } from "../mail/gmail-ask.ts";
import { sameAddress, TRIAL } from "../mail/gmail-read.ts";
import { GMAIL_PROGRAMS } from "./checks.ts";
import { type Draft, said, save, slug, YES, YES_OR_NO, yes, yn } from "./draft.ts";
import { installWithBrowser } from "./install-step.ts";
import type { Io } from "./setup-io.ts";
import { mailboxName } from "./setup-mail.ts";

// The flag of its one question.
export const GMAIL = "gmail";
// What a mailbox over IMAP is asked, which this one has no use for.
const IMAP_ONLY = ["login", "imap"];

export const question = (address: string): string =>
  yn(
    `The Gmail of ${address} is connected to this Claude account. Read its order mail through that?`,
    "Either way it lists the month's mail and reads what looks like an order.",
    "no app password; searches use your Claude plan",
    "needs an app password; quicker, can archive arrived orders' mail",
  );

// A mailbox the profile has already, in either kind, is refused.
export const refuseTwin = (address: string, twin: Mailbox | undefined): void => {
  if (twin) {
    const archive = overImap(twin) ? `\`setup.ts set mailboxes.${twin.name}.archive y\` has its received mail archived, ` : "";
    throw new ParcelError(
      `${address} is in the profile, as mailbox ${twin.name}: ${archive}\`setup.ts remove mailbox ${twin.name}\` takes it out`,
    );
  }
};

// Whether the session's Gmail answers for `address`: the first run stops to ask it, the next finds the
// answer. `command`: this command as it was given, but for its --gmail.
function tryGmail(job: Job, address: string, command: string): void {
  ask(job, [TRIAL]);
  try {
    if (answerOf(job, TRIAL, "listing").account === null) {
      throw holdsNothing(address);
    }
  } catch (e) {
    dropJob(job);
    throw e instanceof ParcelError
      ? new ParcelError(`${e.message}. Run this again to ask once more; \`${command} --${GMAIL} n\` goes on over IMAP`)
      : e;
  }
}

// True once the mailbox is in the profile, false where it goes on over IMAP. `isGoogles`: whether the
// address's mail is Gmail's.
export async function throughSession(
  io: Io,
  d: Draft,
  { address, domain, command }: { address: string; domain: string; command: string },
  isGoogles: () => Promise<boolean>,
): Promise<boolean> {
  const given = io.given(GMAIL);
  if (given !== undefined && !YES_OR_NO.test(given)) {
    throw new ParcelError(`--${GMAIL} takes y or n, not ${given}`);
  }

  const same = d.profile!.mailboxes.find((m) => sameAddress(m.user, address));
  refuseTwin(address, same && throughGmail(same) ? same : undefined);

  const chosen = given !== undefined && YES.test(given);
  const name = `setup-${slug(address)}`;
  const ofImap = IMAP_ONLY.filter((flag) => io.given(flag) !== undefined);
  if (!chosen && (given !== undefined || ofImap.length || !inClaudeCode(d.env) || !(await isGoogles()))) {
    dropNamed(name);
    return false;
  }

  if (!inClaudeCode(d.env)) {
    throw new ParcelError(`only a Claude Code session has the Gmail connected to a Claude account: leave --${GMAIL} out`);
  }

  const off = [...ofImap, ...(YES.test(io.given("archive") ?? "") ? ["archive"] : [])];
  if (chosen && off.length) {
    throw new ParcelError(
      `a mailbox read through the session's Gmail tools takes no ${off.map((f) => `--${f}`).join(", no ")}: leave it out, or give --${GMAIL} n`,
    );
  }

  refuseTwin(address, same);
  const job = jobFor(name, {
    user: address,
    command: chosen ? `${command} --${GMAIL} y` : command,
    without: `With no Gmail tools for ${address} in this session, make no call: run \`${command} --${GMAIL} n\`, which goes on over IMAP.`,
  });
  tryGmail(job, address, command);
  if (!(await yes(io, GMAIL, question(address)))) {
    dropJob(job);
    return false;
  }

  await installWithBrowser(io, d, GMAIL_PROGRAMS);
  const box = mailboxName(
    domain,
    d.profile!.mailboxes.map((m) => m.name),
  );
  save(d, (text) => append(text, table("[[mailboxes]]", { name: box, through: GMAIL_TOOLS, user: address })));
  said(io, { state: "ok", name: box, fact: `the Gmail of ${address} answers through this session` });
  dropJob(job);
  return true;
}
