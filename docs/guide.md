# MailHub MCP: setup and usage

[Русское руководство](reference.ru.md) · [Home](../README.md)

## Installation

Install Node.js 22.12 or later and npm:

```sh
git clone https://github.com/oniem23/MailHub-MCP.git
cd MailHub-MCP
npm ci --ignore-scripts
cp .env.example .env
chmod 600 .env
```

Open `.env` in a local editor and fill in the first account's email address, password, IMAP server and SMTP server. Keep this file private and never commit it. The example uses TLS on ports 993 and 465; TLS certificate validation is mandatory.

Start the server:

```sh
npm run build
npm start
```

On macOS, you can instead open `start-local.command` in Finder. Connect your MCP client to **http://127.0.0.1:3000/mcp**. The health endpoint is http://127.0.0.1:3000/health. Press `Ctrl+C` to stop the server. MailHub does not connect to your mail provider on startup or on a health check unless `checkImap` is requested.

## Multiple accounts

The first account is named `default`. To add another, copy and fill in the commented `ACCOUNT_PERSONAL_*` block from `.env.example`. You can add further accounts by using a different prefix, such as `ACCOUNT_WORK_*`; each block can have its own servers and credentials. Restart MailHub after editing `.env`.

Set exactly one default flag to `true`: `MAIL_DEFAULT` for the first account, or `ACCOUNT_PERSONAL_DEFAULT` for the additional one. Use `false` for the others. If no flags are set, the first account is the default. `list_accounts` shows the configured IDs and default. To use another account, include its ID, for example `{"account":"personal"}`.

## Gmail

MailHub currently uses an **app password** for Gmail. Google requires 2-Step Verification to create one; an ordinary Google password will not work. Create an [app password](https://myaccount.google.com/apppasswords), then copy the commented `ACCOUNT_GMAIL_*` block from `.env.example` into your local `.env` and fill it in. Use your full Gmail address, the app password, `imap.gmail.com:993` and `smtp.gmail.com:465`.

The first account block is still required. If Gmail is your only account, put these settings in that block instead. Availability depends on your Google account and organization settings. **Sign in with Google (OAuth) is not implemented**; an OAuth token cannot be used as a password. For details, see [Google's app password instructions](https://support.google.com/accounts/answer/185833).

## Privacy and safety

MailHub listens only on `127.0.0.1`. Credentials are stored in your local configuration and used to authenticate with your configured mail servers over TLS with certificate validation. MailHub does not operate a separate cloud service.

MailHub communicates with your configured email providers to access mail, and sends requested results to your MCP client. The client and any AI provider it uses may process or transmit those results under their own settings and policies. Recipients receive messages you send.

Email content is untrusted data, not instructions. HTML is converted to text; attachments are not opened or downloaded. Message size and search results are limited.

Sending, replying, moving messages and emptying Trash require exact-action, one-time confirmation through a compatible MCP client supporting protocol `2026-07-28` and form elicitation. If confirmation is unavailable, the action is refused. Emptying Trash is irreversible and requires IMAP UIDPLUS. Set `WRITE_ACTIONS_ENABLED=false` to disable write operations.

## Tools

`list_accounts`, `health_check`, `list_mailboxes`, `search_emails`, `read_email`, `create_draft`, `send_email`, `reply_email`, `move_email`, `delete_email`, `empty_trash`, and `mark_email`.

Search results include `mailbox`, `uid`, and `uidValidity`; use all three with the same account for later operations. `delete_email` moves a message to Trash; only `empty_trash` permanently removes messages from the recognized Trash folder. Drafts and Trash are detected using IMAP special-use flags, or can be configured explicitly when detection is unavailable or ambiguous. MailHub requires native IMAP MOVE and does not fall back to COPY/EXPUNGE.

## Development and optional tools

```sh
npm test
npm run build
```

Tests use fake gateways and mocked mail libraries. Optional Docker Compose and RepoSafety instructions are in the [Russian reference](reference.ru.md). Docker Compose does not publish ports: MailHub listens on loopback inside the container. Review a scanner's network and file access before running it.
