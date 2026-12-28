import type { ZodIssue } from 'zod';

const CONFIG_REASONS: Record<string, string> = {
  MAIL_ADDRESS: 'нужен корректный адрес почты',
  MAIL_PASSWORD: 'нужен непустой пароль почты',
  IMAP_HOST: 'нужно указать IMAP-сервер',
  IMAP_PORT: 'порт IMAP должен быть целым числом от 1 до 65535',
  IMAP_SECURE: 'для IMAP требуется TLS',
  SMTP_HOST: 'нужно указать SMTP-сервер',
  SMTP_PORT: 'порт SMTP должен быть целым числом от 1 до 65535',
  SMTP_SECURE: 'для SMTP требуется TLS',
  MCP_HOST: 'сервер должен слушать только 127.0.0.1',
  MCP_PORT: 'порт MCP должен быть целым числом от 1 до 65535',
  WRITE_ACTIONS_ENABLED: 'допустимы только true или false',
  CONFIRMATION_TTL_SECONDS: 'значение должно быть целым числом от 1 до 300',
  MAX_SEARCH_RESULTS: 'значение должно быть целым числом от 1 до 100',
  MAX_MESSAGE_BYTES: 'значение должно быть целым числом от 1 до 10485760',
  DRAFTS_MAILBOX: 'ожидается строка',
  TRASH_MAILBOX: 'ожидается строка'
};

export function configDiagnostic(issues: readonly ZodIssue[]): string {
  const byKey = new Map<string, string>();
  for (const issue of issues) {
    const rawKey = typeof issue.path[0] === 'string' ? issue.path[0] : 'CONFIG';
    const key = Object.hasOwn(CONFIG_REASONS, rawKey) ? rawKey : 'CONFIG';
    byKey.set(key, CONFIG_REASONS[key] ?? 'некорректная конфигурация');
  }
  const details = [...byKey].map(([key, reason]) => `${key}: ${reason}`).join('; ');
  return `Invalid configuration. Проверь параметры: ${details || 'CONFIG: некорректная конфигурация'}.`;
}

const SAFE_LISTEN_CODES = new Set([
  'EADDRINUSE', 'EACCES', 'EADDRNOTAVAIL', 'EINVAL', 'EAFNOSUPPORT', 'EMFILE', 'ENFILE'
]);

export function listenDiagnostic(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : undefined;
  return code && SAFE_LISTEN_CODES.has(code)
    ? `Server startup failed (${code}).`
    : 'Server startup failed.';
}
