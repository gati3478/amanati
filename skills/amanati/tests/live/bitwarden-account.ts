// bitwarden-account.ts — a made-up account on a throwaway Bitwarden-compatible server, for
// tests/live/bitwarden.ts: `bw` has no command that registers one, since the account's keys are
// derived on the client. This does what the web vault does at sign-up, with made-up values, and
// is never pointed at bitwarden.com (tests/live/bitwarden.sh names the server it starts).
//
// The scheme (Bitwarden's Security Whitepaper): the master key is PBKDF2-SHA256 of the password
// salted with the address; the server gets a hash of it, never the password; the account's own
// key and its RSA private key are stored encrypted, AES-256-CBC under an HMAC-SHA256.

import { createCipheriv, createHmac, generateKeyPairSync, pbkdf2Sync, randomBytes } from "node:crypto";

const KDF_ITERATIONS = 600_000;
const KEY_BYTES = 32;
const AES = "aes-256-cbc";
const IV_BYTES = 16;
const ENC_TYPE_AES_CBC_HMAC = 2;
const PBKDF2 = 0; // the server's number for the kdf
const SAID_CHARS = 300;

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

// HKDF's expand step alone, one block: what Bitwarden stretches the master key with.
const expand = (key: Buffer, info: string): Buffer =>
  createHmac("sha256", key)
    .update(info)
    .update(Buffer.from([1]))
    .digest();

// "2.<iv>|<ciphertext>|<mac>": how every encrypted value of an account is written.
function encString(plain: Buffer, encKey: Buffer, macKey: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(AES, encKey, iv);
  const text = Buffer.concat([cipher.update(plain), cipher.final()]);
  const mac = createHmac("sha256", macKey).update(iv).update(text).digest();
  return `${ENC_TYPE_AES_CBC_HMAC}.${b64(iv)}|${b64(text)}|${b64(mac)}`;
}

// Registers `email` with `password` at `server`; throws with the server's words when it refuses.
export async function register(server: string, email: string, password: string): Promise<void> {
  const masterKey = pbkdf2Sync(password, email.toLowerCase(), KDF_ITERATIONS, KEY_BYTES, "sha256");
  const userKey = randomBytes(KEY_BYTES * 2);
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  const body = {
    email,
    name: "Made Up",
    masterPasswordHash: b64(pbkdf2Sync(masterKey, password, 1, KEY_BYTES, "sha256")),
    masterPasswordHint: null,
    key: encString(userKey, expand(masterKey, "enc"), expand(masterKey, "mac")),
    kdf: PBKDF2,
    kdfIterations: KDF_ITERATIONS,
    keys: {
      publicKey: b64(pair.publicKey),
      encryptedPrivateKey: encString(pair.privateKey, userKey.subarray(0, KEY_BYTES), userKey.subarray(KEY_BYTES)),
    },
  };
  // Two steps since the servers dropped the one-call sign-up (Vaultwarden 1.37.5, seen
  // 13-12-2026): a server that sends no mail answers the first with the token the second wants, as bare text.
  const token = await post(server, "send-verification-email", { email, name: body.name });
  await post(server, "finish", { ...body, emailVerificationToken: token.trim().replace(/^"|"$/g, "") });
}

async function post(server: string, step: string, body: unknown): Promise<string> {
  const answer = await fetch(`${server}/identity/accounts/register/${step}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await answer.text();
  if (!answer.ok) {
    throw new Error(`the server refused the made-up account at ${step} (${answer.status}): ${text.slice(0, SAID_CHARS)}`);
  }

  return text;
}
