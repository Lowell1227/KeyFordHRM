import { backfillStateId, decodeBackfillCursor, encodeBackfillCursor } from './recruitment-mail-backfill';
const scope={v:1 as const,j:'11111111-1111-4111-8111-111111111111',m:'recruitment-mail',k:'recruitment-mail|alimail:'+ 'a'.repeat(64),f:'2037-01-01T00:00:00.000Z',u:'2037-01-08T00:00:00.000Z',valid:'2',a:100,z:120};
describe('approved backfill cursor',()=>{
 it('keeps immutable bounds and the inner progress within the existing cursor column',()=>{
  const encoded=encodeBackfillCursor(scope,'progress');expect(encoded.length).toBeLessThanOrEqual(1000);expect(decodeBackfillCursor(encoded)).toEqual({scope,inner:'progress'});expect(backfillStateId(scope.j)).toMatch(/^h[a-f0-9]{19}$/);
 });
 it.each([{v:2},{a:-1},{z:99},{u:'2037-01-09T00:00:00.000Z'},{m:'other'},{k:'arbitrary-source'},{valid:'x'}])('rejects malformed or widened scopes: %j',change=>{
  const bad=Buffer.from(JSON.stringify({...scope,...change})).toString('base64url');expect(()=>decodeBackfillCursor(bad)).toThrow();
 });
});
