import { z } from 'zod';
import { configDiagnostic } from './startup-diagnostics.js';
const integer = (fallback: number, max: number) => z.coerce.number().int().min(1).max(max).default(fallback);
const schema = z.object({
  MAIL_ADDRESS: z.email(), MAIL_PASSWORD: z.string().min(1),
  IMAP_HOST: z.string().min(1), IMAP_PORT: integer(993, 65535), IMAP_SECURE: z.literal('true').default('true'),
  SMTP_HOST: z.string().min(1), SMTP_PORT: integer(465, 65535), SMTP_SECURE: z.literal('true').default('true'),
  MCP_HOST: z.literal('127.0.0.1').default('127.0.0.1'), MCP_PORT: integer(3000, 65535),
  WRITE_ACTIONS_ENABLED: z.enum(['true','false']).default('true'),
  CONFIRMATION_TTL_SECONDS: integer(300, 300), MAX_SEARCH_RESULTS: integer(50, 100), MAX_MESSAGE_BYTES: integer(1048576, 10485760),
  DRAFTS_MAILBOX: z.string().optional(), TRASH_MAILBOX: z.string().optional()
});
export type Config = z.infer<typeof schema>;
export class ConfigError extends Error {
  constructor(issues: readonly z.ZodIssue[]) {
    super(configDiagnostic(issues));
    this.name = 'ConfigError';
  }
}
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = schema.safeParse(env);
  if (!result.success) throw new ConfigError(result.error.issues);
  return result.data;
}

// Каждый блок ACCOUNT_<ID>_* автоматически добавляет почтовый аккаунт.
export function loadAccounts(env: NodeJS.ProcessEnv): Map<string, Config> {
  const accounts = new Map<string, Config>([['default', loadConfig(env)]]);
  const ids = new Set<string>();
  const fields = ['MAIL_ADDRESS', 'MAIL_PASSWORD', 'IMAP_HOST', 'IMAP_PORT', 'IMAP_SECURE', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'DRAFTS_MAILBOX', 'TRASH_MAILBOX', 'DEFAULT'];
  for (const key of Object.keys(env)) {
    if (!key.startsWith('ACCOUNT_')) continue;
    const field = fields.find(value => key.endsWith(`_${value}`));
    if (!field) throw new Error('Invalid account configuration key.');
    const id = key.slice(8, -(field.length + 1)).toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(id) || id === 'default') throw new Error('Invalid account identifier.');
    ids.add(id);
  }
  const defaults: string[] = [];
  function readDefault(value: string | undefined, id: string): void {
    if (value !== undefined && value !== 'true' && value !== 'false') throw new Error('Account DEFAULT must be true or false.');
    if (value === 'true') defaults.push(id);
  }
  readDefault(env.MAIL_DEFAULT, 'default');
  for (const id of ids) {
    const prefix = `ACCOUNT_${id.toUpperCase()}_`;
    const accountEnv: NodeJS.ProcessEnv = { ...env };
    for (const key of fields.filter(field => field !== 'DEFAULT')) {
      delete accountEnv[key];
      if (env[prefix + key] !== undefined) accountEnv[key] = env[prefix + key];
    }
    accounts.set(id, loadConfig(accountEnv));
    readDefault(env[prefix + 'DEFAULT'], id);
  }
  if (defaults.length > 1) throw new Error('Only one account can have DEFAULT=true.');
  if (defaults.length === 0 && env.MAIL_DEFAULT === 'false') {
    throw new Error('One account must have DEFAULT=true.');
  }
  const selected = defaults[0] ?? 'default';
  return new Map([[selected, accounts.get(selected)!], ...[...accounts].filter(([id]) => id !== selected)]);
}
