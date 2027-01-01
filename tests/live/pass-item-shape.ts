// pass-item-shape.ts — what `pass-cli item view --output json` holds for each item the profile
// names: its keys, each value's type, and verdicts. Never a value: the JSON carries the password.
// Not a test the check runs: it is run by hand, in the access token's session.
//
//   bun tests/live/pass-item-shape.ts          the reads it would make; reads nothing
//   bun tests/live/pass-item-shape.ts --yes    makes them: one logged read an item
//
// A verdict answers yes or no about a value without printing it: whether a string under a key
// named for a url is an http(s) address, whether its host is the site the item is used for, and
// whether a string anywhere in a mailbox's item equals that mailbox's login.

import { type Purpose, reasonFor } from "../../plugin/skills/amanati/scripts/managers/credentials.ts";
import { PASS_CLI, tokenEnv } from "../../plugin/skills/amanati/scripts/managers/manager-proton-pass.ts";
import { FORWARDER_TABLES } from "../../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { SITES } from "../../plugin/skills/amanati/scripts/amazon/amazon-pages.ts";
import { run } from "../../plugin/skills/amanati/scripts/core/proc.ts";
import { loadProfile, overImap, type Profile } from "../../plugin/skills/amanati/scripts/core/profile.ts";
import { ensureSignedIn } from "../../plugin/skills/amanati/scripts/managers/secrets.ts";

type Item = { ref: string; purpose: Purpose; sites: string[]; mailboxLogin: string | null };

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/; // anything else may be a name the user typed
const URL_KEY = /ur[il]/i;
const SEED_KEY = /totp/i;

function itemsOf(profile: Profile): Item[] {
  const forwarders = profile.scripted.map(
    (s): Item => ({ ref: s.login, purpose: { forwarder: s.id }, sites: [FORWARDER_TABLES[s.id]!.site], mailboxLogin: null }),
  );
  const amazon: Item[] = profile.amazon
    ? [{ ref: profile.amazon.login, purpose: "amazon", sites: Object.keys(SITES), mailboxLogin: null }]
    : [];
  const mail = profile.mailboxes.filter(overImap).map((m): Item => ({ ref: m.password, purpose: "mail", sites: [], mailboxLogin: m.user }));

  return [...forwarders, ...amazon, ...mail];
}

const view = (ref: string): string[] => {
  const slash = ref.indexOf("/");
  return [PASS_CLI, "item", "view", "--vault-name", ref.slice(0, slash), "--item-title", ref.slice(slash + 1), "--output", "json"];
};

const under = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

function verdicts(key: string, value: string, item: Item): string {
  const said: string[] = [];

  if (URL_KEY.test(key) && !SEED_KEY.test(key)) {
    const url = URL.canParse(value) ? new URL(value) : null;
    const web = url !== null && /^https?:$/.test(url.protocol);
    said.push(web ? "an http(s) address" : "not an http(s) address");

    if (web && item.sites.length > 0) {
      said.push(item.sites.some((s) => under(url.hostname, s)) ? "its host is the site's" : "its host is NOT the site's");
    }
  }

  if (item.mailboxLogin !== null && value.toLowerCase() === item.mailboxLogin.toLowerCase()) {
    said.push("equals the mailbox's login");
  }

  return said.length > 0 ? ` (${said.join("; ")})` : "";
}

// `key` decides the verdicts and is an array's own for each of its elements; `label` is what is printed.
function shape(value: unknown, key: string, label: string, item: Item, indent: string, out: string[]): void {
  if (Array.isArray(value)) {
    out.push(`${indent}${label}: array of ${value.length}`);
    value.forEach((v) => shape(v, key, "-", item, `${indent}  `, out));
    return;
  }

  if (value !== null && typeof value === "object") {
    out.push(`${indent}${label}: object`);
    for (const [k, v] of Object.entries(value)) {
      shape(v, k, PLAIN_KEY.test(k) ? k : "<a key not printed>", item, `${indent}  `, out);
    }
    return;
  }

  const type = value === null ? "null" : value === "" ? "string, empty" : typeof value;
  out.push(`${indent}${label}: ${type}${typeof value === "string" && value !== "" ? verdicts(key, value, item) : ""}`);
}

const profile = await loadProfile(process.env);
const token = profile.secrets.token;
if (profile.secrets.manager !== "proton-pass" || !token) {
  console.error("pass-item-shape: the profile reads Proton Pass through no access token; this check runs in a token's session only");
  process.exit(1);
}

const items = itemsOf(profile);
if (!process.argv.includes("--yes")) {
  console.log("would read, in the token's session, each logged with its reason; prints keys, types and verdicts, never a value:");
  for (const item of items) {
    console.log(`  ${view(item.ref).join(" ")}    # ${reasonFor(item.purpose)}`);
  }
  console.log("nothing was read. --yes makes these reads.");
  process.exit(0);
}

await ensureSignedIn(profile.secrets);
for (const item of items) {
  const ran = await run(view(item.ref), { env: tokenEnv(token, item.purpose) });
  const used = item.mailboxLogin !== null ? "a mailbox's password" : `the login for ${item.sites.join(", ")}`;
  console.log(`\n${item.ref} — ${used}`);

  if (ran.code !== 0) {
    console.log(`  pass-cli exited ${ran.code}: ${ran.err.trim().split("\n")[0]}`);
    continue;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(ran.out);
  } catch {
    console.log("  what it printed is not JSON");
    continue;
  }

  const out: string[] = [];
  shape(parsed, "item", "item", item, "  ", out);
  console.log(out.join("\n"));
}
