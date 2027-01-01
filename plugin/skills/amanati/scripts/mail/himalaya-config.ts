// himalaya-config.ts — himalaya's own config for the profile's mailboxes: each one's server, login and
// the command that reads its password, never the password itself.

import { join } from "node:path";
import { PROFILE_ENV, SKILL_DIR } from "../core/dirs.ts";
import { BUN_FLAGS } from "../core/launch.ts";
import { overImap, type Profile } from "../core/profile.ts";

// The script himalaya runs for a mailbox's password: the guarded read, by the mailbox's name.
const PASSWORD_SCRIPT = join(SKILL_DIR, "scripts", "secret.ts");

// himalaya's own config for the profile's mailboxes. JSON strings are valid TOML basic strings,
// so every value goes through JSON.stringify; the password is a command, never the secret, and
// the command names no item: secret.ts finds the mailbox's in the profile, or in the one at
// `onlyAt`, where a mailbox being added is and the user's own profile lacks it.
export function himalayaConfig(p: Profile, onlyAt?: string): string {
  const q = JSON.stringify;
  const at = onlyAt === undefined ? [] : ["/usr/bin/env", `${PROFILE_ENV}=${onlyAt}`];

  const accounts = p.mailboxes
    .filter(overImap)
    .map((m) =>
      [
        `[accounts.${m.name}]`,
        `imap.server = ${q(m.imap)}`,
        ...(m.starttls ? ["imap.starttls = true"] : []),
        ...(m.cert ? [`imap.tls.cert = ${q(m.cert)}`] : []),
        `imap.sasl.plain.username = ${q(m.user)}`,
        `imap.sasl.plain.password.command = [${[...at, process.execPath, ...BUN_FLAGS, PASSWORD_SCRIPT, "password", m.name].map((a) => q(a)).join(", ")}]`,
      ].join("\n"),
    )
    .join("\n\n");
  return `${accounts}\n`;
}
