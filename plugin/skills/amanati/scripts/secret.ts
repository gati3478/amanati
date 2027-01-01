#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// secret.ts — a mailbox's password, for the mail client alone: himalaya's config names this script
// as each mailbox's password command (profile.ts), so the password it signs in with comes from the
// one guarded read (secrets.ts) and from no command line of a manager's own.
//
//   secret.ts password <mailbox>   the password of the profile's mailbox of that name, on stdout
//
// A locked manager is said on a line of its own first (LOCKED_MARK), which the mail driver reads
// out of himalaya's failure.

import { parseArgs, runMain, type Shape } from "./core/cli.ts";
import { CredentialError, LOCKED_MARK } from "./managers/credentials.ts";
import { ParcelError } from "./core/errors.ts";
import { loadProfile, overImap } from "./core/profile.ts";
import { credentialSource, readSecret } from "./managers/secrets.ts";

const USAGE: Record<string, Shape> = { password: { args: ["mailbox"], flags: [] } };

async function main(): Promise<void> {
  const { pos } = parseArgs(USAGE, process.argv.slice(2), import.meta.path);
  const profile = await loadProfile(process.env);
  const mailbox = profile.mailboxes.find((m) => m.name === pos[0]);
  if (!mailbox) {
    throw new ParcelError(`${pos[0]} is no mailbox of the profile: ${profile.mailboxes.map((m) => m.name).join(", ")}`);
  }

  if (!overImap(mailbox)) {
    throw new ParcelError(`mailbox ${mailbox.name} has no password: it is read through the session's own Gmail tools`);
  }

  try {
    const source = credentialSource(profile.secrets, mailbox.password, { mailbox: mailbox.user });
    process.stdout.write(`${await readSecret(source, "password", "mail")}\n`);
  } catch (e) {
    if (e instanceof CredentialError && e.state === "locked") {
      console.error(LOCKED_MARK);
    }

    throw e;
  }
}

if (import.meta.main) {
  await runMain("secret", main);
}
