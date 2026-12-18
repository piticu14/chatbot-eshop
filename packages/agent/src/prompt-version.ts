import { createHash } from 'node:crypto';
import { RULES } from './prompt.ts';
import { CAPABILITIES } from './shop-tools.ts';
import { toolDefinitions } from './tools.ts';

/**
 * A short fingerprint of what the model is told (guide B-09): the rules and the tool definitions.
 * Every evaluation run records it, so a report can tell which prompt produced which run. Any edit
 * to the rules or to a tool's name, description or schema changes it.
 */
export const PROMPT_VERSION = createHash('sha256')
  .update(RULES)
  .update(JSON.stringify(toolDefinitions(CAPABILITIES)))
  .digest('hex')
  .slice(0, 12);
