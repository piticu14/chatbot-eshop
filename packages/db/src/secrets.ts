import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Encrypts per-tenant secrets at rest (ADR 0005): AES-256-GCM with SECRETS_ENCRYPTION_KEY. The owner
 * ID (row ID) is authenticated too, so a ciphertext copied into another tenant's row cannot be read.
 */
export interface SecretBox {
  encrypt(value: unknown, ownerId: string): string;
  decrypt(text: string, ownerId: string): unknown;
  /**
   * A keyed hash (HMAC-SHA256, hex) for values that must be compared but never stored, such as the
   * shop's customer ID (`conversations.customer_ref`, data-protection §6). `purpose` separates uses.
   */
  hash(value: string, purpose: string): string;
}

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function createSecretBox(keyBase64: string): SecretBox {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('SECRETS_ENCRYPTION_KEY must be 32 bytes in base64');
  return {
    hash(value, purpose) {
      const subkey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `hash:${purpose}`, 32));
      return createHmac('sha256', subkey).update(value, 'utf8').digest('hex');
    },
    encrypt(value, ownerId) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(ownerId));
      const text = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), text]).toString('base64url')}`;
    },
    decrypt(text, ownerId) {
      const [version, body = ''] = text.split('.');
      const bytes = Buffer.from(body, 'base64url');
      if (version !== VERSION || bytes.length < IV_BYTES + TAG_BYTES) {
        throw new Error('Unknown secret format');
      }
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, IV_BYTES), {
        authTagLength: TAG_BYTES,
      })
        .setAAD(Buffer.from(ownerId))
        .setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      const plain = [decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()];
      return JSON.parse(Buffer.concat(plain).toString('utf8'));
    },
  };
}
