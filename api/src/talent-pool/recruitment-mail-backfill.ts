import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';
import { isISO8601, isUUID } from 'class-validator';

export interface ApprovedMailBackfill { v:1;j:string;m:string;k:string;f:string;u:string;valid:string;a:number;z:number }
const invalid=():never=>{throw new BadRequestException('历史补读范围或进度无效，请核对批准的读取任务');};
export function backfillStateId(requestId:string){if(!isUUID(requestId))invalid();return 'h'+createHash('sha256').update(requestId).digest('hex').slice(0,19);}
export function decodeBackfillCursor(value:string):{scope:ApprovedMailBackfill;inner?:string}{
  try{
    if(!value||value.length>1000||!/^[A-Za-z0-9_-]+$/.test(value))invalid();
    const parsed=JSON.parse(Buffer.from(value,'base64url').toString()),{c,...scope}=parsed;
    if(Object.keys(scope).sort().join(',')!=='a,f,j,k,m,u,v,valid,z'||scope.v!==1||!isUUID(scope.j)||
      !/^recruitment-mail(?::[a-f0-9-]{36})?$/.test(scope.m)||!new RegExp('^'+scope.m+'\\|(?:alimail|qq|netease163|netease126):[a-f0-9]{64}$').test(scope.k)||
      !/^[1-9]\d{0,19}$/.test(scope.valid)||!Number.isSafeInteger(scope.a)||!Number.isSafeInteger(scope.z)||scope.a<0||scope.z<scope.a||scope.z>0xffffffff)invalid();
    for(const date of [scope.f,scope.u])if(typeof date!=='string'||!date.endsWith('Z')||!isISO8601(date,{strict:true,strictSeparator:true})||!Number.isFinite(Date.parse(date)))invalid();
    const span=Date.parse(scope.u)-Date.parse(scope.f);if(span<0||span>7*86400000)invalid();
    if(c!==undefined&&(typeof c!=='string'||!c||c.length>400||!/^[A-Za-z0-9_-]+$/.test(c)))invalid();
    return {scope,...(c?{inner:c}:{})};
  }catch{return invalid();}
}
export function encodeBackfillCursor(scope:ApprovedMailBackfill,inner?:string){
  const value=Buffer.from(JSON.stringify({...scope,...(inner?{c:inner}:{})})).toString('base64url');decodeBackfillCursor(value);return value;
}
