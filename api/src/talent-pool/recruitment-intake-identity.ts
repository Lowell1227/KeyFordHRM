export interface IntakeIdentitySource { id:string;candidateDraft?:unknown;parseStatus?:string;parseResult?:unknown }
export interface PersonIdentity {name:string;phone:string;email:string}
export interface IntakeIdentityCheck {allowed:boolean;issues:string[];identities:Array<{id:string;name:string;phoneMasked:string;emailMasked:string}>}
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const clean=(value:unknown)=>typeof value==='string'?value.normalize('NFKC').trim():'';
export function normalizeIdentityName(value:unknown){return clean(value).replace(/\s+/gu,'').toLocaleLowerCase('en-US');}
function phone(value:unknown){const text=clean(value).replace(/[\s()-]/g,'').replace(/^\+?86(?=1\d{10}$)/,'');return /^1\d{10}$/.test(text)?text:'';}
function email(value:unknown){const text=clean(value).toLowerCase();return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)&&!/@([^@]+\.)?(zhipin|51job|liepin|zhaopin)\.com$/.test(text)?text:'';}
export function personIdentity(value:unknown):PersonIdentity{const fields=object(value);return {name:clean(fields.name),phone:phone(fields.phone),email:email(fields.email)};}
export function intakeIdentity(row:IntakeIdentitySource):PersonIdentity{
  const draft=object(row.candidateDraft),parsed=row.parseStatus==='succeeded'?object(object(row.parseResult).fields):{};
  return personIdentity(Object.fromEntries(['name','phone','email'].map(key=>[key,Object.prototype.hasOwnProperty.call(draft,key)?draft[key]:parsed[key]])));
}
export function checkIntakeIdentity(rows:IntakeIdentitySource[],target?:unknown):IntakeIdentityCheck{
  const identities=rows.map(row=>({id:row.id,...intakeIdentity(row)}));const people=target?[...identities,{id:'target',...personIdentity(target)}]:identities;const issues:string[]=[];
  if(!people.length||people.some(person=>!person.name))issues.push('身份信息不足：请先核对每份投递的姓名。');
  if(new Set(people.map(person=>normalizeIdentityName(person.name)).filter(Boolean)).size>1)issues.push('姓名不一致，禁止合并；请分别入库或先更正核实后的身份信息。');
  if(new Set(people.map(person=>person.phone).filter(Boolean)).size>1)issues.push('手机号不一致，禁止合并；请先核实各份投递及所选人才。');
  if(new Set(people.map(person=>person.email).filter(Boolean)).size>1)issues.push('个人邮箱不一致，禁止合并；请先核实各份投递及所选人才。');
  const contacts=(person:PersonIdentity)=>[person.phone?'phone:'+person.phone:'',person.email?'email:'+person.email:''].filter(Boolean);
  if(!people.length||!contacts(people[0]).some(contact=>people.every(person=>contacts(person).includes(contact))))issues.push('缺少共同的有效手机号或个人邮箱，暂不能合并；请先逐份核对简历。');
  return {allowed:issues.length===0,issues,identities:identities.map(person=>({id:person.id,name:person.name,phoneMasked:person.phone?person.phone.slice(0,3)+'****'+person.phone.slice(-4):'未核对',emailMasked:person.email?person.email[0]+'***@'+person.email.split('@')[1]:'未核对'}))};
}
