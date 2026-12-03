import { EventEmitter } from 'events';
import { Readable } from 'stream';
import { createHash } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { ImapFlow } from 'imapflow';
import { RecruitmentMailboxGateway } from './recruitment-mail-gateway';
import { encodeBackfillCursor, type ApprovedMailBackfill } from './recruitment-mail-backfill';
jest.mock('imapflow', () => ({ ImapFlow: jest.fn() }));

it('preserves canonical identity and bounded single-mail recovery across the real history gateway', async () => {
  const downloaded: string[] = [];
  const raw = Buffer.from('Subject: Documents\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nName: Fictional Applicant\r\nEducation: Fictional College\r\n');
  class Client extends EventEmitter {
    async connect() {}
    close() {}
    async mailboxOpen() { return { path: 'INBOX', readOnly: true, exists: 3, uidValidity: 2n, uidNext: 14 }; }
    async search() { return [11, 12, 13]; }
    async *fetch(range: string) {
      const [a, z] = range.split(':').map(Number);
      for (const uid of [11, 12, 13]) if (uid >= a && uid <= z)
        yield { uid, internalDate: new Date('2037-01-07T00:00:00.000Z'), size: raw.length, envelope: { subject: '电子发票' }, bodyStructure: {} };
    }
    async download(uid: string) { downloaded.push(uid); return { content: Readable.from([raw]) }; }
  }
  jest.mocked(ImapFlow).mockImplementation(() => new Client() as unknown as ImapFlow);
  const cutover = '2037-01-06T00:00:00.000Z', account = 'fixture@example.invalid';
  const hash = createHash('sha256').update(JSON.stringify([account, 'INBOX', cutover])).digest('hex');
  const start = Buffer.from(JSON.stringify({ version: 1, scope: hash, validity: '2', after: 12 })).toString('base64url');
  const values = { RECRUITMENT_MAIL_ENABLED: true, RECRUITMENT_MAIL_ACCOUNT: account, RECRUITMENT_MAIL_PASSWORD: 'fictional', RECRUITMENT_MAIL_FOLDER: 'INBOX', RECRUITMENT_MAIL_AUTHORIZED_FROM: cutover, __inboxStartCursor: start };
  const gateway = new RecruitmentMailboxGateway({ get: () => undefined, mailboxConfigurations: () => [{ id: 'recruitment-mail', values }] } as unknown as ConfigService);
  const live = gateway.select('recruitment-mail');
  const range = await live.planBackfill('2037-01-01T00:00:00.000Z', '2037-01-08T00:00:00.000Z');
  const scope: ApprovedMailBackfill = { v: 1, j: '11111111-1111-4111-8111-111111111111', m: live.id, k: live.sourceKey, f: range.from, u: range.until, valid: range.validity, a: range.after, z: range.maxUid };
  const history = gateway.selectBackfill(scope);
  const first = await history.readPage({ cursor: encodeBackfillCursor(scope), limit: 2 });
  expect(first.messages.map(row => row.id.split(':').at(-1))).toEqual(['11', '12']);
  const last = await history.readPage({ cursor: first.nextCursor!, limit: 2 });
  expect(last.messages.map(row => row.id.split(':').at(-1))).toEqual(['13']);
  expect(last.nextCursor).toBeNull();
  expect(last.checkpointCursor).toBeTruthy();
  expect((await history.readPage({ cursor: last.checkpointCursor!, limit: 2 })).messages).toEqual([]);
  expect(downloaded).toEqual([]);
  const single = await history.readMessage(first.messages[0].id);
  expect(single.messages[0].id).toBe(first.messages[0].id);
  expect(single.mailboxKey).toBe(scope.k);
  expect(single.authorizedFrom).toBe(scope.f);
  expect(single.messages[0].bodyText).toContain('Fictional Applicant');
  expect(downloaded).toEqual(['11']);
  const normal = await live.readPage({ limit: 20 });
  expect(normal.messages).toHaveLength(1);
  expect(normal.messages[0].id).toBe(last.messages[0].id);
  expect(normal.mailboxKey).toBe(last.mailboxKey);
  expect(normal.authorizedFrom).toBe(cutover);
  await expect(history.readMessage(last.messages[0].id.replace(/:13$/, ':14'))).rejects.toMatchObject({ code: 'invalid_request' });
  expect(downloaded).toEqual(['11']);
  values.RECRUITMENT_MAIL_ACCOUNT = 'changed@example.invalid';
  expect(() => gateway.selectBackfill(scope)).toThrow('配置已变化');
});
