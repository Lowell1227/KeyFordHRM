import {classifyFiling,filingNameHint} from './recruitment-intake-matching';
const person={name:'虚构匹配甲',phone:'19900000701',email:'fictional-match@example.invalid'};
const row=(id:string,fields:unknown=person)=>({id,candidateDraft:fields,parseStatus:'idle',parseResult:null});
const target=(fields={})=>({id:'target',...person,...fields});
describe('recruitment filing decisions',()=>{
  it('finds one strict identity and returns only masked decision evidence',()=>{const result=classifyFiling([row('a'),row('b')],[target()]);expect(result).toMatchObject({kind:'existing',matchedCandidateId:'target',canCreate:false});expect(JSON.stringify(result)).not.toContain(person.phone);expect(JSON.stringify(result)).not.toContain(person.email);});
  it('uses title names to recall only, never as verified identities',()=>{const source={...row('a',{}),subject:person.name+' | 8年，应聘设计师'};expect(filingNameHint(source)).toBe(person.name);expect(classifyFiling([source],[target()])).toMatchObject({kind:'unidentified',canCreate:false});});
  it('treats fuzzy names as review candidates and never auto appends by name',()=>{expect(classifyFiling([row('a')],[target({phone:'19900000702',email:null})])).toMatchObject({kind:'review',canCreate:true,matchedCandidateId:null});});
  it('never allows another-person creation when a personal contact already belongs to a conflicting identity',()=>{expect(classifyFiling([row('a')],[target({name:'虚构匹配乙'})])).toMatchObject({kind:'review',canCreate:false,matchedCandidateId:null});});
  it('requires identity conflict resolution before either filing action',()=>{expect(classifyFiling([row('a'),row('b',{...person,name:'虚构不同人'})],[])).toMatchObject({kind:'conflict',canCreate:false});});
  it('does not call absence when results are truncated',()=>{expect(classifyFiling([row('a')],[],true)).toMatchObject({kind:'review',canCreate:false,limited:true});});
  it('does not reuse cleared manual identity or failed parse output',()=>{const source={id:'a',candidateDraft:{name:null},parseStatus:'succeeded',parseResult:{fields:person}};expect(classifyFiling([source],[target()]).kind).toBe('unidentified');expect(classifyFiling([{id:'b',parseStatus:'failed',parseResult:{fields:person}}],[]).kind).toBe('unidentified');});
  it('requires a phone for creation but can match existing people by personal email',()=>{expect(classifyFiling([row('a',{name:person.name,email:person.email})],[]).kind).toBe('unidentified');expect(classifyFiling([row('a',{name:person.name,email:person.email})],[target()]).kind).toBe('existing');});
  it('never uses platform mailboxes as personal identity',()=>{const source=row('a',{name:person.name,email:'cv@notice.zhipin.com'});expect(classifyFiling([source],[target({email:'cv@notice.zhipin.com'})]).kind).toBe('unidentified');});
});
