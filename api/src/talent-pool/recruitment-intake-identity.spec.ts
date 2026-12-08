import { checkIntakeIdentity, intakeIdentity } from './recruitment-intake-identity';
const person={name:'虚构候选甲',phone:'19900000101',email:'fictional@example.invalid'};
const row=(id:string,fields:Record<string,unknown>=person)=>({id,candidateDraft:fields,parseStatus:'idle',parseResult:null});
describe('intake same-person identity gate',()=>{
  it('accepts the same verified name and personal contact after harmless formatting',()=>{expect(checkIntakeIdentity([row('a'),row('b',{...person,phone:'+86 199-0000-0101',email:'FICTIONAL@example.invalid'})],person).allowed).toBe(true);});
  it.each(['name','phone','email'])('rejects a known %s conflict even with another matching contact',field=>{expect(checkIntakeIdentity([row('a'),row('b',{...person,[field]:field==='name'?'虚构候选乙':field==='phone'?'19900000102':'other@example.invalid'})],person).allowed).toBe(false);});
  it('does not treat the same name as identity evidence',()=>{expect(checkIntakeIdentity([row('a',{name:person.name}),row('b',{name:person.name})]).allowed).toBe(false);});
  it('rejects a mismatched existing talent',()=>{expect(checkIntakeIdentity([row('a')],{...person,name:'虚构其他人才'}).allowed).toBe(false);});
  it('never uses shared platform addresses, subject, sender or file matches as identity proof',()=>{expect(checkIntakeIdentity([row('a',{name:person.name,email:'cv@notice.zhipin.com'}),row('b',{name:person.name,email:'cv@notice.zhipin.com'})]).allowed).toBe(false);});
  it('requires a common contact for all rows rather than transitive matches',()=>{expect(checkIntakeIdentity([row('a',{name:person.name,phone:person.phone}),row('b',person),row('c',{name:person.name,email:person.email})]).allowed).toBe(false);});
  it('uses successful parse fields only when a manual correction is absent',()=>{expect(intakeIdentity({id:'a',parseStatus:'succeeded',parseResult:{fields:person},candidateDraft:{name:'人工更正'}}).name).toBe('人工更正');expect(intakeIdentity({id:'a',parseStatus:'failed',parseResult:{fields:person}}).phone).toBe('');});
  it('rejects missing identity and masks contacts in the response',()=>{const result=checkIntakeIdentity([row('a'),row('b',{})]);expect(result.allowed).toBe(false);expect(JSON.stringify(result)).not.toContain(person.phone);expect(JSON.stringify(result)).not.toContain(person.email);});
});
