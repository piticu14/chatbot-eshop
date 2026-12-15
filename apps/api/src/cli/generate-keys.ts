import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Fills the empty JWT keys in the root .env. Never prints a key or replaces an existing one. */
const file = fileURLToPath(new URL('../../../../.env', import.meta.url));
let env = readFileSync(file, 'utf8');

const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  publicKeyEncoding: { type: 'spki', format: 'der' },
});
for (const [name, key] of [
  ['JWT_PRIVATE_KEY', privateKey],
  ['JWT_PUBLIC_KEY', publicKey],
] as const) {
  const empty = new RegExp(`^${name}=$`, 'm');
  if (!empty.test(env))
    throw new Error(`${name} is missing or already set in .env; nothing changed`);
  env = env.replace(empty, `${name}=${key.toString('base64')}`);
}
writeFileSync(file, env, { mode: 0o600 });
console.log('JWT keys written to .env');
