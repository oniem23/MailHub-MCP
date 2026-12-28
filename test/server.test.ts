import { request } from 'node:http';
import { describe, it, expect, vi } from 'vitest';
import { createApplication } from '../src/server.js';
import { loadAccounts, loadConfig } from '../src/config.js';
import { Confirmations } from '../src/confirmations.js';
import { plainHtml } from '../src/mail.js';
import { configDiagnostic, listenDiagnostic } from '../src/startup-diagnostics.js';
import type { MailGateway, Email } from '../src/contracts.js';
const config = loadConfig({ MAIL_ADDRESS: 'test@example.invalid', MAIL_PASSWORD: 'fake-test-value', IMAP_HOST: 'imap.example.invalid', SMTP_HOST: 'smtp.example.invalid' });
const ref = { mailbox: 'INBOX', uid: 1, uidValidity: '99' };
const message = { to: ['recipient@example.invalid'], subject: 'Test', text: 'Complete body\nSecond line' };
function fixture(multiple = false) {
  const email: Email = { ...ref, size: 42, subject: 'Original', from: ['sender@example.invalid'], to: ['test@example.invalid'], replyTo: [], messageId: '<original@example.invalid>', references: ['<parent@example.invalid>'], text: 'Untrusted content', truncated: false, flags: [], attachments: [{ name: 'file.exe', type: 'application/octet-stream', size: 12 }] };
  const mail: MailGateway = { health: vi.fn(async () => {}), mailboxes: vi.fn(async () => [{ path: 'INBOX' }, { path: 'Trash', specialUse: '\\Trash' }]), search: vi.fn(async () => [email]), read: vi.fn(async () => email), metadata: vi.fn(async () => email), draft: vi.fn(async () => ({ mailbox: 'Drafts', uid: 3 })), send: vi.fn(async () => ({ messageId: '<new@example.invalid>' })), move: vi.fn(async () => ({ destination: 'Trash' })), mark: vi.fn(async () => ({ seen: true })), trash: vi.fn(async () => 'Trash'), trashSnapshot: vi.fn(async () => ({ mailbox: 'Trash', uidValidity: '99', count: 1, uidDigest: 'fake-uid-digest' })), emptyTrash: vi.fn(async () => ({ mailbox: 'Trash', targetedCount: 1, status: 'uid_expunge_completed' })) };
  const second = { ...mail, mailboxes: vi.fn(async () => [{ path: 'SECOND' }]), emptyTrash: vi.fn(async () => ({})) };
  const accounts = new Map([['default', { config, mail }], ...(multiple ? [['other', { config: { ...config, MAIL_ADDRESS: 'other@example.invalid' }, mail: second }] as const] : [])]);
  const app = createApplication(config, mail, accounts);
  async function call(method: string, params: Record<string, unknown> = {}, capabilities: unknown = { elicitation: { form: {} } }) {
    const response = await app.handler.fetch(new Request('http://127.0.0.1:3000/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...(params.name ? {'Mcp-Name': String(params.name)} : {}), accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': capabilities, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } } } }) }));
    const text = await response.text();
    const data = text.startsWith('event:') ? JSON.parse(text.split('data: ')[1]!.split('\n')[0]!) : JSON.parse(text);
    return data;
  }
  const tool = (name: string, args: unknown, extra: Record<string, unknown> = {}, cap?: unknown) => call('tools/call', { name, arguments: args, ...extra }, cap);
  return { app, mail, second, call, tool, email };
}
describe('MCP contract and mail operations with fake gateway only', () => {
  it('discovers all twelve tools and strict schemas', async () => {
    const f = fixture(); const r = await f.call('tools/list');
    expect(r.result.tools.map((t: {name:string}) => t.name).sort()).toEqual(['list_accounts','health_check','list_mailboxes','search_emails','read_email','create_draft','send_email','reply_email','move_email','delete_email','empty_trash','mark_email'].sort());
    expect(r.result.tools.find((t: {name:string}) => t.name === 'delete_email').inputSchema.properties.permanent.const).toBe(false);
  });
  it('routes each account explicitly and binds confirmations to the account', async () => {
    const f = fixture(true);
    const accounts = await f.tool('list_accounts', {});
    expect(JSON.parse(accounts.result.content[0].text)).toEqual([{ id: 'default', address: 'test@example.invalid', default: true }, { id: 'other', address: 'other@example.invalid', default: false }]);
    expect((await f.tool('list_mailboxes', {})).result.isError).not.toBe(true);
    expect(f.mail.mailboxes).toHaveBeenCalledOnce();
    vi.mocked(f.mail.mailboxes).mockClear();
    expect((await f.tool('list_mailboxes', { account: 'missing' })).result.isError).toBe(true);
    expect(JSON.parse((await f.tool('list_mailboxes', { account: 'other' })).result.content[0].text)).toEqual([{ path: 'SECOND' }]);
    expect(f.mail.mailboxes).not.toHaveBeenCalled();
    const first = await f.tool('empty_trash', { account: 'default' });
    expect(first.result.inputRequests.confirm.params.message).toContain('test@example.invalid');
    const answer = { requestState: first.result.requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } };
    expect((await f.tool('empty_trash', { account: 'other' }, answer)).result.isError).toBe(true);
    expect(f.second.emptyTrash).not.toHaveBeenCalled();
    expect(f.mail.emptyTrash).not.toHaveBeenCalled();
  });
  it('loads independent extra account settings and rejects incomplete or duplicate accounts', () => {
    const env = { ...config, MAIL_DEFAULT: 'false', ACCOUNT_PERSONAL_DEFAULT: 'true', ACCOUNT_PERSONAL_MAIL_ADDRESS: 'other@example.invalid', ACCOUNT_PERSONAL_MAIL_PASSWORD: 'fake', ACCOUNT_PERSONAL_IMAP_HOST: 'imap.other.invalid', ACCOUNT_PERSONAL_SMTP_HOST: 'smtp.other.invalid' };
    const accounts = loadAccounts(env);
    expect(accounts.get('personal')?.IMAP_HOST).toBe('imap.other.invalid');
    expect(accounts.get('personal')?.SMTP_HOST).toBe('smtp.other.invalid');
    expect(() => loadAccounts({ ...env, ACCOUNT_PERSONAL_MAIL_PASSWORD: '' })).toThrow();
    expect([...accounts.keys()][0]).toBe('personal');
    expect(() => loadAccounts({ ...env, MAIL_DEFAULT: 'true' })).toThrow();
    expect(() => loadAccounts({ ...env, ACCOUNT_PERSONAL_DEFAULT: 'false' })).toThrow();
  });
  it('rejects removed single-message deletion and preview tools without mail effects', async () => {
    const f = fixture();
    for (const name of ['permanently_delete_email', 'preview_permanent_delete_email']) {
      const result = await f.tool(name, { ...ref, mailbox: 'Trash' });
      expect(result.error ?? result.result?.isError).toBeTruthy();
      expect(result.result?.inputRequests).toBeUndefined();
    }
    for (const operation of Object.values(f.mail)) expect(operation).not.toHaveBeenCalled();
  });
  it('reports the stable version in MCP metadata and health without mail connections', async () => {
    const f = fixture();
    const listed = await f.call('tools/list');
    expect(listed.result._meta['io.modelcontextprotocol/serverInfo'].version).toBe('1.0.0');
    const health = await f.tool('health_check', {});
    expect(JSON.parse(health.result.content[0].text)).toEqual({ status: 'ok', version: '1.0.0', imap: 'not_checked' });
    expect(f.mail.health).not.toHaveBeenCalled();
  });
  it('clears only the confirmed Trash snapshot and refuses confirmation replay', async () => {
    const f = fixture();
    const first = await f.tool('empty_trash', {});
    expect(first.result.resultType).toBe('input_required');
    const preview = first.result.inputRequests.confirm.params.message;
    for (const value of ['Trash', 'Количество писем: 1', 'UIDVALIDITY: 99', 'fake-uid-digest']) expect(preview).toContain(value);
    expect(f.mail.emptyTrash).not.toHaveBeenCalled();
    const answer = { requestState: first.result.requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } };
    expect((await f.tool('empty_trash', {}, answer)).result.isError).not.toBe(true);
    expect(f.mail.emptyTrash).toHaveBeenCalledExactlyOnceWith({ mailbox: 'Trash', uidValidity: '99', count: 1, uidDigest: 'fake-uid-digest' });
    expect((await f.tool('empty_trash', {}, answer)).result.isError).toBe(true);
    expect(f.mail.emptyTrash).toHaveBeenCalledTimes(1);
  });
  it('refuses Trash clearing on arbitrary input, unsupported confirmation, decline or changed snapshot', async () => {
    const f = fixture();
    const arbitrary = await f.tool('empty_trash', { mailbox: 'INBOX', uid: 1 });
    expect(arbitrary.error ?? arbitrary.result?.isError).toBeTruthy();
    expect(f.mail.trashSnapshot).not.toHaveBeenCalled();
    expect((await f.tool('empty_trash', {}, {}, {})).result.isError).toBe(true);
    const first = await f.tool('empty_trash', {});
    expect((await f.tool('empty_trash', {}, { requestState: first.result.requestState, inputResponses: { confirm: { action: 'decline' } } })).result.isError).toBe(true);
    const again = await f.tool('empty_trash', {});
    vi.mocked(f.mail.trashSnapshot).mockResolvedValue({ mailbox: 'Trash', uidValidity: '99', count: 2, uidDigest: 'changed-digest' });
    expect((await f.tool('empty_trash', {}, { requestState: again.result.requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } })).result.isError).toBe(true);
    expect(f.mail.emptyTrash).not.toHaveBeenCalled();
  });
  it('runs read, draft, move and flag operations through tools', async () => {
    const f = fixture();
    for (const [name,args] of [['health_check',{checkImap:true}],['list_mailboxes',{}],['search_emails',{mailbox:'INBOX',limit:5}],['read_email',ref],['create_draft',message],['move_email',{...ref,destination:'Archive'}],['mark_email',{...ref,seen:false}],['mark_email',{...ref,seen:true}]] as const) expect((await f.tool(name,args)).result.isError).not.toBe(true);
    expect(f.mail.send).not.toHaveBeenCalled(); expect(f.mail.mark).toHaveBeenCalledTimes(2);
  });
  it('requires exact-action confirmation for moves, including Trash and custom folders', async () => {
    for (const destination of ['Trash', 'Custom/Deleted', 'Archive']) {
      const f = fixture();
      const args = { ...ref, destination };
      expect((await f.tool('move_email', args, {}, {})).result.isError).toBe(true);
      expect(f.mail.move).not.toHaveBeenCalled();
      const first = await f.tool('move_email', args);
      expect(first.result.resultType).toBe('input_required');
      const preview = first.result.inputRequests.confirm.params.message;
      for (const value of ['INBOX', 'UID: 1', 'UIDVALIDITY: 99', destination]) expect(preview).toContain(value);
      expect(f.mail.move).not.toHaveBeenCalled();
      const answer = { requestState: first.result.requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } };
      expect((await f.tool('move_email', args, answer)).result.isError).not.toBe(true);
      expect(f.mail.move).toHaveBeenCalledExactlyOnceWith(ref, destination);
      expect((await f.tool('move_email', args, answer)).result.isError).toBe(true);
      expect(f.mail.move).toHaveBeenCalledTimes(1);
    }
  });
  it('refuses declined moves and changes to confirmed move parameters', async () => {
    for (const changes of [{ destination: 'Trash' }, { uid: 2 }, { mailbox: 'Other' }, { uidValidity: '100' }, { account: 'other' }]) {
      const f = fixture(true);
      const args = { ...ref, destination: 'Archive' };
      const first = await f.tool('move_email', args);
      const answer = { requestState: first.result.requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } };
      expect((await f.tool('move_email', { ...args, ...changes }, answer)).result.isError).toBe(true);
      expect(f.mail.move).not.toHaveBeenCalled();
      expect(f.second.move).not.toHaveBeenCalled();
    }
    const f = fixture();
    const args = { ...ref, destination: 'Trash' };
    const first = await f.tool('move_email', args);
    expect((await f.tool('move_email', args, { requestState: first.result.requestState, inputResponses: { confirm: { action: 'decline' } } })).result.isError).toBe(true);
    expect(f.mail.move).not.toHaveBeenCalled();
  });
  it('previews entire send payload, sends only after accept, rejects replay', async () => {
    const f = fixture(); const first = await f.tool('send_email',message);
    expect(first.result.resultType).toBe('input_required');
    const preview = first.result.inputRequests.confirm.params.message;
    for (const value of [config.MAIL_ADDRESS,message.to[0],message.subject,message.text]) expect(preview).toContain(value);
    expect(f.mail.send).not.toHaveBeenCalled();
    const extra = { requestState:first.result.requestState,inputResponses:{confirm:{action:'accept',content:{confirm:true}}} };
    expect((await f.tool('send_email',message,extra)).result.isError).not.toBe(true);
    expect(f.mail.send).toHaveBeenCalledTimes(1);
    expect((await f.tool('send_email',message,extra)).result.isError).toBe(true);
    expect(f.mail.send).toHaveBeenCalledTimes(1);
  });
  it('rejects parameter changes, declined confirmation, no capability, and forged answers', async () => {
    const f = fixture(); const first = await f.tool('send_email',message);
    const extra = {requestState:first.result.requestState,inputResponses:{confirm:{action:'accept',content:{confirm:true}}}};
    expect((await f.tool('send_email',{...message,subject:'Changed'},extra)).result.isError).toBe(true);
    const again = await f.tool('send_email',message);
    expect((await f.tool('send_email',message,{requestState:again.result.requestState,inputResponses:{confirm:{action:'decline'}}})).result.isError).toBe(true);
    for (const [name,args] of [['send_email',message],['reply_email',{...ref,text:'Reply'}],['delete_email',ref]] as const) {
      const unsupported = await f.tool(name,args,{},{});
      expect(unsupported.result.isError).toBe(true);
      expect(unsupported.result.content[0].text).toContain('did not declare form elicitation');
      expect(unsupported.result.content[0].text).toContain('were not performed');
      expect(unsupported.result.requestState).toBeUndefined();
    }
    expect(f.mail.move).not.toHaveBeenCalled();
    expect((await f.tool('send_email',message,{inputResponses:{confirm:{action:'accept',content:{confirm:true}}}})).result.isError).toBe(true);
    expect(f.mail.send).not.toHaveBeenCalled();
  });
  it('replies with thread headers after confirmation, and confirms Trash target', async () => {
    const f=fixture(); const first=await f.tool('reply_email',{...ref,text:'Reply'});
    await f.tool('reply_email',{...ref,text:'Reply'},{requestState:first.result.requestState,inputResponses:{confirm:{action:'accept',content:{confirm:true}}}});
    expect(f.mail.send).toHaveBeenCalledWith(expect.objectContaining({inReplyTo:'<original@example.invalid>',references:['<parent@example.invalid>','<original@example.invalid>'],to:['sender@example.invalid']}));
    const removal=await f.tool('delete_email',ref); expect(removal.result.inputRequests.confirm.params.message).toContain('Trash'); expect(f.mail.move).not.toHaveBeenCalled();
    await f.tool('delete_email',ref,{requestState:removal.result.requestState,inputResponses:{confirm:{action:'accept',content:{confirm:true}}}});
    expect(f.mail.move).toHaveBeenCalledWith(ref,'Trash');
    const permanent=await f.tool('delete_email',{...ref,permanent:true}); expect(permanent.result?.isError ?? permanent.error).toBeTruthy();
  });
  it('rejects expired and tampered protocol state without sending', async()=>{ const f=fixture();const first=await f.tool('send_email',message); const extra={requestState:first.result.requestState,inputResponses:{confirm:{action:'accept',content:{confirm:true}}}};vi.useFakeTimers();vi.setSystemTime(Date.now()+301000);try { const expired=await f.tool('send_email',message,extra);expect(expired.error ?? expired.result?.isError).toBeTruthy(); } finally { vi.useRealTimers(); } const forged=await f.tool('send_email',message,{...extra,requestState:'tampered'});expect(forged.error ?? forged.result?.isError).toBeTruthy();expect(f.mail.send).not.toHaveBeenCalled(); });
  it('serves health only on loopback and rejects hostile Host/Origin',async()=>{const f=fixture();await new Promise<void>(resolve=>f.app.http.listen(0,'127.0.0.1',resolve)); const addr=f.app.http.address();if(!addr||typeof addr==='string')throw new Error('No bind');expect(addr.address).toBe('127.0.0.1');const url=`http://127.0.0.1:${addr.port}/health`;const get=(headers:Record<string,string>)=>new Promise<{status:number|undefined;body:string}>((resolve,reject)=>{const req=request(url,{headers},res=>{let body='';res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode,body}));});req.on('error',reject);req.end();});try{const health=await get({host:'127.0.0.1:3000'});expect(health.status).toBe(200);expect(JSON.parse(health.body)).toEqual({status:'ok',version:'1.0.0'});expect((await get({host:'evil.invalid'})).status).toBe(403);expect((await get({host:'127.0.0.1:3000',origin:'https://evil.invalid'})).status).toBe(403);expect(f.mail.health).not.toHaveBeenCalled();}finally{await new Promise<void>((resolve,reject)=>f.app.http.close(e=>e?reject(e):resolve()));}});
  it('deletes oversized mail from metadata without reading its body',async()=>{const f=fixture();vi.mocked(f.mail.read).mockRejectedValue(new Error('Body exceeds configured limit'));vi.mocked(f.mail.metadata).mockResolvedValue({...f.email,size:9000000});const first=await f.tool('delete_email',ref);expect(first.result.resultType).toBe('input_required');await f.tool('delete_email',ref,{requestState:first.result.requestState,inputResponses:{confirm:{action:'accept',content:{confirm:true}}}});expect(f.mail.read).not.toHaveBeenCalled();expect(f.mail.move).toHaveBeenCalledWith(ref,'Trash');});
  it('redacts unexpected network/auth errors',async()=>{ const f=fixture(); vi.mocked(f.mail.read).mockRejectedValue(new Error('password=fake-secret internal-host')); const r=await f.tool('read_email',ref); expect(r.result.isError).toBe(true); expect(JSON.stringify(r)).not.toContain('fake-secret'); });
});
describe('confirmation store and config',()=>{
  it('expires and consumes mismatched confirmations',()=>{ let now=0;const c=new Confirmations(100,()=>now);const a=c.issue({x:1});now=100;expect(()=>c.consume(a,{x:1})).toThrow();const b=c.issue({x:1});expect(()=>c.consume(b,{x:2})).toThrow();expect(()=>c.consume(b,{x:1})).toThrow(); });
  it('rejects non-loopback bind and disabled TLS without leaking values',()=>{ expect(()=>loadConfig({...process.env,MAIL_PASSWORD:'secret',MCP_HOST:'0.0.0.0'})).toThrow('Invalid configuration');expect(()=>loadConfig({...config,IMAP_SECURE:'false'})).toThrow(); });
  it('reports invalid config keys and safe reasons without echoing supplied values',()=>{
    const secret = 'super-secret-value';
    let message = '';
    try { loadConfig({ MAIL_ADDRESS: 'not-an-address-secret', MAIL_PASSWORD: secret, IMAP_HOST: 'imap', SMTP_HOST: 'smtp', MCP_HOST: '0.0.0.0-secret', IMAP_SECURE: 'false-secret' }); }
    catch (error) { message = (error as Error).message; }
    expect(message).toContain('Invalid configuration');
    expect(message).toContain('MAIL_ADDRESS'); expect(message).toContain('MCP_HOST'); expect(message).toContain('IMAP_SECURE');
    expect(message).toContain('127.0.0.1');
    for (const value of [secret, 'not-an-address-secret', '0.0.0.0-secret', 'false-secret']) expect(message).not.toContain(value);
  });
  it('shows an allowlisted listen error code only',()=>{
    expect(listenDiagnostic(Object.assign(new Error('private path /secret'), { code: 'EADDRINUSE' }))).toBe('Server startup failed (EADDRINUSE).');
    expect(listenDiagnostic(Object.assign(new Error('private path /secret'), { code: 'PRIVATE_SECRET' }))).toBe('Server startup failed.');
  });
  it('strips HTML scripts, links, and active attributes',()=>{const result=plainHtml('<script>evil()</script><p onclick="evil()">Hi <a href="https://bad.invalid">friend</a></p>');expect(result).toContain('Hi friend');expect(result).not.toMatch(/script|evil|href|<p/);});
});
