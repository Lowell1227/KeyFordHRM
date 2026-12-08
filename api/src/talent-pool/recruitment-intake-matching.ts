import { Prisma } from '@prisma/client';
import { checkIntakeIdentity, intakeIdentity, normalizeIdentityName, personIdentity, IntakeIdentitySource } from './recruitment-intake-identity';

export type FilingSource=IntakeIdentitySource&{subject?:string|null};
export interface FilingCandidate {id:string;name:string;phone:string;email:string|null}
export interface FilingCheck {
  kind:'existing'|'new'|'review'|'unidentified'|'conflict';message:string;canCreate:boolean;matchedCandidateId:string|null;limited:boolean;
  uneditableSourceIds?:string[];
  identities:ReturnType<typeof checkIntakeIdentity>['identities'];
  matches:Array<{id:string;name:string;phoneMasked:string;emailMasked:string;reason:'phone'|'email'|'name';compatible:boolean}>;
}
export function filingNameHint(row:FilingSource){
  const known=intakeIdentity(row).name;
  // Subject text is a recall hint only; it never becomes a verified identity.
  return normalizeIdentityName(known||row.subject?.match(/^\s*([\p{Script=Han}·]{2,12})\s*[|｜]/u)?.[1]||'');
}
function similarName(name:string,hint:string){return !!hint&&(name.includes(hint)||/^[\p{Script=Han}·]{3,12}$/u.test(hint)&&name.startsWith(hint[0])&&name.endsWith(hint.at(-1)!));}
export function classifyFiling(rows:FilingSource[],allCandidates:FilingCandidate[],limited=false,originalIds:string[]=[]):FilingCheck{
  const sourceCheck=checkIntakeIdentity(rows),people=rows.map(intakeIdentity),hints=rows.map(filingNameHint).filter(Boolean);
  const known=allCandidates.map(candidate=>({candidate,identity:personIdentity(candidate)}));
  const contact=(identity:ReturnType<typeof personIdentity>)=>people.some(p=>!!p.phone&&p.phone===identity.phone||!!p.email&&p.email===identity.email);
  const hits=known.filter(({identity})=>contact(identity)||hints.some(hint=>similarName(normalizeIdentityName(identity.name),hint)));
  const exact=hits.filter(({identity})=>contact(identity));
  const strict=exact.filter(({candidate})=>checkIntakeIdentity(rows,candidate).allowed);
  const matches=hits.slice(0,5).map(({candidate,identity})=>({id:candidate.id,name:candidate.name,
    phoneMasked:identity.phone?identity.phone.slice(0,3)+'****'+identity.phone.slice(-4):'未填写',
    emailMasked:identity.email?identity.email[0]+'***@'+identity.email.split('@')[1]:'未填写',
    reason:(people.some(p=>!!p.phone&&p.phone===identity.phone)?'phone':people.some(p=>!!p.email&&p.email===identity.email)?'email':'name') as 'phone'|'email'|'name',
    compatible:checkIntakeIdentity(rows,candidate).allowed}));
  const base={canCreate:false,matchedCandidateId:null,limited,identities:sourceCheck.identities,matches};
  if(!sourceCheck.allowed){
    const conflict=['name','phone','email'].some(key=>new Set(people.map(p=>key==='name'?normalizeIdentityName(p.name):p[key as 'phone'|'email']).filter(Boolean)).size>1);
    const uneditableSourceIds=rows.filter(row=>originalIds.includes(row.id)&&(!checkIntakeIdentity([row]).allowed||checkIntakeIdentity([rows[0]]).allowed&&!checkIntakeIdentity([rows[0],row]).allowed)).map(row=>row.id);
    return {...base,kind:conflict?'conflict':'unidentified',...(uneditableSourceIds.length?{uneditableSourceIds}:{}),message:uneditableSourceIds.length?'原关联投递身份不全或冲突，不能在此直接更改。请查看关联记录，按历史资料更正后再办理。':sourceCheck.issues[0]};
  }
  if(limited)return {...base,kind:'review',message:'疑似人才较多，请补全个人联系方式后重新检查，暂不自动办理。'};
  if(strict.length===1&&exact.length===1)return {...base,kind:'existing',matchedCandidateId:strict[0].candidate.id,message:'已匹配到同一人才'};
  if(exact.length)return {...base,kind:'review',message:strict.length>1?'联系方式匹配到多个人才，请补全身份后重新检查。':'已有相同联系方式的档案，但身份信息不一致，请核对后处理。'};
  const canCreate=!!people[0]?.phone;
  if(hits.length)return {...base,kind:'review',canCreate,message:'找到疑似人才，请核对身份；模糊命中不会直接合并。'};
  if(!canCreate)return {...base,kind:'unidentified',message:'新建人才需要有效手机号，请先补全本次简历。'};
  return {...base,kind:'new',canCreate:true,message:'未发现已有同人，可新建人才'};
}
export async function searchFilingCandidates(tx:Pick<Prisma.TransactionClient,'$queryRaw'>,rows:FilingSource[]){
  const people=rows.map(intakeIdentity),phones=[...new Set(people.map(p=>p.phone).filter(Boolean))],emails=[...new Set(people.map(p=>p.email).filter(Boolean))];
  const hints=[...new Set(rows.map(filingNameHint).filter(Boolean))];
  if(!phones.length&&!emails.length&&!hints.length)return {items:[] as FilingCandidate[],limited:false};
  const exact=Prisma.sql`false ${phones.length?Prisma.sql`OR phone IN (${Prisma.join(phones)})`:Prisma.empty} ${emails.length?Prisma.sql`OR lower(email) IN (${Prisma.join(emails)})`:Prisma.empty}`;
  const normalized=Prisma.sql`lower(regexp_replace(normalize(name,NFKC),'[[:space:]]+','','g'))`;
  const escape=(value:string)=>value.replace(/[\\%_]/g,'\\$&');
  const patterns=hints.flatMap(hint=>[Prisma.sql`${normalized} LIKE ${'%'+escape(hint)+'%'}`,...(/^[\p{Script=Han}·]{3,12}$/u.test(hint)?[Prisma.sql`${normalized} LIKE ${escape(hint[0])+'%'+escape(hint.at(-1)!)}`]:[])]);
  const items=await tx.$queryRaw<FilingCandidate[]>`SELECT id,name,phone,email,(${exact}) AS contact_match FROM talent_candidates WHERE deleted_at IS NULL AND (${exact} ${patterns.length?Prisma.sql`OR (${Prisma.join(patterns,' OR ')})`:Prisma.empty}) ORDER BY contact_match DESC,name,id LIMIT 201`;
  return {items:items.slice(0,200),limited:items.length>200};
}
