#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// setup.ts — the profile, made a part at a time by named commands. Each answer comes under a flag
// named after its question, so a harness puts the questions to the user itself (setup-io.ts). A
// command lacking answers stops and states every question it can already know; one with them
// proves each with the check doctor runs, then writes its part once, whole. A profile that exists
// is added to, never rewritten. A password is never an answer: each login is stored in the
// password manager's own app and named here.
//
//   setup.ts show                              the profile, a line a part
//   setup.ts install                           every program the profile's parts run, missing:
//                                              one command on one yes where no sudo is needed
//   setup.ts add forwarder [<id>] --<answer> <value> …
//                                              a forwarder. The first begins the profile, read
//                                              through the password manager found installed
//   setup.ts add secrets|mailbox <address>|amazon|<add-on> --<answer> <value> …
//                                              Amazon, with no browser named, gets one of its own:
//                                              the first found, or --browser <path>'s
//   setup.ts set <key> <value>                 one answer in place: declare.shipping, dashboard.url,
//                                              a forwarder's login or ruling (proven by a sign-in),
//                                              amazon.login, mailboxes.<name>.archive
//   setup.ts remove forwarder|mailbox <name>   its table taken out
//   --vault <name>: the vault a token is made on (default "Amanati"); its agent and keyring item
//                                              take the name in lower case with hyphens. On a
//                                              profile that has a token the vault is the one the
//                                              token reads, and --vault only picks among several

import { runMain } from "./core/cli.ts";
import { named } from "./setup/named.ts";

if (import.meta.main) {
  await runMain("setup", async () => {
    process.exitCode = await named(process.argv.slice(2), process.env);
  });
}
