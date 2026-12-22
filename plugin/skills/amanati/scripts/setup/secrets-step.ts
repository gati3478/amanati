// secrets-step.ts — the password manager and its token: which manager, the vault a token reads, and
// the token made, kept or renewed.

import { existsSync } from "node:fs";
import { isIsoDay } from "../core/calendar.ts";
import { installed, render, tokenVerdict } from "./checks.ts";
import { CredentialError, keyring, type Keyring, type Manager, MANAGERS, type SecretsProvider } from "../managers/credentials.ts";
import { ParcelError } from "../core/errors.ts";
import { PROVIDERS } from "../managers/managers.ts";
import { run } from "../core/proc.ts";
import { keyLine, setSecret, table } from "../core/profile-text.ts";
import { APPLICATIONS, APPLICATIONS_ENV, appAt, install, installFirst } from "./machine.ts";
import { ensureSignedIn } from "../managers/secrets.ts";
import type { Io } from "./setup-io.ts";
import { type Draft, MANAGER, slug, parse, yn, yes, save, tried } from "./draft.ts";
import { installStep, stopOffPath } from "./install-step.ts";

const DEFAULT_VAULT = "Amanati";

// The vault a token is made on: --vault's, else setup's own name for one.
const newVault = (d: Draft): string => d.vault ?? DEFAULT_VAULT;

export const quoted = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(", ");
export const noVault = (provider: SecretsProvider): ParcelError =>
  new ParcelError(`the profile's token reads no vault: give it one in ${provider.name}, then run this again`);

// The vault the profile's token reads, asked of the token's own session: where a login's title is
// looked up, and whose agent a renewal renews. --vault only picks among several, and one the token
// does not read is refused: a default here once sent a listing and a renewal to a vault of its own.
async function askedTokenVault(d: Draft): Promise<string> {
  const { secrets } = d.profile!;
  const provider = PROVIDERS[secrets.manager];
  await ensureSignedIn(secrets);
  const reads = await provider.tokenVaults!(secrets.token!);
  if (!reads.length) {
    throw noVault(provider);
  }

  if (d.vault !== null) {
    if (reads.includes(d.vault)) {
      return d.vault;
    }

    throw new ParcelError(
      reads.length === 1
        ? `the profile's token reads the vault ${quoted(reads)}, not "${d.vault}": leave --vault out`
        : `the profile's token reads the vaults ${quoted(reads)}, not "${d.vault}": name one of them with --vault`,
    );
  }

  if (reads.length > 1) {
    throw new ParcelError(
      `the profile's token reads ${reads.length} vaults (${quoted(reads)}): name the one your logins are in with --vault`,
    );
  }

  return reads[0]!;
}

export const tokenVault = (d: Draft): Promise<string> => (d.tokenVault ??= askedTokenVault(d));

// The token a keyring already holds, if it signs in and reads the vault.
async function keptToken(io: Io, d: Draft, provider: SecretsProvider, keyring: Keyring): Promise<boolean> {
  if ((await run(keyring.read)).code !== 0) {
    return false;
  }

  const secrets = parse(d, table("[secrets]", { manager: provider.id, token_command: keyring.read })).secrets;
  const signedIn = await tried(io, async () => {
    await ensureSignedIn(secrets);
    return true;
  });
  if (signedIn === null) {
    return false;
  }

  const vault = newVault(d);
  if (!(await provider.tokenVaults!(secrets.token!)).includes(vault)) {
    throw new CredentialError(`the token the keyring holds does not read the vault "${vault}": name the vault it reads with --vault`);
  }

  return true;
}

// The day a token ends: Proton's own word when the user's session answers, else the user's.
async function expiryOf(io: Io, provider: SecretsProvider, agent: string): Promise<string | null> {
  const listed = await provider.agentOf!(agent).catch((e) => (e instanceof ParcelError ? null : Promise.reject(e)));
  return listed?.expires ?? dayAsked(io);
}

async function dayAsked(io: Io): Promise<string | null> {
  for (;;) {
    const day = await io.ask("expires", "The day that token ends, as YYYY-MM-DD? Empty leaves it unrecorded.");
    if (!day || isIsoDay(day)) {
      return day || null;
    }

    io.say(`  ${day} is not a day as YYYY-MM-DD`);
  }
}

const MANAGER_ASK = `Which password manager holds your logins: ${MANAGERS.join(" or ")}?`;

// A token of the scripts' own, asked for per manager, naming each login a yes moves (D19).
const tokenAsk = (provider: SecretsProvider, vault: string, moving: readonly string[] = []): string => {
  const q = provider.tokenQuestion(vault);
  return yn(q.ask, moving.length ? `${q.why} A yes moves ${quoted(moving)} to "${vault}".` : q.why, q.yes, q.no);
};

// The keys whose value is an item the manager holds, in any table: a login, or a mailbox's password.
const REF_KEYS = new Set(["login", "password"]);
const literalValue = (literal: string): unknown => {
  try {
    return (Bun.TOML.parse(`v = ${literal}`) as { v: unknown }).v;
  } catch {
    return undefined;
  }
};

// Each login the profile names that `vault` does not hold, once (D19).
function outside(d: Draft, provider: SecretsProvider, vault: string): string[] {
  const refs = new Set<string>();
  const walk = (v: unknown): void => {
    for (const [key, x] of Object.entries(v ?? {})) {
      if (REF_KEYS.has(key) && typeof x === "string") {
        refs.add(x);
      } else if (typeof x === "object") {
        walk(x);
      }
    }
  };
  walk(Bun.TOML.parse(d.text));
  return provider.refIn ? [...refs].filter((r) => provider.refIn!(r, vault) !== r) : [];
}

// The profile with each login or password naming `from` naming `to`, every other line kept.
const retarget = (text: string, from: string, to: string): string =>
  text
    .split("\n")
    .map((line) => {
      const m = /^(\s*)(login|password)\s*=\s*(.+)$/.exec(line);
      return m && literalValue(m[3]!) === from ? `${m[1]}${keyLine(m[2]!, to)}` : line;
    })
    .join("\n");

function keyringFor(service: string, provider: SecretsProvider): Keyring {
  const kept = keyring(service, provider);
  if (!kept) {
    throw new ParcelError(`a token needs a keyring to be kept in, and this machine has none: ${install("secret-tool")}`);
  }

  return kept;
}

// Whether a manager's app is installed, where this system keeps apps.
function hasApp(d: Draft, provider: SecretsProvider): boolean {
  const at = appAt(provider.app, process.platform, d.env[APPLICATIONS_ENV] ?? APPLICATIONS);
  return "path" in at ? existsSync(at.path) : installed(at.binary);
}

// The managers whose program or app is installed. A program alone does not pick its manager: on
// the maintainer's Mac, pass-cli made setup take Proton Pass for logins held in the 1Password app.
const foundManagers = (d: Draft): Manager[] => MANAGERS.filter((m) => installed(PROVIDERS[m].cli) || hasApp(d, PROVIDERS[m]));

// Of `found`, the one given, else the only one. Only with more than one is it a question; with
// none, how to install one.
async function pickManager(io: Io, d: Draft, found: readonly Manager[]): Promise<Manager> {
  const given = io.given(MANAGER);
  if (!found.length && given === undefined) {
    stopOffPath(
      d,
      MANAGERS.map((m) => PROVIDERS[m].cli),
    );
    const lines = MANAGERS.map((m) => installFirst(PROVIDERS[m].cli, process.platform, installed));
    throw new ParcelError(`no password manager's program is installed: ${lines.join(", or ")}`);
  }

  let manager = found.length === 1 && given === undefined ? found[0] : "";
  while (!MANAGERS.includes(manager as Manager)) {
    manager = await io.ask(MANAGER, MANAGER_ASK);
  }

  return manager as Manager;
}

// The password manager a first profile reads through, its program installed on a yes if missing.
export async function managerFor(io: Io, d: Draft): Promise<Manager> {
  const manager = await pickManager(io, d, foundManagers(d));
  await installStep(io, d, [PROVIDERS[manager].cli]);
  return manager;
}

// What `setup.ts install` covers with no profile: the programs of every manager found when each
// is installed, so nothing is asked; else the picked one's.
export async function firstPrograms(io: Io, d: Draft): Promise<string[]> {
  const found = foundManagers(d);
  const clis = found.map((m) => PROVIDERS[m].cli);
  return found.length && clis.every((cli) => installed(cli)) ? clis : [PROVIDERS[await pickManager(io, d, found)].cli];
}

// [secrets] for a first profile, read through the user's own session: proven here, and held in
// the draft for the part that follows to write with its own.
export async function ownSession(io: Io, d: Draft): Promise<void> {
  const text = table("[secrets]", { manager: await managerFor(io, d) });
  const profile = parse(d, text);
  await ensureSignedIn(profile.secrets);
  d.text = text;
  d.profile = profile;
}

// A token of the scripts' own and the day it ends: one the keyring already holds, kept; else made,
// or renewed on a yes. One setup cannot make (a service account's, made in 1Password) is the
// user's to put in the keyring, at that command's own prompt: no token is ever an answer here.
// `reads`: the vault such a token must read, where the profile's logins were moved into it (D19).
async function tokenFor(
  io: Io,
  d: Draft,
  provider: SecretsProvider,
  reads: string | null = null,
): Promise<{ token_command: string[]; token_expires: string | null }> {
  const vault = newVault(d);
  const agent = slug(vault);
  const manager = provider.id;
  const kept = keyringFor(agent, provider);
  if (!provider.mint) {
    if ((await run(kept.read)).code !== 0) {
      const give = reads === null ? "" : `in ${provider.name} give ${provider.tokenByHand} the vault "${reads}" to read, then `;
      throw new ParcelError(
        `${kept.name} holds no token: ${give}in a terminal run \`${kept.type.join(" ")}\`, paste ${provider.tokenByHand} at its prompt, then run this again`,
      );
    }

    await ensureSignedIn(parse(d, table("[secrets]", { manager, token_command: kept.read })).secrets);
    io.say(`  ok   ${provider.tokenByHand} in ${kept.name} signs in`);
    return { token_command: kept.read, token_expires: provider.tokenIsSession ? null : await dayAsked(io) };
  }

  if (await keptToken(io, d, provider, kept)) {
    io.say(`  ok   the token in ${kept.name} signs in and reads "${vault}": kept`);
    return { token_command: kept.read, token_expires: await expiryOf(io, provider, agent) };
  }

  await provider.ownVaults!(d.profile?.secrets ?? { manager, token: null }); // a locked session stops here, saying how to unlock it
  const renew = (await provider.agentOf!(agent)).listed;
  const renewAsk = yn(
    `The agent "${agent}" exists and ${kept.name} holds no token of its. Renew it?`,
    undefined,
    "a token of its kept anywhere else stops working",
    "nothing is made",
  );
  if (renew && !(await yes(io, "renew", renewAsk))) {
    throw new ParcelError(
      `nothing made: name another vault with --vault, or delete the agent (\`pass-cli agent delete ${agent}\`) and run this again`,
    );
  }

  const expires = await provider.mint(agent, vault, kept, renew);
  await ensureSignedIn(parse(d, table("[secrets]", { manager, token_command: kept.read })).secrets);
  io.say(`  ok   vault "${vault}", agent "${agent}" and its token in ${kept.name}: the token signs in`);
  return { token_command: kept.read, token_expires: expires };
}

// [secrets], asked for by name: the manager and whether the scripts get a token of their own. With
// no token the user's own session is proven before a byte is written. On a profile that has a
// token: its day recorded once, and a token near its end renewed on a yes.
export async function secretsStep(io: Io, d: Draft): Promise<void> {
  if (!d.profile) {
    const manager = await managerFor(io, d);
    const provider = PROVIDERS[manager];
    if (await yes(io, "token", tokenAsk(provider, newVault(d)))) {
      save(d, table("[secrets]", { manager, ...(await tokenFor(io, d, provider)) }));
      return;
    }

    const text = table("[secrets]", { manager });
    await ensureSignedIn(parse(d, text).secrets);
    save(d, text);
    return;
  }

  const provider = PROVIDERS[d.profile.secrets.manager];
  if (!d.profile.secrets.token) {
    const vault = newVault(d);
    const moving = outside(d, provider, vault);
    if (!(await yes(io, "token", tokenAsk(provider, vault, moving)))) {
      io.say("  --   no token made: the profile reads through your own session");
      return;
    }

    // Each moved login is written at once, so a move that fails leaves the profile naming each where it is.
    if (moving.length) {
      await provider.moveLogins!(d.profile.secrets, moving, vault, (ref) => {
        save(d, retarget(d.text, ref, provider.refIn!(ref, vault)));
        io.say(`  ok   ${ref} moved to "${vault}"`);
      });
    }

    // Where the manager moves logins, its token must read their vault: one made by hand is told so.
    const made = await tokenFor(io, d, provider, provider.moveLogins ? vault : null);
    const text = setSecret(d.text, "token_command", made.token_command);
    save(d, made.token_expires ? setSecret(text, "token_expires", made.token_expires) : text);
    return;
  }

  // A token that no longer signs in cannot say which vault it reads: then --vault's, or setup's own.
  const { mint } = provider;
  const vault = provider.tokenVaults
    ? await tokenVault(d).catch((e) => (e instanceof CredentialError ? newVault(d) : Promise.reject(e)))
    : newVault(d);
  const agent = slug(vault);
  if (!d.profile.tokenExpires) {
    const expires = await (mint ? expiryOf(io, provider, agent) : dayAsked(io));
    if (expires) {
      save(d, setSecret(d.text, "token_expires", expires));
    }
  }

  // Renewed here only where the manager's own CLI renews: a service account's token is made in 1Password.
  const days = tokenVerdict(d.profile.secrets, d.profile.tokenExpires, Date.now());
  if (
    mint &&
    days?.state === "fix" &&
    (await yes(io, "renew", yn(`The token: ${days.fact}. Renew it now?`, undefined, "a new one is made", "it stays as it is")))
  ) {
    if (!(await provider.agentOf!(agent)).listed) {
      throw new ParcelError(`${provider.name} lists no agent "${agent}" to renew: name the vault the token reads with --vault`);
    }

    save(d, setSecret(d.text, "token_expires", await mint(agent, vault, keyringFor(agent, provider), true)));
    io.say("  ok   the token is renewed");
    return;
  }

  // Nothing renewed: what the token has left is said, so the command never ends on a path alone.
  render(days ? [days] : []).forEach(io.say);
}
