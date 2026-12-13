// managers.ts — the password managers the profile may name, each by its module. A new one is an id
// in MANAGERS (credentials.ts), its module, and its line here.

import type { Manager, SecretsProvider } from "./credentials.ts";
import { ONE_PASSWORD } from "./manager-1password.ts";
import { BITWARDEN } from "./manager-bitwarden.ts";
import { PROTON_PASS } from "./manager-proton-pass.ts";
import { PROTON_PASS_WRITES } from "./vault-setup.ts";

// Proton Pass's writes for setup run in vault-setup.ts, which imports the module's command lines,
// so they join the module here rather than in it.
export const PROVIDERS: Record<Manager, SecretsProvider> = {
  "proton-pass": { ...PROTON_PASS, ...PROTON_PASS_WRITES },
  "1password": ONE_PASSWORD,
  bitwarden: BITWARDEN,
};
