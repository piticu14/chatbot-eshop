import { defineConfig } from 'drizzle-kit';

// `generate` only compares the schema with the last snapshot; it needs no database connection.
export default defineConfig({
  dialect: 'postgresql',
  schema: ['./src/schema.ts', './src/auth-schema.ts'],
  out: './migrations',
});
