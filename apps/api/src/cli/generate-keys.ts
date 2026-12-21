import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Fills the empty keys in the root .env. Never prints a key or replaces an existing one. */
const file = fileURLToPath(new URL('../../../../.env', import.meta.url));
let env = readFileSync(file, 'utf8');
const isEmpty = (name: string) => new RegExp(`^${name}=$`, 'm').test(env);
const fill = (name: string, value: Buffer) => {
  env = env.replace(new RegExp(`^${name}=$`, 'm'), `${name}=${value.toString('base64')}`);
  console.log(`${name} written to .env`);
};

// The two JWT keys belong together: a new one next to an old one would reject every token.
const jwt = ['JWT_PRIVATE_KEY', 'JWT_PUBLIC_KEY'].filter(isEmpty);
if (jwt.length === 1) throw new Error(`Only ${jwt[0]} is empty in .env; empty both or neither`);
if (jwt.length === 2) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
    publicKeyEncoding: { type: 'spki', format: 'der' },
  });
  fill('JWT_PRIVATE_KEY', privateKey);
  fill('JWT_PUBLIC_KEY', publicKey);
}
if (isEmpty('SECRETS_ENCRYPTION_KEY')) fill('SECRETS_ENCRYPTION_KEY', randomBytes(32));
// Merchant sessions (B-12). Replacing it later signs every merchant out.
if (isEmpty('BETTER_AUTH_SECRET')) fill('BETTER_AUTH_SECRET', randomBytes(32));
writeFileSync(file, env, { mode: 0o600 });
