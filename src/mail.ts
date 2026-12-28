import { createHash } from 'node:crypto';
import { ImapFlow, type MessageStructureObject, type FetchMessageObject } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import sanitizeHtml from 'sanitize-html';
import type { Config } from './config.js';
import { SafeError, type MailGateway, type MessageRef, type Email, type EmailMetadata, type Outgoing, type Search, type TrashSnapshot } from './contracts.js';
export function plainHtml(html: string): string {
  return sanitizeHtml(html.replace(/<\/(p|div|br|li|tr|h[1-6])\s*>/gi,'\n'), { allowedTags: [], allowedAttributes: {}, nonTextTags: ['script','style','textarea','option'] });
}
export function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}
const addresses = (values: { address?: string | undefined }[] | undefined): string[] => (values ?? []).flatMap(v => v.address ? [v.address] : []);
export class ImapSmtpGateway implements MailGateway {
  constructor(private readonly config: Config) {}
  private async imap<T>(fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = new ImapFlow({ host: this.config.IMAP_HOST, port: this.config.IMAP_PORT, secure: true, auth: { user: this.config.MAIL_ADDRESS, pass: this.config.MAIL_PASSWORD }, tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }, logger: false, emitLogs: false, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, disableAutoIdle: true, maxLiteralSize: Math.max(65536, this.config.MAX_MESSAGE_BYTES), maxResponseSize: Math.max(65536, this.config.MAX_MESSAGE_BYTES) + 262144, maxLineLength: 65536, maxResponseTokens: 10000 });
    client.on('error', () => {});
    try { await client.connect(); return await fn(client); }
    finally { if (client.usable) await client.logout().catch(() => client.close()); else client.close(); }
  }
  private async inMailbox<T>(ref: MessageRef, fn: (client: ImapFlow) => Promise<T>, readOnly = false): Promise<T> {
    return this.imap(async client => {
      const lock = await client.getMailboxLock(ref.mailbox, { readOnly, acquireTimeout: 15000 });
      try {
        if (!client.mailbox || String(client.mailbox.uidValidity) !== ref.uidValidity) throw new SafeError('Mailbox UIDVALIDITY changed. Search again before acting on a UID.');
        return await fn(client);
      } finally { lock.release(); }
    });
  }
  async health(): Promise<void> { await this.imap(async client => { await client.noop(); }); }
  async mailboxes() { return this.imap(async client => (await client.list()).map(m => ({ path: m.path, specialUse: m.specialUse }))); }
  private async special(kind: '\\Trash' | '\\Drafts', configured?: string): Promise<string> {
    const boxes = await this.mailboxes();
    const matches = boxes.filter(b => configured ? b.path === configured : b.specialUse === kind);
    const box = matches.length === 1 ? matches[0] : undefined;
    if (!box) throw new SafeError(`No unambiguous ${kind === '\\Trash' ? 'Trash' : 'Drafts'} mailbox found. Configure the folder explicitly.`);
    return box.path;
  }
  async trash(): Promise<string> { return this.special('\\Trash', this.config.TRASH_MAILBOX); }
  private async snapshot(client: ImapFlow, mailbox: string): Promise<{ snapshot: TrashSnapshot; uids: number[] }> {
    if (!client.capabilities.has('UIDPLUS')) throw new SafeError('Trash clearing requires IMAP UIDPLUS. Nothing was changed.');
    if (!client.mailbox) throw new SafeError('Trash mailbox is not selected. Nothing was changed.');
    const found = await client.search({ all: true }, { uid: true });
    const uids = [...new Set(found || [])].sort((a, b) => a - b);
    if (uids.length > 10000 || uids.some(uid => !Number.isSafeInteger(uid) || uid < 1 || uid > 4294967295)) throw new SafeError('Trash UID snapshot exceeds safe limits. Nothing was changed.');
    const range = uids.join(',');
    if (range.length > 60000) throw new SafeError('Trash UID range exceeds safe limits. Nothing was changed.');
    return { snapshot: { mailbox, uidValidity: String(client.mailbox.uidValidity), count: uids.length, uidDigest: createHash('sha256').update(range).digest('hex') }, uids };
  }
  async trashSnapshot(): Promise<TrashSnapshot> {
    const mailbox = await this.trash();
    return this.imap(async client => {
      const lock = await client.getMailboxLock(mailbox, { readOnly: true, acquireTimeout: 15000 });
      try { return (await this.snapshot(client, mailbox)).snapshot; }
      finally { lock.release(); }
    });
  }
  async emptyTrash(expected: TrashSnapshot): Promise<unknown> {
    const mailbox = await this.trash();
    if (mailbox !== expected.mailbox) throw new SafeError('Trash folder changed. Request a new preview. Nothing was changed.');
    return this.imap(async client => {
      const lock = await client.getMailboxLock(mailbox, { acquireTimeout: 15000 });
      try {
        const { snapshot, uids } = await this.snapshot(client, mailbox);
        if (snapshot.uidValidity !== expected.uidValidity || snapshot.count !== expected.count || snapshot.uidDigest !== expected.uidDigest) throw new SafeError('Trash contents changed. Request a new preview. Nothing was changed.');
        if (!uids.length) return { mailbox, deleted: 0 };
        const range = uids.join(',');
        // Pinned ImapFlow 2.12.1 uses UID EXPUNGE iff uid:true and UIDPLUS.
        // Recheck on this same connection immediately before the public helper:
        // without UIDPLUS it would fall back to global EXPUNGE, which is forbidden.
        if (!client.capabilities.has('UIDPLUS')) throw new SafeError('Trash clearing requires IMAP UIDPLUS. Nothing was changed.');
        try {
          if (!await client.messageDelete(range, { uid: true })) throw new Error('UID deletion failed');
        } catch {
          throw new SafeError('Trash clearing may have partially completed or left messages marked for deletion. The outcome is uncertain. Inspect Trash before retrying; do not retry automatically.');
        }
        return { mailbox, uidValidity: snapshot.uidValidity, targetedCount: uids.length, status: 'uid_expunge_completed' };
      } finally { lock.release(); }
    });
  }
  async search(query: Search): Promise<unknown[]> {
    return this.imap(async client => {
      const lock = await client.getMailboxLock(query.mailbox, { readOnly: true, acquireTimeout: 15000 });
      try {
        const found = await client.search({ ...(query.text ? { body: query.text } : {}), ...(query.from ? { from: query.from } : {}), ...(query.subject ? { subject: query.subject } : {}), ...(query.seen !== undefined ? { seen: query.seen } : {}), ...(!query.text && !query.from && !query.subject && query.seen === undefined ? { all: true } : {}) }, { uid: true });
        const uids = (found || []).slice(-Math.min(query.limit, this.config.MAX_SEARCH_RESULTS)).reverse();
        if (!uids.length) return [];
        const messages = await client.fetchAll(uids, { envelope: true, flags: true, size: true }, { uid: true });
        return messages.map(m => ({ mailbox: query.mailbox, uid: m.uid, uidValidity: client.mailbox ? String(client.mailbox.uidValidity) : '', subject: m.envelope?.subject ?? '', from: addresses(m.envelope?.from), date: m.envelope?.date ? new Date(m.envelope.date).toISOString() : undefined, flags: [...(m.flags ?? [])], size: m.size }));
      } finally { lock.release(); }
    });
  }
  private async fetchSize(client: ImapFlow, ref: MessageRef): Promise<number> {
    const result = await client.fetchOne(String(ref.uid), { size: true }, { uid: true });
    if (!result) throw new SafeError('Email not found.');
    if (!Number.isSafeInteger(result.size) || result.size! < 0) throw new SafeError('Email has no valid size.');
    return result.size!;
  }
  private async fetchMetadata(client: ImapFlow, ref: MessageRef, size: number): Promise<EmailMetadata> {
    const m = await client.fetchOne(String(ref.uid), { envelope: true, flags: true, headers: ['message-id','references','in-reply-to'] }, { uid: true });
    if (!m) throw new SafeError('Email not found.');
    if ((m.headers?.length ?? 0) > 65536) throw new SafeError('Email headers exceed the metadata limit.');
    const parsed = await simpleParser(m.headers ?? Buffer.alloc(0), { skipHtmlToText: true, skipTextToHtml: true });
    return { ...ref, size, subject: m.envelope?.subject ?? '', from: addresses(m.envelope?.from), to: addresses(m.envelope?.to), replyTo: addresses(m.envelope?.replyTo), messageId: parsed.messageId, references: typeof parsed.references === 'string' ? [parsed.references] : parsed.references ?? [], flags: [...(m.flags ?? [])] };
  }
  async metadata(ref: MessageRef): Promise<EmailMetadata> {
    return this.inMailbox(ref, async client => this.fetchMetadata(client, ref, await this.fetchSize(client, ref)), true);
  }
  async read(ref: MessageRef): Promise<Email> {
    return this.inMailbox(ref, async client => {
      // Size is fetched alone before any header literal or BODYSTRUCTURE is requested.
      const size = await this.fetchSize(client, ref);
      if (size > this.config.MAX_MESSAGE_BYTES) throw new SafeError('Email exceeds MAX_MESSAGE_BYTES. Body was not downloaded.');
      const metadata = await this.fetchMetadata(client, ref, size);
      const m = await client.fetchOne(String(ref.uid), { bodyStructure: true }, { uid: true });
      if (!m) throw new SafeError('Email not found.');
      const attachments: Email['attachments'] = []; const textParts: MessageStructureObject[] = [];
      let nodes = 0;
      const walk = (part: MessageStructureObject, depth: number) => {
        if (++nodes > 200 || depth > 20) throw new SafeError('Email MIME structure exceeds the complexity limit.');
        const filename = part.dispositionParameters?.filename ?? part.parameters?.name;
        if (filename || part.disposition?.toLowerCase() === 'attachment' || part.type.toLowerCase() === 'message/rfc822') { attachments.push({ name: filename ?? '', type: part.type, size: part.size ?? 0 }); return; }
        if (part.childNodes) for (const child of part.childNodes) walk(child, depth + 1);
        else if (['text/plain','text/html'].includes(part.type.toLowerCase())) {
          if (textParts.length >= 32) throw new SafeError('Email has too many text MIME parts.');
          textParts.push(part);
        }
      };
      if (m.bodyStructure) walk(m.bodyStructure, 0);
      const chosen = textParts.filter(p => p.type.toLowerCase() === 'text/plain');
      const selected = chosen.length ? chosen : textParts;
      let text = ''; let receivedBytes = 0; let outputBytes = 0; let truncated = false;
      for (const part of selected) {
        const remainingRaw = this.config.MAX_MESSAGE_BYTES - receivedBytes;
        const remainingOutput = this.config.MAX_MESSAGE_BYTES - outputBytes;
        if (remainingRaw <= 0 || remainingOutput <= 0) { truncated = true; break; }
        const id = part.part || '1';
        const raw = await client.fetchOne(String(ref.uid), { bodyParts: [{ key: id, maxLength: remainingRaw }] }, { uid: true });
        const content = raw && raw.bodyParts?.get(id);
        if (content) {
          if (content.length > remainingRaw) throw new SafeError('Email text exceeded the aggregate download limit.');
          receivedBytes += content.length;
          if ((part.size ?? 0) > content.length) truncated = true;
          const headers = `Content-Type: ${part.type}; charset="${(part.parameters?.charset ?? 'utf-8').replace(/["\r\n]/g,'')}"\r\nContent-Transfer-Encoding: ${(part.encoding ?? '8bit').replace(/[\r\n]/g,'')}\r\n\r\n`;
          const parsed = await simpleParser(Buffer.concat([Buffer.from(headers), content]), { skipHtmlToText: true, skipTextToHtml: true });
          const decoded = (part.type.toLowerCase() === 'text/html' ? plainHtml(String(parsed.html || '')) : parsed.text ?? '') + '\n';
          const bounded = truncateUtf8(decoded, remainingOutput);
          if (bounded !== decoded) truncated = true;
          text += bounded; outputBytes += Buffer.byteLength(bounded, 'utf8');
        }
      }
      return { ...metadata, text, truncated, attachments };
    }, true);
  }
  async draft(message: Outgoing): Promise<unknown> {
    const folder = await this.special('\\Drafts', this.config.DRAFTS_MAILBOX);
    const builder = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const built = await builder.sendMail({ ...message, disableFileAccess: true, disableUrlAccess: true });
    return this.imap(async client => { const result = await client.append(folder, built.message as Buffer, ['\\Draft']); return { mailbox: folder, uid: result ? result.uid : undefined }; });
  }
  async send(message: Outgoing): Promise<unknown> {
    const transport = nodemailer.createTransport({ host: this.config.SMTP_HOST, port: this.config.SMTP_PORT, secure: true, auth: { user: this.config.MAIL_ADDRESS, pass: this.config.MAIL_PASSWORD }, tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true });
    try { const result = await transport.sendMail({ ...message, disableFileAccess: true, disableUrlAccess: true }); return { messageId: result.messageId, accepted: result.accepted, rejected: result.rejected }; }
    finally { transport.close(); }
  }
  async move(ref: MessageRef, destination: string): Promise<unknown> {
    if (ref.mailbox === destination) throw new SafeError('Source and destination mailboxes must differ.');
    return this.inMailbox(ref, async client => {
      if (!client.capabilities.has('MOVE')) throw new SafeError('Server does not support IMAP MOVE. COPY/EXPUNGE fallback is prohibited.');
      const existing = await client.fetchOne(String(ref.uid), { uid: true }, { uid: true });
      if (!existing) throw new SafeError('Email not found.');
      const moved = await client.messageMove(String(ref.uid), destination, { uid: true });
      if (!moved) throw new SafeError('Email was not moved.');
      return { source: ref.mailbox, uid: ref.uid, destination, destinationUid: moved.uidMap?.get(ref.uid), uidValidity: moved.uidValidity ? String(moved.uidValidity) : undefined };
    });
  }
  async mark(ref: MessageRef, seen: boolean): Promise<unknown> {
    return this.inMailbox(ref, async client => {
      const method = seen ? client.messageFlagsAdd.bind(client) : client.messageFlagsRemove.bind(client);
      if (!await method(String(ref.uid), ['\\Seen'], { uid: true })) throw new SafeError('Email was not updated.');
      return { ...ref, seen };
    });
  }
}
