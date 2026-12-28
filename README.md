# MailHub MCP

[Русский](README.ru.md)

MailHub MCP is a local [Model Context Protocol](https://modelcontextprotocol.io/) server for connecting multiple email accounts over IMAP and SMTP.

Search and read messages, create drafts, send and reply, and manage mailboxes from an MCP client such as Codex. Sending, replying, moving messages and emptying Trash require confirmation in a compatible client.

## Get started

Install Node.js 22.12 or later and npm, then follow the **[setup and usage guide](docs/guide.md)**. The guide covers account configuration, Gmail, connecting an MCP client, and security.

MailHub listens on `127.0.0.1`. It connects to your mail providers and returns results to your MCP client, which may process or transmit them according to its own settings.

## License

[MIT](LICENSE)
