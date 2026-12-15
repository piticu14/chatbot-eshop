import { defineConfig } from 'drizzle-kit';

// `generate` only compares the schema with the last snapshot; it needs no database connection.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
});
