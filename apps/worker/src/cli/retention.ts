import { connectAuthDatabase } from '@eshop-chat/db/auth';
import { loadConfig } from '../config.ts';
import { runRetention } from '../retention.ts';
import { openTools } from './setup.ts';

/** Runs the nightly deletion job now (ADR 0014) and prints the counts. */
const tools = await openTools();
const config = loadConfig(process.env);
const authDatabase = config.DATABASE_AUTH_URL
  ? await connectAuthDatabase({ url: config.DATABASE_AUTH_URL, maxConnections: 1 })
  : undefined;
try {
  const { index } = tools.retrieval();
  await index.ensureCollection();
  const summary = await runRetention({ database: tools.database, authDatabase, index });
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failed > 0) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await authDatabase?.close();
  await tools.close();
}
