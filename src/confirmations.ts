import { createHash, randomUUID } from 'node:crypto';
import { SafeError } from './contracts.js';
interface Pending { digest: string; expires: number; }
export class Confirmations {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly ttlMs: number, private readonly now = Date.now) {}
  private digest(action: unknown): string { return createHash('sha256').update(JSON.stringify(action)).digest('hex'); }
  issue(action: unknown): string {
    for (const [key,value] of this.pending) if (value.expires <= this.now()) this.pending.delete(key);
    if (this.pending.size >= 100) throw new SafeError('Too many pending confirmations. Try again later.');
    const nonce = randomUUID(); this.pending.set(nonce, { digest: this.digest(action), expires: this.now() + this.ttlMs }); return nonce;
  }
  consume(nonce: string, action: unknown): void {
    const pending = this.pending.get(nonce); this.pending.delete(nonce);
    if (!pending || pending.expires <= this.now() || pending.digest !== this.digest(action)) throw new SafeError('Confirmation expired, already used, or action parameters changed. Request a new preview.');
  }
  cancel(nonce: string): void { this.pending.delete(nonce); }
}
