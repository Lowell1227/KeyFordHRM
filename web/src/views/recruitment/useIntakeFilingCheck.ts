import {computed,onBeforeUnmount,reactive,ref,watch} from 'vue';
import {useAuthStore} from '@/stores/auth.store';
import {recruitmentIntakesApi} from '@/api/recruitment-intakes.api';
import type {IntakeConfirm,IntakeFilingCheck,IntakeMergeRequest,RecruitmentIntake} from '@/types/recruitment-intake.types';
import type {TalentCandidateInput,TalentSourceChannel} from '@/types/talent.types';
import {intakeCanMerge,intakeError,intakeHasMaterial,validateIntakeDraft} from './intake-presentation';

export function filingIdentity(row:RecruitmentIntake){
  const draft=row.candidateDraft||{},parsed=row.parseStatus==='succeeded'?row.parseResult?.fields||{}:{};
  const value=(key:'name'|'phone'|'email')=>{const found=Object.prototype.hasOwnProperty.call(draft,key)?draft[key]:parsed[key];return typeof found==='string'?found.trim():'';};
  return {name:value('name'),phone:value('phone'),email:value('email'),sourceChannel:row.sourceChannel||''};
}
type Intent={kind:'merge';body:IntakeMergeRequest}|{kind:'confirm';id:string;body:IntakeConfirm};
export function useIntakeFilingCheck(props:{modelValue:boolean;rows:RecruitmentIntake[];enabled:boolean},notify:{busy:(value:boolean)=>void;completed:(count:number)=>void}){
  const auth=useAuthStore(),rows=ref<RecruitmentIntake[]>([]),check=ref<IntakeFilingCheck|null>(null),loading=ref(false),busy=ref(false),error=ref(''),result=ref(''),blocked=ref(false),needsRefresh=ref(false),unknown=ref(false),intent=ref<Intent|null>(null);
  const activeIndex=ref(0),view=ref<'summary'|'identity'|'material'>('summary'),preview=ref(false),selectedFileId=ref(''),newPerson=ref(false),progress=ref('');
  const active=computed(()=>rows.value[activeIndex.value]),primary=computed(()=>rows.value[0]);
  const fields=reactive({name:'',phone:'',email:'',sourceChannel:''}),fieldErrors=ref<Record<string,string>>({}),identityStale=ref(false);
  let epoch=0,formRevision=0,formId='';const baseline=ref('');
  const dirty=computed(()=>JSON.stringify(fields)!==baseline.value);
  const creationReady=computed(()=>!!primary.value&&primary.value.state==='pending_review'&&!!primary.value.sourceChannel&&Object.keys(validateIntakeDraft(filingIdentity(primary.value) as TalentCandidateInput,true)).length===0);
  const wantsNew=computed(()=>check.value?.kind==='new'||check.value?.kind==='review'&&check.value.canCreate&&newPerson.value);
  const canFile=computed(()=>props.enabled&&!blocked.value&&!busy.value&&!loading.value&&!needsRefresh.value&&!dirty.value&&(unknown.value?!!intent.value:check.value?.kind==='existing'&&!!check.value.matchedCandidateId||wantsNew.value&&creationReady.value));
  function setBusy(value:boolean){busy.value=value;notify.busy(value);}
  function current(token:number,actor:string|undefined){return token===epoch&&props.modelValue&&props.enabled&&actor===auth.user?.id;}
  function syncFields(force=false){
    if(!active.value)return;const latest=filingIdentity(active.value);
    if(!force&&formId===active.value.id&&dirty.value){if(JSON.stringify(latest)===JSON.stringify(fields)){baseline.value=JSON.stringify(fields);formRevision=active.value.revision;identityStale.value=false;}else identityStale.value=formRevision!==active.value.revision;return;}
    Object.assign(fields,latest);baseline.value=JSON.stringify(fields);formId=active.value.id;formRevision=active.value.revision;identityStale.value=false;fieldErrors.value={};
  }
  function failure(cause:unknown,message?:string){const status=(cause as{response?:{status?:number}}).response?.status;error.value=message||intakeError(cause);if([403,404].includes(status||0))blocked.value=true;if(status===409)needsRefresh.value=true;}
  async function runCheck(){
    if(!rows.value.length||unknown.value)return;const token=epoch,actor=auth.user?.id;loading.value=true;check.value=null;newPerson.value=false;
    try{const value=await recruitmentIntakesApi.filingCheck(rows.value.map(row=>({id:row.id,expectedRevision:row.revision})));if(!current(token,actor))return;
      if(!value||!['existing','new','review','unidentified','conflict'].includes(value.kind)||typeof value.canCreate!=='boolean'||!Array.isArray(value.matches)||!Array.isArray(value.identities))throw Error('入库检查结果不完整，请重试。');check.value=value;
    }catch(cause){if(current(token,actor))failure(cause);}finally{if(token===epoch)loading.value=false;}
  }
  async function waitParsing(row:RecruitmentIntake,token:number,actor:string|undefined){
    const end=Date.now()+150000;let latest=row;
    while(latest.parseStatus==='processing'){
      if(Date.now()>end)throw Error('简历仍在解析，请稍后刷新检查进度。');await new Promise(resolve=>setTimeout(resolve,1000));if(!current(token,actor))return null;
      latest=await recruitmentIntakesApi.detail(row.id);if(!current(token,actor))return null;
    }
    return latest;
  }
  async function refresh(){
    if(!props.enabled||busy.value||unknown.value)return;const token=epoch,actor=auth.user?.id;loading.value=true;error.value='';result.value='';check.value=null;newPerson.value=false;
    try{const latest=await Promise.all(rows.value.map(row=>recruitmentIntakesApi.detail(row.id)));if(!current(token,actor))return;
      if(latest.some(row=>row.deletedAt||row.materialExpiredAt||row.associatedToId||row.candidateId||['closed','completed'].includes(row.state)))throw Error('部分投递已办结、删除或清理，请返回列表重新选择。');
      rows.value=latest;for(let i=0;i<rows.value.length;i++)if(rows.value[i].parseStatus==='processing'){setBusy(true);progress.value='正在核对解析进度…';const done=await waitParsing(rows.value[i],token,actor);if(!done)return;rows.value[i]=done;}
      needsRefresh.value=false;syncFields();await runCheck();
    }catch(cause){if(current(token,actor))failure(cause);}finally{if(token===epoch){loading.value=false;progress.value='';setBusy(false);}}
  }
  function selectRow(index:number){if(busy.value||unknown.value||dirty.value)return;activeIndex.value=index;preview.value=false;selectedFileId.value='';syncFields(true);}
  function editIdentity(){view.value='identity';preview.value=false;syncFields();}
  function acceptLatestVersion(){if(!active.value)return;formRevision=active.value.revision;identityStale.value=false;baseline.value=JSON.stringify(filingIdentity(active.value));result.value='已保留填写，请核对后保存。';}
  async function saveIdentity(){
    if(!active.value||busy.value||blocked.value||unknown.value||identityStale.value)return;
    fieldErrors.value=validateIntakeDraft(fields as TalentCandidateInput,wantsNew.value&&activeIndex.value===0);if(Object.keys(fieldErrors.value).length)return;
    const row=active.value,token=epoch,actor=auth.user?.id;setBusy(true);error.value='';result.value='';
    try{const candidateDraft={...row.candidateDraft,name:fields.name.trim()||null,phone:fields.phone.trim()||null,email:fields.email.trim()||null};
      const ready=intakeHasMaterial(row)&&Object.keys(validateIntakeDraft(fields as TalentCandidateInput,true)).length===0;
      const latest=await recruitmentIntakesApi.update(row.id,{...(ready?{state:'pending_review' as const}:{}),expectedRevision:formRevision,ownerId:row.ownerId,sourceChannel:(fields.sourceChannel||null) as TalentSourceChannel|null,candidateDraft:candidateDraft as unknown as TalentCandidateInput});if(!current(token,actor))return;
      rows.value[activeIndex.value]=latest;syncFields(true);view.value='summary';await runCheck();result.value='身份信息已保存，已重新检查人才库。';
    }catch(cause){if(current(token,actor)){failure(cause);needsRefresh.value=true;error.value+=' 填写已保留，请刷新核对当前记录。';}}finally{if(token===epoch)setBusy(false);}
  }
  async function identify(forceActive=false){
    if(busy.value||blocked.value||unknown.value||dirty.value)return;const token=epoch,actor=auth.user?.id;setBusy(true);error.value='';result.value='';
    const selectedIndex=activeIndex.value,chosenId=selectedFileId.value;
    try{for(const i of forceActive?[selectedIndex]:rows.value.map((_,index)=>index)){
      const row=rows.value[i];if(!forceActive&&row.parseStatus==='succeeded'&&filingIdentity(row).name&&(filingIdentity(row).phone||filingIdentity(row).email))continue;
      const chosenFile=selectedIndex===i?chosenId:undefined;activeIndex.value=i;syncFields(true);
      if(!intakeHasMaterial(row)){view.value='material';error.value='这份投递缺少可解析的简历，请先补充。';return;}
      progress.value=`正在识别第 ${i+1}/${rows.value.length} 份简历…`;
      const started=row.parseStatus==='processing'?row:await recruitmentIntakesApi.parse(row.id,row.revision,chosenFile||undefined);if(!current(token,actor))return;rows.value[i]=started;
      const latest=await waitParsing(started,token,actor);if(!latest)return;rows.value[i]=latest;syncFields(true);if(latest.parseStatus!=='succeeded'){view.value='identity';throw Error(latest.parseMessage||'这份简历未能完成识别，可手工核对身份后继续。');}
    }view.value='summary';await runCheck();
    }catch(cause){if(current(token,actor)){failure(cause);needsRefresh.value=true;error.value+=' 可刷新核对解析结果，避免重复识别。';}}finally{if(token===epoch){progress.value='';setBusy(false);}}
  }
  async function material(operation:()=>Promise<RecruitmentIntake>){
    if(!active.value||busy.value||blocked.value||unknown.value||needsRefresh.value||dirty.value)return;const token=epoch,actor=auth.user?.id;setBusy(true);error.value='';
    try{const latest=await operation();if(!current(token,actor))return;rows.value[activeIndex.value]=latest;syncFields(true);preview.value=true;await runCheck();result.value='简历已补充，可继续识别。';}
    catch(cause){if(current(token,actor)){failure(cause);needsRefresh.value=true;error.value+=' 请先刷新核对附件，再决定是否需要重试。';}}finally{if(token===epoch)setBusy(false);}
  }
  async function upload(file:File){const row=active.value;if(row)await material(()=>recruitmentIntakesApi.upload(row.id,row.revision,file));}
  async function extract(partId:string){const row=active.value;if(row)await material(()=>recruitmentIntakesApi.extractAttachment(row.id,row.revision,partId));}
  async function submit(){
    if(!canFile.value||!primary.value)return;const token=epoch,actor=auth.user?.id;error.value='';setBusy(true);
    if(!intent.value){const references=rows.value.map(row=>({id:row.id,expectedRevision:row.revision}));
      if(check.value?.kind==='existing'){intent.value={kind:'merge',body:{requestId:crypto.randomUUID(),existingCandidateId:check.value.matchedCandidateId!,samePersonConfirmed:true,filingDecision:'existing',intakes:references}};}
      else{const row=primary.value,identity=filingIdentity(row);
        const candidate=Object.fromEntries(Object.entries({...identity,sourceChannel:row.sourceChannel}).filter(([,value])=>value!==''&&value!=null)) as TalentCandidateInput;
        fieldErrors.value=validateIntakeDraft(candidate,true);if(Object.keys(fieldErrors.value).length){setBusy(false);activeIndex.value=0;editIdentity();return;}
        intent.value={kind:'confirm',id:row.id,body:{requestId:crypto.randomUUID(),expectedRevision:row.revision,mode:'candidate_only',candidate,filingDecision:newPerson.value?'new_after_review':'new',...(references.length>1?{samePersonConfirmed:true,relatedIntakes:references.slice(1)}:{})}};
      }
    }
    try{const value=intent.value;if(value.kind==='merge')await recruitmentIntakesApi.merge(value.body);else await recruitmentIntakesApi.confirm(value.id,value.body);if(!current(token,actor))return;unknown.value=false;intent.value=null;notify.completed(rows.value.length);}
    catch(cause){if(!current(token,actor))return;const status=(cause as{response?:{status?:number}}).response?.status;unknown.value=!status||status>=500;
      if(unknown.value)error.value='结果待核实，请重试本次入库；重复提交不会重复办理。';else{intent.value=null;failure(cause);needsRefresh.value=status===409;}
    }finally{if(token===epoch)setBusy(false);}
  }
  const primaryLabel=computed(()=>unknown.value?'重试入库':needsRefresh.value?'刷新核对':view.value==='identity'?'保存并检查':view.value==='material'?'识别简历':check.value?.kind==='existing'?'追加简历':wantsNew.value?creationReady.value?'新建人才':primary.value?.state==='needs_material'&&!intakeHasMaterial(primary.value)?'补充简历':'补全入库信息':check.value?.kind==='unidentified'?rows.value.some(row=>intakeHasMaterial(row)&&row.parseStatus!=='succeeded')?'识别简历':'补全身份':'核对身份');
  async function primaryAction(){
    if(unknown.value)return submit();if(needsRefresh.value)return refresh();if(view.value==='identity')return saveIdentity();if(view.value==='material')return identify(true);if(canFile.value)return submit();
    if(wantsNew.value){activeIndex.value=0;if(primary.value?.state==='needs_material'&&!intakeHasMaterial(primary.value)){view.value='material';return;}return editIdentity();}
    if(check.value?.kind==='unidentified'&&rows.value.some(row=>intakeHasMaterial(row)&&row.parseStatus!=='succeeded'))return identify();
    const missing=check.value?.identities.find(person=>!person.name||person.phoneMasked==='未核对'&&person.emailMasked==='未核对');const index=missing?rows.value.findIndex(row=>row.id===missing.id):-1;if(index>=0)activeIndex.value=index;
    if(active.value&&!intakeHasMaterial(active.value)&&check.value?.kind==='unidentified'){view.value='material';return;}editIdentity();
  }
  watch(()=>props.modelValue,open=>{
    if(!open){epoch++;loading.value=false;return;}if(unknown.value&&intent.value)return;
    epoch++;rows.value=JSON.parse(JSON.stringify(props.rows));activeIndex.value=0;view.value='summary';preview.value=false;selectedFileId.value='';newPerson.value=false;error.value='';result.value='';blocked.value=false;needsRefresh.value=false;intent.value=null;baseline.value='';formId='';syncFields(true);void refresh();
  });
  watch([()=>auth.user?.id,()=>props.enabled],()=>{epoch++;rows.value=[];check.value=null;intent.value=null;unknown.value=false;blocked.value=true;loading.value=false;setBusy(false);});
  onBeforeUnmount(()=>{epoch++;notify.busy(false);});
  return {rows,check,loading,busy,error,result,blocked,needsRefresh,unknown,active,activeIndex,view,preview,selectedFileId,newPerson,progress,fields,fieldErrors,identityStale,dirty,canFile,creationReady,wantsNew,primaryLabel,primaryAction,refresh,selectRow,editIdentity,acceptLatestVersion,identify,upload,extract};
}
