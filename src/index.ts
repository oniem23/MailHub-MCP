import 'dotenv/config';
import { ConfigError, loadAccounts } from './config.js';
import { ImapSmtpGateway } from './mail.js';
import { createApplication } from './server.js';
import { listenDiagnostic } from './startup-diagnostics.js';
try {
  const configs = loadAccounts(process.env);
  const config = configs.get('default')!;
  const accounts = new Map([...configs].map(([id, value]) => [id, { config: value, mail: new ImapSmtpGateway(value) }]));
  const { http } = createApplication(config, accounts.get('default')!.mail, accounts);
  http.listen(config.MCP_PORT, config.MCP_HOST, () => console.error('MailHub MCP 1.0.0 listening on loopback.'));
  http.on('error', (error) => { console.error(listenDiagnostic(error)); process.exitCode = 1; });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => http.close(() => process.exit(0)));
} catch (error) {
  if (error instanceof ConfigError) console.error(error.message);
  else console.error('Startup failed. Check local environment configuration.');
  process.exitCode = 1;
}
