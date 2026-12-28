export interface MessageInput { to: string[]; cc?: string[] | undefined; bcc?: string[] | undefined; subject: string; text: string; }
export interface Outgoing extends MessageInput { from: string; inReplyTo?: string | undefined; references?: string[] | undefined; }
export interface MessageRef { mailbox: string; uid: number; uidValidity: string; }
export interface EmailMetadata extends MessageRef { subject: string; from: string[]; to: string[]; replyTo: string[]; messageId?: string | undefined; references: string[]; flags: string[]; size: number; }
export interface Email extends EmailMetadata { subject: string; from: string[]; to: string[]; replyTo: string[]; messageId?: string | undefined; references: string[]; text: string; truncated: boolean; flags: string[]; attachments: { name: string; type: string; size: number }[]; }
export interface Search { mailbox: string; text?: string | undefined; from?: string | undefined; subject?: string | undefined; seen?: boolean | undefined; limit: number; }
export interface Mailbox { path: string; specialUse?: string | undefined; }
export interface TrashSnapshot { mailbox: string; uidValidity: string; count: number; uidDigest: string; }
export interface MailGateway {
  health(): Promise<void>;
  mailboxes(): Promise<Mailbox[]>;
  search(query: Search): Promise<unknown[]>;
  read(ref: MessageRef): Promise<Email>;
  metadata(ref: MessageRef): Promise<EmailMetadata>;
  draft(message: Outgoing): Promise<unknown>;
  send(message: Outgoing): Promise<unknown>;
  move(ref: MessageRef, destination: string): Promise<unknown>;
  mark(ref: MessageRef, seen: boolean): Promise<unknown>;
  trash(): Promise<string>;
  trashSnapshot(): Promise<TrashSnapshot>;
  emptyTrash(snapshot: TrashSnapshot): Promise<unknown>;
}
export class SafeError extends Error {}
