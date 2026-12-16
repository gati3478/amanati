// token-vault.ts — which vault an access token's session reads, on a real `pass-cli`: what the
// session's own vault listing holds, and what a listing of logins answers for a vault it reads and
// for one it does not. The stand-ins answer for any vault name, so setup's choice of the vault a
// login is looked up in is seen failing only here.
// Not a test the check runs: it is run by hand, by the maintainer and never an agent, in the
// profile's own token session. It reads no item and prints counts, key names and pass-cli's own
// refusals: never a vault's name the user gave, a title or a value.
//
//   bun tests/live/token-vault.ts [a vault the token is not granted]

import { PASS_CLI, tokenEnv, VAULT_LIST, vaultNames } from "../../plugin/skills/amanati/scripts/managers/manager-proton-pass.ts";
import { PROVIDERS } from "../../plugin/skills/amanati/scripts/managers/managers.ts";
import { run } from "../../plugin/skills/amanati/scripts/core/proc.ts";
import { loadProfile } from "../../plugin/skills/amanati/scripts/core/profile.ts";
import { ensureSignedIn } from "../../plugin/skills/amanati/scripts/managers/secrets.ts";

const SETUP_DEFAULT = "Amanati"; // setup/secrets-step.ts's DEFAULT_VAULT
const MADE_UP = "amanati-check-no-such-vault";

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";
const logins = (vault: string): string[] => [
  PASS_CLI,
  "item",
  "list",
  vault,
  "--filter-type",
  "login",
  "--filter-state",
  "active",
  "--output",
  "json",
];

const profile = await loadProfile(process.env);
const token = profile.secrets.token;
if (profile.secrets.manager !== "proton-pass" || !token) {
  console.error("token-vault: the profile reads Proton Pass through no access token; this check runs in a token's session only");
  process.exit(1);
}

await ensureSignedIn(profile.secrets);
const env = tokenEnv(token);

const listed = await run(VAULT_LIST, { env });
const names = vaultNames(listed.out);
let keys: string[] = [];
try {
  const first = (JSON.parse(listed.out) as { vaults?: Record<string, unknown>[] }).vaults?.[0];
  keys = first ? Object.keys(first).sort() : [];
} catch {
  keys = [];
}
console.log(
  `vault list, the token's session: exit ${listed.code}, ${names.length} vault(s); a vault's keys: ${keys.join(", ") || "none read"}`,
);
console.log(`  setup's default vault is among them: ${names.includes(SETUP_DEFAULT) ? "yes" : "no"}`);

// What setup itself asks (the provider's own two calls): the vaults the token reads, and the
// logins of each: how many, never which.
const provider = PROVIDERS[profile.secrets.manager];
const reads = await provider.tokenVaults!(token);
console.log(
  `  setup's own question, tokenVaults: ${reads.length} vault(s), the same as listed: ${JSON.stringify(reads) === JSON.stringify(names) ? "yes" : "no"}`,
);
for (const [i, name] of reads.entries()) {
  const titles = await provider.listLogins!(name, token).then(
    (t) => `${t.length} login(s)`,
    (e: Error) => `refused: ${e.message.replaceAll(name, "<the vault>")}`,
  );
  console.log(`  setup's own question, listLogins of vault ${i + 1}: ${titles}`);
}

// A vault no account holds, then one the user's own session holds and the token was not granted.
for (const [what, vault] of [
  ["a vault nobody has", MADE_UP],
  ["a vault the token is not granted", process.argv[2] ?? ""],
] as const) {
  if (!vault) {
    console.log(`  item list, ${what}: not asked (name one as the argument)`);
    continue;
  }

  const ran = await run(logins(vault), { env });
  const said = firstLine(ran.err).replaceAll(vault, "<the vault>");
  console.log(
    `  item list, ${what}: exit ${ran.code}, stdout ${ran.out.trim() ? `${ran.out.trim().length} characters` : "empty"}, stderr: ${said || "empty"}`,
  );
}
