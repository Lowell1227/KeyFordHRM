import { computed, onScopeDispose, ref, watch, type Ref } from 'vue';
import { recruitmentIntakesApi } from '@/api/recruitment-intakes.api';
import { useAuthStore } from '@/stores/auth.store';
import type { MailboxChoice, MailboxReadProgress } from '@/types/recruitment-intake.types';
import type {MailboxAutomationStatus} from '@/types/mailbox-automation.types';
import { intakeError } from './intake-presentation';

export function useRecruitmentMailbox(canEdit: Readonly<Ref<boolean>>, onSynced: () => Promise<void>) {
  const auth = useAuthStore();
  const mailboxes = ref<MailboxChoice[]>([]), selectedMailboxId = ref('');
  const mailboxConfigured = ref<boolean | null>(null), mailboxError = ref(''), mailMessage = ref('');
  const syncing = ref(false), mailboxesLoading = ref(false);
  const progress=ref<MailboxReadProgress|null>(null),lastSyncedAt=ref<string|null>(null);
  const automation=ref<MailboxAutomationStatus|null>(null),automationError=ref('');
  async function readAutomationStatus(){const version=context,id=selectedMailboxId.value,actor=auth.user?.id;if(!id||!canEdit.value)return;try{const result=await recruitmentIntakesApi.automationStatus(id);if(version!==context||actor!==auth.user?.id||id!==selectedMailboxId.value)return;if(typeof result?.readEnabled!=='boolean')throw Error('Invalid automation status');automation.value=result;automationError.value='';}catch{if(version===context&&actor===auth.user?.id){automation.value=null;automationError.value='自动收信状态待核实，请刷新规则状态。';}}}
  const reading=computed(()=>syncing.value||progress.value?.status==='running');
  let context = 0, statusVersion = 0, choicesVersion = 0;
  let activeRequestId='',notifiedRunId='';
  async function notifySynced(id:string){
    if(notifiedRunId===id)return;notifiedRunId=id;
    try{await onSynced();await readAutomationStatus();}catch(cause){if(notifiedRunId===id)notifiedRunId='';throw cause;}
  }
  let pollTimer:ReturnType<typeof setTimeout>|undefined;
  function stopPolling(){if(pollTimer!==undefined)clearTimeout(pollTimer);pollTimer=undefined;}
  function pollStatus(){stopPolling();if(canEdit.value&&selectedMailboxId.value&&reading.value)pollTimer=setTimeout(()=>{pollTimer=undefined;void readMailboxStatus();},1000);}
  async function readMailboxStatus() {
    const token = ++statusVersion, actor = auth.user?.id, id = selectedMailboxId.value;
    mailboxConfigured.value = null; mailboxError.value = '';
    if (!canEdit.value || !id) return;
    try {
      const result = await recruitmentIntakesApi.mailStatus(id);
      if (token === statusVersion && canEdit.value && actor === auth.user?.id && id === selectedMailboxId.value) {
        mailboxConfigured.value=result.configured;lastSyncedAt.value=result.lastSyncedAt??null;
        const next=result.progress??null,runId=next?.requestId||next?.startedAt||'';
        // A pending POST must never display the previous completed batch as its own progress.
        if(syncing.value&&activeRequestId&&next?.requestId!==activeRequestId&&next?.status!=='running'){pollStatus();return;}
        progress.value=next;
        if(next&&next.status!=='running'&&runId)await notifySynced(runId);
        pollStatus();
      }
    } catch (cause) { if (token === statusVersion && canEdit.value && actor === auth.user?.id) mailboxError.value = intakeError(cause); }
  }
  async function loadMailboxes() {
    if (!canEdit.value) return;
    const token = ++choicesVersion, actor = auth.user?.id;
    mailboxesLoading.value = true; mailboxError.value = '';
    try {
      const choices = await recruitmentIntakesApi.mailboxes();
      if (token !== choicesVersion || !canEdit.value || actor !== auth.user?.id) return;
      mailboxes.value = choices;
      const usable = choices.filter(row => row.enabled && row.configured);
      const previous = selectedMailboxId.value;
      if (!usable.some(row => row.id === previous)) selectedMailboxId.value = usable.length === 1 ? usable[0]!.id : '';
      if (!selectedMailboxId.value) mailboxConfigured.value = usable.length ? null : false;
      else if (previous === selectedMailboxId.value){await readMailboxStatus();await readAutomationStatus();}
    } catch (cause) {
      if (token === choicesVersion && canEdit.value && actor === auth.user?.id) { mailboxes.value = []; mailboxConfigured.value = null; mailboxError.value = intakeError(cause); }
    } finally { if (token === choicesVersion) mailboxesLoading.value = false; }
  }
  async function syncMailbox() {
    const choice = mailboxes.value.find(row => row.id === selectedMailboxId.value);
    if (!canEdit.value || !choice?.enabled || !choice.configured || !mailboxConfigured.value || reading.value) return;
    const token = context, actor = auth.user?.id,requestId=crypto.randomUUID();
    activeRequestId=requestId;
    syncing.value = true; mailboxError.value = ''; mailMessage.value = '';
    progress.value=null;++statusVersion;pollStatus();
    try {
      const response = await recruitmentIntakesApi.syncMail(10, choice.id,requestId);
      if (token !== context || !canEdit.value || actor !== auth.user?.id || choice.id!==selectedMailboxId.value) return;
      ++statusVersion;stopPolling();progress.value=response.progress??null;lastSyncedAt.value=response.lastSyncedAt??null;
      mailMessage.value = `${choice.name}：简历 ${response.synced} 条${response.pendingConfirmation ? `，待确认邮件 ${response.pendingConfirmation} 封` : ''}${response.ignored ? `，其他邮件 ${response.ignored} 封` : ''}，跳过 ${response.skipped} 条，失败 ${response.failed} 条。${response.complete && !response.hasMore && response.failed === 0 ? '本批读取完成。' : '尚未读完，请核对后继续读取。'}`;
      await notifySynced(requestId);
    } catch (cause) {
      if (token === context && canEdit.value && actor === auth.user?.id) {
        await readMailboxStatus();
        if(token!==context||actor!==auth.user?.id)return;
        if(progress.value?.requestId===requestId&&['completed','partial'].includes(progress.value.status)){mailboxError.value='';await notifySynced(requestId);}
        else mailboxError.value=progress.value?.status==='running'?(progress.value.requestId===requestId?'读取请求连接已中断，正在核对服务端进度，请勿重复读取。':'该邮箱已有读取任务，正在显示服务端进度。'):intakeError(cause);
      }
    }
    finally { if(token===context&&actor===auth.user?.id){syncing.value=false;activeRequestId='';pollStatus();} }
  }
  watch(selectedMailboxId, () => { context++;stopPolling();activeRequestId='';notifiedRunId='';syncing.value=false;progress.value=null;lastSyncedAt.value=null;automation.value=null;automationError.value='';mailMessage.value = ''; void readMailboxStatus();void readAutomationStatus(); });
  watch([canEdit, () => auth.user?.id], () => {
    context++; statusVersion++; choicesVersion++;
    stopPolling();progress.value=null;lastSyncedAt.value=null;syncing.value=false;
    automation.value=null;automationError.value='';
    activeRequestId='';notifiedRunId='';
    mailboxes.value = []; selectedMailboxId.value = ''; mailboxConfigured.value = null;
    mailboxError.value = ''; mailMessage.value = ''; mailboxesLoading.value = false;
    if (canEdit.value) void loadMailboxes();
  }, { immediate: true });
  onScopeDispose(() => { context++; statusVersion++; choicesVersion++;stopPolling(); });
  return { mailboxes, selectedMailboxId, mailboxConfigured, mailboxError, mailMessage, syncing, mailboxesLoading,progress,lastSyncedAt,reading,automation,automationError,
    readMailboxStatus,readAutomationStatus, loadMailboxes, syncMailbox };
}
