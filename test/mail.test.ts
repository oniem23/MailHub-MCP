import { describe, it, expect, vi, beforeEach } from 'vitest';
const f = vi.hoisted(() => ({ client: {} as Record<string, any>, transport: {} as Record<string, any> }));
vi.mock('imapflow', () => ({ ImapFlow: vi.fn(function(this: unknown) { return f.client; }) }));
vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn(() => f.transport) } }));
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { ImapSmtpGateway, truncateUtf8 } from '../src/mail.js';
import { loadConfig } from '../src/config.js';
const config=loadConfig({MAIL_ADDRESS:'test@example.invalid',MAIL_PASSWORD:'fake-value',IMAP_HOST:'imap.example.invalid',SMTP_HOST:'smtp.example.invalid'});
const ref={mailbox:'INBOX',uid:1,uidValidity:'99'};
beforeEach(()=>{f.client={ on:vi.fn(), connect:vi.fn(async()=>{}), logout:vi.fn(async()=>{}),close:vi.fn(),usable:true,noop:vi.fn(),getMailboxLock:vi.fn(async()=>({release:vi.fn()})),mailbox:{uidValidity:99n},capabilities:new Map([['MOVE',true]]),fetchOne:vi.fn(async()=>({uid:1,size:20,envelope:{subject:'Mail'},flags:new Set(),bodyStructure:{type:'multipart/mixed',childNodes:[{type:'text/plain',part:'1',size:4},{type:'application/octet-stream',part:'2',size:12,disposition:'attachment',dispositionParameters:{filename:'danger.exe'}}]},headers:Buffer.from('Message-ID: <x@example.invalid>\r\n')})),messageMove:vi.fn(async()=>({uidMap:new Map([[1,8]]),uidValidity:100n})),messageDelete:vi.fn(async()=>true),messageFlagsAdd:vi.fn(async()=>true),messageFlagsRemove:vi.fn(async()=>true),list:vi.fn(async()=>[{path:'Trash',specialUse:'\\Trash'},{path:'Drafts',specialUse:'\\Drafts'}]),append:vi.fn(async()=>({uid:4})),search:vi.fn(async()=>[1,2,3]),fetchAll:vi.fn(async()=>[])};f.transport={sendMail:vi.fn(async()=>({message:Buffer.from('draft'),messageId:'<new@example.invalid>',accepted:['recipient@example.invalid'],rejected:[]})),close:vi.fn()};});
describe('mail adapter, no sockets',()=>{
 it('uses TLS verification, disables logging, fetches selected text only',async()=>{const mail=new ImapSmtpGateway(config); const read=f.client.fetchOne;read.mockImplementation(async (_uid:string,q:Record<string,unknown>)=>q.bodyParts?{bodyParts:new Map([['1',Buffer.from('Body')]])}:({uid:1,size:20,envelope:{subject:'Mail'},flags:new Set(),bodyStructure:{type:'multipart/mixed',childNodes:[{type:'text/plain',part:'1',size:4},{type:'application/octet-stream',part:'2',size:12,disposition:'attachment',dispositionParameters:{filename:'danger.exe'}}]},headers:Buffer.from('Message-ID: <x@example.invalid>\r\n')}));const result=await mail.read(ref);expect(result.text).toContain('Body');expect(result.attachments[0]?.name).toBe('danger.exe');expect(ImapFlow).toHaveBeenCalledWith(expect.objectContaining({secure:true,tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},logger:false}));expect(read.mock.calls.some((c:any[])=>c[1].source)).toBe(false);expect(read.mock.calls.flatMap((c:any[])=>c[1].bodyParts??[])).toEqual([{key:'1',maxLength:1048576}]);});
 it('refuses oversized messages before fetching body',async()=>{f.client.fetchOne.mockResolvedValue({uid:1,size:1048577});await expect(new ImapSmtpGateway(config).read(ref)).rejects.toThrow('exceeds');expect(f.client.fetchOne).toHaveBeenCalledTimes(1);});
 it('refuses changed UIDVALIDITY and missing MOVE without fallback',async()=>{const mail=new ImapSmtpGateway(config);f.client.mailbox.uidValidity=100n;await expect(mail.move(ref,'Trash')).rejects.toThrow('UIDVALIDITY');f.client.mailbox.uidValidity=99n;f.client.capabilities.clear();await expect(mail.move(ref,'Trash')).rejects.toThrow('MOVE');expect(f.client.messageMove).not.toHaveBeenCalled();});
 it('moves using UID and native MOVE; never calls expunge or CLOSE',async()=>{const r=await new ImapSmtpGateway(config).move(ref,'Trash');expect(f.client.messageMove).toHaveBeenCalledWith('1','Trash',{uid:true});expect(r).toMatchObject({destination:'Trash',destinationUid:8});expect(f.client.close).not.toHaveBeenCalled();});
 it('clears only the full recognized Trash UID snapshot with UIDPLUS',async()=>{
   f.client.capabilities.set('UIDPLUS',true);
   const mail=new ImapSmtpGateway(config);const snapshot=await mail.trashSnapshot();
   expect(snapshot).toMatchObject({mailbox:'Trash',uidValidity:'99',count:3});
   expect(f.client.messageDelete).not.toHaveBeenCalled();
   expect(await mail.emptyTrash(snapshot)).toMatchObject({mailbox:'Trash',targetedCount:3,status:'uid_expunge_completed'});
   expect(f.client.messageDelete).toHaveBeenCalledExactlyOnceWith('1,2,3',{uid:true});
   expect(f.client.getMailboxLock).toHaveBeenCalledWith('Trash',{readOnly:true,acquireTimeout:15000});
   expect(f.client.getMailboxLock).toHaveBeenCalledWith('Trash',{acquireTimeout:15000});
 });
 it('refuses Trash clearing without UIDPLUS or with a changed folder, UIDVALIDITY or UID set',async()=>{
   const mail=new ImapSmtpGateway(config);
   await expect(mail.trashSnapshot()).rejects.toThrow('UIDPLUS');
   f.client.capabilities.set('UIDPLUS',true);const snapshot=await mail.trashSnapshot();
   await expect(mail.emptyTrash({...snapshot,mailbox:'INBOX'})).rejects.toThrow('folder changed');
   f.client.mailbox.uidValidity=100n;
   await expect(mail.emptyTrash(snapshot)).rejects.toThrow('contents changed');
   f.client.mailbox.uidValidity=99n;f.client.search.mockResolvedValue([1,2,4]);
   await expect(mail.emptyTrash(snapshot)).rejects.toThrow('contents changed');
   f.client.search.mockResolvedValue([1,2,3]);f.client.capabilities.clear();
   await expect(mail.emptyTrash(snapshot)).rejects.toThrow('UIDPLUS');
   expect(f.client.messageDelete).not.toHaveBeenCalled();
 });
 it('keeps empty Trash unchanged and reports uncertain clearing outcomes without retry',async()=>{
   f.client.capabilities.set('UIDPLUS',true);f.client.search.mockResolvedValue([]);
   const mail=new ImapSmtpGateway(config);const empty=await mail.trashSnapshot();
   expect(await mail.emptyTrash(empty)).toEqual({mailbox:'Trash',deleted:0});
   expect(f.client.messageDelete).not.toHaveBeenCalled();
   f.client.search.mockResolvedValue([1,2,3]);const snapshot=await mail.trashSnapshot();
   f.client.messageDelete.mockRejectedValue(new Error('fake-network-secret'));
   await expect(mail.emptyTrash(snapshot)).rejects.toThrow('do not retry automatically');
   expect(f.client.messageDelete).toHaveBeenCalledTimes(1);
 });
 it('creates a draft and sends with TLS and no URL/file access',async()=>{const mail=new ImapSmtpGateway(config);const message={from:config.MAIL_ADDRESS,to:['recipient@example.invalid'],subject:'Test',text:'Body'};await mail.draft(message);expect(f.client.append).toHaveBeenCalledWith('Drafts',expect.any(Buffer),['\\Draft']);await mail.send(message);expect(nodemailer.createTransport).toHaveBeenCalledWith(expect.objectContaining({secure:true,tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},disableFileAccess:true,disableUrlAccess:true}));});
 it('propagates unavailable IMAP errors for boundary sanitization and closes client',async()=>{f.client.connect.mockRejectedValue(new Error('fake-auth-error'));await expect(new ImapSmtpGateway(config).health()).rejects.toThrow();expect(f.client.logout).toHaveBeenCalled();});
 it('requests size before headers/structure and sets parser limits before connect',async()=>{await new ImapSmtpGateway(config).read(ref);expect(f.client.fetchOne.mock.calls[0][1]).toEqual({size:true});expect(ImapFlow).toHaveBeenLastCalledWith(expect.objectContaining({maxLiteralSize:1048576,maxResponseSize:1310720,maxLineLength:65536,maxResponseTokens:10000}));});
 it('reads metadata of oversized mail without body or BODYSTRUCTURE',async()=>{f.client.fetchOne.mockResolvedValue({size:9000000,envelope:{subject:'Huge'},headers:Buffer.from('Message-ID: <large@example.invalid>\r\n')});const metadata=await new ImapSmtpGateway(config).metadata(ref);expect(metadata.size).toBe(9000000);expect(metadata.subject).toBe('Huge');expect(f.client.fetchOne.mock.calls.map((c:any[])=>c[1])).toEqual([{size:true},{envelope:true,flags:true,headers:['message-id','references','in-reply-to']}]);});
 it('bounds MIME depth and node/part count',async()=>{let structure:any={type:'text/plain',part:'1'};for(let n=0;n<22;n++)structure={type:'multipart/mixed',childNodes:[structure]};f.client.fetchOne.mockResolvedValue({size:20,bodyStructure:structure});await expect(new ImapSmtpGateway(config).read(ref)).rejects.toThrow('complexity');f.client.fetchOne.mockResolvedValue({size:20,bodyStructure:{type:'multipart/mixed',childNodes:Array.from({length:33},(_,i)=>({type:'text/plain',part:String(i+1)}))}});await expect(new ImapSmtpGateway(config).read(ref)).rejects.toThrow('too many text');});
 it('applies one aggregate raw/UTF-8 output budget across multipart text',async()=>{const local={...config,MAX_MESSAGE_BYTES:8};f.client.fetchOne.mockImplementation(async(_uid:string,q:any)=>q.bodyParts?{bodyParts:new Map([[q.bodyParts[0].key,Buffer.from('😀')]])}:{size:8,bodyStructure:{type:'multipart/mixed',childNodes:[{type:'text/plain',part:'1',size:4},{type:'text/plain',part:'2',size:4},{type:'text/plain',part:'3',size:4}]}});const email=await new ImapSmtpGateway(local).read(ref);const parts=f.client.fetchOne.mock.calls.flatMap((c:any[])=>c[1].bodyParts??[]);expect(parts).toEqual([{key:'1',maxLength:8},{key:'2',maxLength:4}]);expect(Buffer.byteLength(email.text,'utf8')).toBeLessThanOrEqual(8);expect(email.text).not.toContain('�');expect(email.truncated).toBe(true);expect(truncateUtf8('é😀z',5)).toBe('é');});
 it('refuses duplicate special-use folders and accepts one explicit path',async()=>{f.client.list.mockResolvedValue([{path:'Trash1',specialUse:'\\Trash'},{path:'Trash2',specialUse:'\\Trash'},{path:'Drafts1',specialUse:'\\Drafts'},{path:'Drafts2',specialUse:'\\Drafts'}]);const mail=new ImapSmtpGateway(config);await expect(mail.trash()).rejects.toThrow('unambiguous');await expect(mail.draft({from:config.MAIL_ADDRESS,to:['recipient@example.invalid'],subject:'Draft',text:'Body'})).rejects.toThrow('unambiguous');expect(await new ImapSmtpGateway({...config,TRASH_MAILBOX:'Trash2'}).trash()).toBe('Trash2');});

});
