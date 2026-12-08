import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { recruitmentIntakesApi } from '@/api/recruitment-intakes.api';
import { talentPoolApi } from '@/api/talent-pool.api';
import { talentRecruitmentApi } from '@/api/talent-recruitment.api';
import { useAuthStore } from '@/stores/auth.store';
import { useTalentPermissions } from '@/views/talent/useTalentPermissions';
import { prepareTalentFile, TALENT_FILE_EXTENSIONS, TALENT_MAX_FILE_BYTES } from '@/views/talent/components/talent-file-upload';
import { talentSalaryYuan } from '@/utils/talent-salary';
import type { IntakeConfirm, IntakeCreate, IntakeFields, IntakeState, RecruitmentIntake } from '@/types/recruitment-intake.types';
import type { TalentApplicationView, TalentCandidateDetail, TalentCandidateInput, TalentPhoneCheckResult, TalentSourceChannel } from '@/types/talent.types';
import { applyIntakeSuggestions, fillEmptyIntakeSuggestions, INTAKE_PARSE_LABELS, intakeError, validateIntakeDraft,intakeCanMerge,intakeListName,intakeListState } from './intake-presentation';

function compactDraft(value: TalentCandidateInput): TalentCandidateInput {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== '' && item !== undefined)) as TalentCandidateInput;
}
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
function restoreLocalChanges<T extends object>(target: T, original: T, edited: T) {
  const keys = new Set([...Object.keys(original), ...Object.keys(edited)] as (keyof T)[]);
  for (const key of keys) {
    if (JSON.stringify(original[key]) === JSON.stringify(edited[key])) continue;
    if (Object.prototype.hasOwnProperty.call(edited, key)) target[key] = edited[key];
    else delete target[key];
  }
}
function draftMatches(saved: IntakeFields, row: RecruitmentIntake): boolean {
  // PostgreSQL JSONB may return the same draft with its object keys in a different order.
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
  return (Object.keys(saved) as Array<keyof IntakeFields>).every(key => canonical(saved[key]) === canonical(row[key]));
}
export function useRecruitmentIntake(onSaved?: () => Promise<void>) {
  const mergeSources=ref<Array<{id:string;expectedRevision:number}>>([]);
  const auth = useAuthStore(), { canEdit } = useTalentPermissions();
  const current = ref<RecruitmentIntake | null>(null), opened = ref(false), loading = ref(false), busy = ref(false);
  const preparing = ref(false);
  const requestedIntakeId = ref('');
  const error = ref(''), result = ref(''), revision = ref(0), blocked = ref(false), unknown = ref(false);
  const draft = ref<TalentCandidateInput>({}), application = reactive({ deptId: '', positionName: '', ownerId: '' });
  const form = reactive({ state: 'awaiting_resume' as IntakeState, ownerId: '', sourceChannel: '' as TalentSourceChannel | '', postingId: '', demandId: '', positionName: '', sourceNotes: '', nextFollowUpAt: '' });
  const phone = ref<TalentPhoneCheckResult | null>(null), checkedPhone = ref(''), checkingPhone = ref(false), reuseExisting = ref(false);
  const phoneCheckError = ref('');
  const existingProfile = ref<TalentCandidateDetail | null>(null), existingApplications = ref<TalentApplicationView[]>([]), existingApplicationId = ref(''), existingLoading = ref(false), existingError = ref('');
  const followUpPlanAction = ref<'keep' | 'replace'>('keep');
  const existingFollowUpPlan = computed(() => existingProfile.value?.followUps.find(item => item.planStatus === 'pending') || null);
  const followUpSourceIntakeId = ref(''), followUpSourceError = ref('');
  const followUpSources = computed(() => {
    const row = current.value; if (!row) return [];
    const sources = (row.followUpSources || []).filter(source => source.intakeId !== row.id);
    const instant = new Date(form.nextFollowUpAt);
    if (form.nextFollowUpAt && Number.isFinite(instant.getTime())) sources.unshift({ intakeId: row.id, nextFollowUpAt: instant.toISOString(), primary: true });
    return sources;
  });
  const selectedFollowUpSource = computed(() => followUpSources.value.find(source => source.intakeId === followUpSourceIntakeId.value) || null);
  watch(followUpSources, sources => {
    if (!sources.some(source => source.intakeId === followUpSourceIntakeId.value)) followUpSourceIntakeId.value = sources.find(source => source.primary)?.intakeId || (sources.length === 1 ? sources[0]!.intakeId : '');
  }, { flush: 'sync' });
  watch(followUpSourceIntakeId, () => { followUpSourceError.value = ''; followUpPlanAction.value = 'keep'; });
  let existingLoad: Promise<void> | null = null;
  const chosenSuggestions = ref<string[]>([]), closeReason = ref('');
  const fieldErrors = ref<Record<string, string>>({});
  let requireIdentity = false;
  const createIntent = ref<IntakeCreate | null>(null), confirmIntent = ref<IntakeConfirm | null>(null);
  const uncertainUpdate = ref<{ expectedRevision: number; fields: IntakeFields } | null>(null);
  function draftSnapshot() { return { form: { ...form }, draft: copy(draft.value), application: { ...application } }; }
  const uncertainMaterial = shallowRef<{ kind: 'upload' | 'parse'; before: ReturnType<typeof draftSnapshot> } | null>(null);
  const canReconfirmVersion = computed(() => !!current.value && blocked.value && (!unknown.value || !!uncertainUpdate.value || !!uncertainMaterial.value));
  const reconfirmLabel = computed(() => uncertainMaterial.value?.kind === 'upload' ? '核对附件' : uncertainMaterial.value?.kind === 'parse' ? '核对解析' : '核对最新记录');
  let epoch = 0, phoneEpoch = 0;
  const baseline = ref('');
  let parseTimer: ReturnType<typeof setTimeout> | undefined;
  function stopPolling() { if (parseTimer !== undefined) clearTimeout(parseTimer); parseTimer = undefined; }
  function sourceVersion(row: RecruitmentIntake, includeState = true) {
    return JSON.stringify([row.id, row.ownerId, includeState ? row.state : null, row.sourceChannel, row.postingId, row.demandId, row.positionName, row.sourceNotes,
      row.nextFollowUpAt, [...(row.followUpSources || [])].sort((a, b) => a.intakeId.localeCompare(b.intakeId)), row.candidateDraft, row.applicationDraft, row.files, row.associatedFromIds, row.associatedToId,
      row.candidateId, row.applicationId, row.transport, row.mail, row.deletedAt,row.materialExpiredAt,row.materialRemovedAt]);
  }
  function pollParsing(row: RecruitmentIntake) {
    stopPolling(); if (row.parseStatus !== 'processing' || !canEdit.value || !opened.value) return;
    const token = epoch, id = row.id, source = sourceVersion(row), unchangedFields = sourceVersion(row, false), deadline = Date.now() + 150000;
    async function next() {
      parseTimer = undefined;
      if (token !== epoch || !canEdit.value || !opened.value || current.value?.id !== id) return;
      if (Date.now() >= deadline) { blocked.value = true; error.value = '解析等待已达时限，请刷新记录确认最终状态；手填资料已保留。'; return; }
      try {
        const latest = await recruitmentIntakesApi.detail(id);
        if (token !== epoch || !canEdit.value || !opened.value || current.value?.id !== id) return;
        current.value = latest;
        const ownTerminal = latest.revision === row.revision + 1 && sourceVersion(latest, false) === unchangedFields &&
          ((latest.parseStatus === 'failed' && latest.state === 'needs_material') || (latest.parseStatus === 'succeeded' && latest.state === 'pending_review'));
        const unchangedProcessing = latest.revision === row.revision && latest.parseStatus === 'processing' && sourceVersion(latest) === source;
        if (!ownTerminal && !unchangedProcessing) { blocked.value = true; error.value = '解析期间收件资料已变化，手填内容已保留，请核对最新记录。'; return; }
        if (ownTerminal) {
          if (form.state === row.state) form.state = latest.state;
          const saved = JSON.parse(baseline.value) as IntakeFields;
          if (saved.state === row.state) { saved.state = latest.state; baseline.value = JSON.stringify(saved); }
          result.value = latest.parseStatus === 'succeeded' ? '解析已完成，空白信息已填入，请核对。' : '';
        }
        revision.value = latest.revision;
        if (latest.parseStatus === 'processing') parseTimer = setTimeout(next, 2000);
      } catch (cause) { if (token === epoch) { blocked.value = true; error.value = intakeError(cause); } }
    }
    parseTimer = setTimeout(next, 2000);
  }
  const editable = computed(() => canEdit.value && (!requestedIntakeId.value || !!current.value) && !current.value?.deletedAt && !current.value?.materialExpiredAt && !['completed', 'closed'].includes(current.value?.state || '') && !current.value?.associatedToId);
  let filledParseKey = '';
  watch([() => current.value?.id, () => current.value?.parseStatus, () => current.value?.parseResult, blocked, unknown, editable], () => {
    if (!current.value || current.value.parseStatus === 'processing') filledParseKey = '';
    if (editable.value && !blocked.value && !unknown.value && current.value?.parseStatus === 'succeeded') {
      const fields = current.value.parseResult?.fields || {};
      const key = JSON.stringify([current.value.id, Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))]);
      if (key === filledParseKey) return;
      filledParseKey = key;
      draft.value = fillEmptyIntakeSuggestions(draft.value, fields);
    }
  }, { flush: 'post' });
  function fields(): IntakeFields {
    return { state: form.state, ownerId: form.ownerId, sourceChannel: form.sourceChannel || null, postingId: form.postingId || null,
      demandId: form.demandId || null, positionName: form.positionName.trim() || null, sourceNotes: form.sourceNotes.trim() || null,
      nextFollowUpAt: form.nextFollowUpAt ? new Date(form.nextFollowUpAt).toISOString() : null,
      candidateDraft: compactDraft({ ...draft.value, sourceChannel: form.sourceChannel || undefined }), applicationDraft: { ...(application.deptId ? { deptId: application.deptId } : {}),
        ...(application.positionName.trim() ? { positionName: application.positionName.trim() } : {}), ...(application.ownerId ? { ownerId: application.ownerId } : {}) } };
  }
  const dirty = computed(() => {
    try { return JSON.stringify(fields()) !== baseline.value; } catch { return true; }
  });
  function fill(row?: RecruitmentIntake) {
    Object.assign(form, { state: row?.state || 'awaiting_resume', ownerId: row?.ownerId || auth.user?.id || '', sourceChannel: row?.sourceChannel || '',
      postingId: row?.postingId || '', demandId: row?.demandId || '', positionName: row?.positionName || '', sourceNotes: row?.sourceNotes || '', nextFollowUpAt: row?.nextFollowUpAt || '' });
    draft.value = copy(row?.candidateDraft || { gender: 'unknown' });
    draft.value.sourceChannel = form.sourceChannel || undefined;
    if (draft.value.expectSalaryMin !== undefined || draft.value.expectSalaryMax !== undefined) {
      const salary = talentSalaryYuan(draft.value); draft.value.expectSalaryMinYuan = salary.min; draft.value.expectSalaryMaxYuan = salary.max;
      delete draft.value.expectSalaryMin; delete draft.value.expectSalaryMax;
    }
    Object.assign(application, { deptId: row?.applicationDraft?.deptId || '', positionName: row?.applicationDraft?.positionName || row?.positionName || '', ownerId: row?.applicationDraft?.ownerId || row?.ownerId || auth.user?.id || '' });
    baseline.value = JSON.stringify(fields());
  }
  function reset() {
    mergeSources.value=[];
    stopPolling();
    ++epoch; ++phoneEpoch; current.value = null; opened.value = false; loading.value = false; busy.value = false; preparing.value = false;
    error.value = ''; result.value = ''; blocked.value = false; unknown.value = false; revision.value = 0; requestedIntakeId.value = '';
    createIntent.value = null; confirmIntent.value = null; uncertainUpdate.value = null; uncertainMaterial.value = null; phone.value = null; checkedPhone.value = ''; reuseExisting.value = false;
    requireIdentity = false; checkingPhone.value = false; phoneCheckError.value = ''; chosenSuggestions.value = []; closeReason.value = ''; fieldErrors.value = {}; fill();
    existingProfile.value = null; existingApplications.value = []; existingApplicationId.value = ''; existingLoading.value = false; existingError.value = ''; existingLoad = null;
    followUpPlanAction.value = 'keep';
    followUpSourceIntakeId.value = ''; followUpSourceError.value = '';
  }
  async function open(id: string) {
    if (!canEdit.value || busy.value) return;
    reset(); const token = epoch; requestedIntakeId.value = id; opened.value = true; loading.value = true;
    try { const row = await recruitmentIntakesApi.detail(id); if (token !== epoch || !canEdit.value) return; current.value = row; revision.value = row.revision; fill(row); pollParsing(row); }
    catch (cause) { if (token === epoch) error.value = intakeError(cause); }
    finally { if (token === epoch) loading.value = false; }
  }
  function start(state: 'awaiting_resume' | 'pending_review', context: Partial<IntakeFields> = {}) {
    if (!canEdit.value || busy.value) return;
    if (createIntent.value && unknown.value) { opened.value = true; return; }
    reset(); opened.value = true; Object.assign(form, { ...context, state, sourceChannel: context.sourceChannel || '', postingId: context.postingId || '', demandId: context.demandId || '' });
    if (context.applicationDraft) Object.assign(application, context.applicationDraft);
    if (context.candidateDraft) draft.value = copy(context.candidateDraft);
    baseline.value = JSON.stringify(fields());
  }
  async function accept(row: RecruitmentIntake, message: string) {
    const changedRecord = current.value && current.value.id !== row.id;
    current.value = row; revision.value = row.revision;
    if (changedRecord) {
      ++phoneEpoch; checkingPhone.value = false; phoneCheckError.value = '';
      fill(row); chosenSuggestions.value = []; phone.value = null; checkedPhone.value = ''; reuseExisting.value = false;
      existingProfile.value = null; existingApplications.value = []; existingApplicationId.value = '';
    } else form.state = row.state;
    baseline.value = JSON.stringify(fields()); error.value = ''; result.value = message;
    pollParsing(row);
    if (onSaved) { try { await onSaved(); } catch { result.value = `${message} 列表刷新失败，请手动刷新列表。`; } }
  }
  function failure(cause: unknown, operation: 'save' | 'confirm' | 'other') {
    const status = (cause as { response?: { status?: number } }).response?.status;
    unknown.value = !status || status >= 500;
    blocked.value = [403, 404, 409].includes(status || 0) || (unknown.value && operation !== 'confirm' && !!current.value);
    error.value = unknown.value ? '暂不能确认操作结果，原内容已保留。请先核对本次结果，不要另开重复记录。' : intakeError(cause);
    const reason = (cause as { response?: { data?: { data?: { reason?: string } } } }).response?.data?.data?.reason;
    if (reason === 'INTAKE_FOLLOW_UP_SOURCE_REQUIRED' || reason === 'INTAKE_FOLLOW_UP_SOURCE_CHANGED') followUpSourceError.value = '跟进来源已变化，请刷新核对后重新选择。';
    if (!unknown.value && operation === 'confirm') confirmIntent.value = null;
    if (!unknown.value && !current.value && status !== 409) createIntent.value = null;
  }
  async function save() {
    if (!editable.value || busy.value || blocked.value || (unknown.value && !!confirmIntent.value)) return;
    if (current.value?.parseStatus === 'processing') { error.value = '解析中，手填内容已保留，请等待解析结束再保存。'; return; }
    requireIdentity = false; fieldErrors.value = validateIntakeDraft(draft.value);
    if (Object.keys(fieldErrors.value).length) { error.value = '请核对标红的候选人字段。'; return; }
    if (!form.ownerId || form.sourceNotes.length > 2000 || form.positionName.length > 100) { error.value = '请核对经办负责人、岗位和来源说明。'; return; }
    let body: IntakeFields;
    try { body = copy(fields()); } catch { error.value = '请填写有效的下次跟进时间。'; return; }
    const token = epoch, row = current.value, expectedRevision = revision.value;
    if (row && !dirty.value && draftMatches(body, row)) { error.value = ''; result.value = '收件草稿已保存。'; return; }
    if (!row && !createIntent.value) createIntent.value = { ...copy(body), requestId: crypto.randomUUID() };
    busy.value = true; error.value = ''; result.value = '';
    try {
      const saved = row ? await recruitmentIntakesApi.update(row.id, { ...body, expectedRevision }) : await recruitmentIntakesApi.create(copy(createIntent.value!));
      if (token !== epoch || !canEdit.value) return;
      createIntent.value = null; unknown.value = false; await accept(saved, '收件草稿已保存。');
    } catch (cause) {
      if (token === epoch) {
        failure(cause, 'save');
        if (row && unknown.value) uncertainUpdate.value = { expectedRevision, fields: body };
      }
    }
    finally { if (token === epoch) busy.value = false; }
  }
  async function refresh() {
    const row = current.value;
    if (!canEdit.value || !row || busy.value || loading.value) return null;
    const token = epoch; loading.value = true;
    try {
      const latest = await recruitmentIntakesApi.detail(row.id);
      if (token !== epoch || !canEdit.value || current.value?.id !== row.id || latest.id !== row.id) return null;
      current.value = latest;
      const attempt = uncertainUpdate.value;
      if (['completed', 'closed'].includes(latest.state) || latest.associatedToId) {
        revision.value = latest.revision; unknown.value = false; blocked.value = false; confirmIntent.value = null; uncertainUpdate.value = null;
        uncertainMaterial.value = null;
        error.value = ''; result.value = '已取得最新办理结果。';
      } else if (attempt && latest.revision === attempt.expectedRevision + 1 && draftMatches(attempt.fields, latest)) {
        baseline.value = JSON.stringify(attempt.fields); revision.value = latest.revision;
        blocked.value = false; unknown.value = false; uncertainUpdate.value = null; error.value = ''; result.value = '草稿已保存。';
        if (onSaved) { try { await onSaved(); } catch { if (token === epoch) result.value = '草稿已保存，请刷新列表。'; } }
      }
      return current.value;
    } catch (cause) { if (token === epoch) { blocked.value = true; error.value = intakeError(cause); } return null; }
    finally { if (token === epoch) loading.value = false; }
  }
  async function reconfirm() {
    if (!canEdit.value || !canReconfirmVersion.value || busy.value) return;
    const token = epoch, row = await refresh();
    if (token !== epoch || !row || !editable.value || !canReconfirmVersion.value || loading.value) return;
    const recovery = uncertainMaterial.value;
    let companions:RecruitmentIntake[]=[];
    if(mergeSources.value.length){
      try{
        companions=await Promise.all(mergeSources.value.map(source=>recruitmentIntakesApi.detail(source.id)));
        if(token!==epoch||!canEdit.value)return;
        if(companions.some(source=>!intakeCanMerge(source))){error.value='合并中的投递已办结、删除、清理或正在解析，请取消合并后重新选择。';return;}
      }catch{if(token===epoch)error.value='关联投递读取失败，当前输入保留，请重试核对。';return;}
    }
    let message = `已读取最新收件记录。保留当前输入，核对后继续办理吗？`;
    if (recovery?.kind === 'upload') message = row.files.length ? `当前共有 ${row.files.length} 个附件：${row.files.map(file => file.fileName).join('、')}。核对后可继续办理。` : '当前收件暂无附件。核对后可重新选择简历。';
    if (recovery?.kind === 'parse') message = `当前状态为“${INTAKE_PARSE_LABELS[row.parseStatus]}”。核对后可继续办理。`;
    if(companions.length)message+='\n同时重新核对合并投递：\n'+companions.map(source=>`${intakeListName(source).text} · ${source.positionName||'岗位待确认'} · ${intakeListState(source).label} · ${source.files.map(file=>file.fileName).join('、')||'无附件'}`).join('\n');
    try { await ElMessageBox.confirm(message, recovery ? reconfirmLabel.value : '核对最新记录', { confirmButtonText: recovery ? '已核对，继续' : '已核对，保留输入', cancelButtonText: '暂不继续', type: 'warning' }); }
    catch { return; }
    if (token !== epoch || !canEdit.value || busy.value || current.value !== row) return;
    if (recovery) {
      const local = draftSnapshot();
      fill(row);
      restoreLocalChanges(form, recovery.before.form, local.form);
      restoreLocalChanges(draft.value, recovery.before.draft, local.draft);
      restoreLocalChanges(application, recovery.before.application, local.application);
      uncertainMaterial.value = null;
      pollParsing(row);
    }
    revision.value = row.revision; blocked.value = false; unknown.value = false; error.value = ''; confirmIntent.value = null; uncertainUpdate.value = null;
    if(companions.length)mergeSources.value=companions.map(source=>({id:source.id,expectedRevision:source.revision}));
    followUpSourceError.value = '';
    if (reuseExisting.value) { followUpPlanAction.value = 'keep'; await loadExisting(true); }
  }
  async function checkPhone() {
    const value = draft.value.phone?.trim() || '';
    if (!canEdit.value || !/^1\d{10}$/.test(value) || unknown.value) { phone.value = null; checkedPhone.value = ''; return; }
    const token = ++phoneEpoch; checkingPhone.value = true; phoneCheckError.value = '';
    try {
      const result = await talentPoolApi.checkPhone(value);
      if (token !== phoneEpoch || !canEdit.value || value !== draft.value.phone?.trim()) return;
      phone.value = result; checkedPhone.value = value;
    } catch (cause) {
      if (token !== phoneEpoch) return;
      phone.value = null; checkedPhone.value = ''; reuseExisting.value = false;
      phoneCheckError.value = (cause as { response?: { status?: number } })?.response?.status === 403
        ? intakeError(cause) : '手机号核对失败';
    }
    finally { if (token === phoneEpoch) checkingPhone.value = false; }
  }
  async function confirm(mode: IntakeConfirm['mode']) {
    let row = current.value;
    if (!editable.value || busy.value || preparing.value || loading.value || blocked.value || (unknown.value && !confirmIntent.value)) return;
    const context = epoch; preparing.value = true;
    try {
    if (confirmIntent.value && confirmIntent.value.mode !== mode) { error.value = '请先核对原办理结果，不能改用另一种入库方式。'; return; }
    if (!confirmIntent.value) {
      if (form.state === 'awaiting_resume' || row?.parseStatus === 'processing') { error.value = '请先收到简历并完成核对。'; return; }
      draft.value.sourceChannel = form.sourceChannel || undefined;
      requireIdentity = true;
      fieldErrors.value = validateIntakeDraft(draft.value, true);
      if (Object.keys(fieldErrors.value).length) { error.value = '请核对标红的候选人字段。'; return; }
      if (checkedPhone.value !== draft.value.phone?.trim()) { await checkPhone(); if (checkedPhone.value !== draft.value.phone?.trim()) return; }
      if (phone.value?.exists && (!reuseExisting.value || !phone.value.candidate?.id)) { error.value = '手机号已有档案，请核对是否同一人后复用。'; return; }
      if (phone.value?.exists) { await loadExisting(); if (!existingProfile.value || existingError.value) { error.value = '请先读取并核对已有档案及应聘。'; return; } }
      const existingApp = existingApplications.value.find(item => item.id === existingApplicationId.value);
      if (mode === 'candidate_application' && !existingApplicationId.value && existingApplications.value.some(item => item.deptId === application.deptId && item.positionName === application.positionName.trim())) {
        fieldErrors.value = { existingApplicationId: '请选择这次要关联的应聘' }; error.value = '此人已有同部门、同岗位应聘，请选择原记录。'; return;
      }
      if (mode === 'candidate_application' && existingApplicationId.value && (!reuseExisting.value || !existingApp || existingApp.candidateId !== phone.value?.candidate?.id || existingApp.deptId !== application.deptId || existingApp.positionName !== application.positionName.trim())) { error.value = '请重新核对已有应聘的人员、部门和岗位。'; return; }
      if (mode === 'candidate_application' && existingApp && existingApp.intentDemandId && existingApp.intentDemandId !== (form.demandId || null)) {
        error.value = '已有应聘的意向需求与本次收件不同，请先到原应聘核对归属；当前输入已保留，不会自动改归属。'; return;
      }
      if (mode === 'candidate_application' && existingApp) {
        if (!Number.isSafeInteger(existingApp.revision) || existingApp.revision < 0) { error.value = '已有应聘记录已变化，请重新读取原应聘后核对。'; return; }
        if (!existingApp.intentDemandId && form.demandId) {
          const selection = JSON.stringify([existingApplicationId.value, form.demandId, form.sourceChannel, application]);
          try { await ElMessageBox.confirm('该应聘尚无意向需求。本次将明确关联到已核对的收件需求，保留原应聘来源和历史录用快照。', '确认首次关联意向需求', { confirmButtonText: '关联需求并复用应聘', cancelButtonText: '继续核对', type: 'warning' }); }
          catch { return; }
          if (context !== epoch || selection !== JSON.stringify([existingApplicationId.value, form.demandId, form.sourceChannel, application])) return;
        }
      }
      if (mode === 'candidate_application' && !existingApplicationId.value) {
        if (!application.deptId) fieldErrors.value.deptId = '请选择部门';
        if (!application.positionName.trim()) fieldErrors.value.positionName = '请选择岗位';
        if (!application.ownerId) fieldErrors.value.ownerId = '请选择负责人';
        if (Object.keys(fieldErrors.value).length) { error.value = '请补齐应聘信息。'; return; }
      }
      if (context !== epoch || !canEdit.value || current.value?.id !== row?.id) return;
      if (!mergeSources.value.length && followUpSources.value.length && !selectedFollowUpSource.value) { followUpSourceError.value = '有多条关联收件安排，请选择本次要承接的跟进约定。'; error.value = '请先核对入库后的跟进安排。'; return; }
      form.state = 'pending_review';
      if (!row || dirty.value) {
        await save();
        if (context !== epoch || !canEdit.value || blocked.value || unknown.value || dirty.value || (row && current.value?.id !== row.id) || current.value?.state !== 'pending_review') return;
        if (!row && existingFollowUpPlan.value && selectedFollowUpSource.value) { result.value = '收件已保存，请核对已有跟进安排后入库。'; return; }
        row = current.value;
      }
      confirmIntent.value = { requestId: crypto.randomUUID(), expectedRevision: revision.value, mode,
        ...(mergeSources.value.length?{relatedIntakes:copy(mergeSources.value),samePersonConfirmed:true as const}:{}),
        ...(phone.value?.exists ? { existingCandidateId: phone.value.candidate!.id } : { candidate: { ...compactDraft(draft.value), ownerId: form.ownerId } }),
        ...(!mergeSources.value.length&&selectedFollowUpSource.value ? { followUpSourceIntakeId: selectedFollowUpSource.value.intakeId, expectedFollowUpSourceAt: selectedFollowUpSource.value.nextFollowUpAt } : {}),
        ...(!mergeSources.value.length&&phone.value?.exists && selectedFollowUpSource.value ? { followUpPlanAction: followUpPlanAction.value,
          ...(followUpPlanAction.value === 'replace' ? { expectedFollowUpPlanId: existingFollowUpPlan.value?.id || null } : {}) } : {}),
        ...(mode === 'candidate_application' ? { application: { deptId: application.deptId, positionName: application.positionName.trim(), ownerId: application.ownerId,
          intentDemandId: form.demandId || null, sourceChannel: form.sourceChannel || null }, ...(existingApp ? { existingApplicationId: existingApp.id, expectedExistingApplicationRevision: existingApp.revision } : {}) } : {}) };
    }
    if (!row) return;
    const token = epoch; busy.value = true; error.value = ''; result.value = '';
    try { const saved = await recruitmentIntakesApi.confirm(row.id, copy(confirmIntent.value)); if (token !== epoch || !canEdit.value) return;
      unknown.value = false; confirmIntent.value = null;mergeSources.value=[]; await accept(saved, mode === 'candidate_only' ? '已入库，未创建应聘。' : '已入库并建立本次应聘。');
    } catch (cause) { if (token === epoch) failure(cause, 'confirm'); }
    finally { if (token === epoch) busy.value = false; }
    } finally { if (context === epoch) preparing.value = false; }
  }
  async function loadExisting(force = false) {
    const candidateId = phone.value?.candidate?.id;
    if (!canEdit.value || !reuseExisting.value || !candidateId) return;
    if (force !== true && existingProfile.value?.id === candidateId) return;
    if (existingLoad) return existingLoad;
    const token = epoch, phoneToken = phoneEpoch; existingLoading.value = true; existingError.value = '';
    existingLoad = (async () => {
      try {
        const [profile, applications] = await Promise.all([talentPoolApi.detail(candidateId), talentRecruitmentApi.applications(candidateId)]);
        if (token !== epoch || phoneToken !== phoneEpoch || !canEdit.value || !reuseExisting.value) return;
        if (profile.id !== candidateId || applications.some(item => item.candidateId !== candidateId)) throw new Error('Invalid candidate context');
        existingProfile.value = profile; existingApplications.value = applications;
      } catch (cause) { if (token === epoch && phoneToken === phoneEpoch) { existingError.value = intakeError(cause); existingProfile.value = null; existingApplications.value = []; } }
      finally { if (token === epoch && phoneToken === phoneEpoch) { existingLoading.value = false; existingLoad = null; } }
    })();
    return existingLoad;
  }
  async function material(action: () => Promise<RecruitmentIntake>, message: string, kind?: 'upload' | 'parse', extraction=false) {
    if (!editable.value || !current.value || busy.value || blocked.value || unknown.value) return;
    if (dirty.value) { error.value = '请先保存当前核对草稿。'; return; }
    if (kind === 'parse') filledParseKey = '';
    const token = epoch, recovery = kind ? { kind, before: draftSnapshot() } : null; busy.value = true; error.value = ''; result.value = '';
    try { const row = await action(); if (token !== epoch || !canEdit.value) return; await accept(row, message); }
    catch (cause) {
      if (token === epoch) {
        const reason=(cause as {response?:{data?:{data?:{reason?:string}}}})?.response?.data?.data?.reason;
        if(extraction&&reason==='INTAKE_EXTRACTION_REJECTED'){unknown.value=false;blocked.value=false;error.value=intakeError(cause);}
        else failure(cause, 'other');
        if (unknown.value && recovery) {
          uncertainMaterial.value = recovery;
          error.value = kind === 'upload' ? '上传结果待核对，请查看当前附件。' : '解析结果待核对，请查看当前状态。';
        }
      }
    }
    finally { if (token === epoch) busy.value = false; }
  }
  async function parse(fileId?: string) {
    const row = current.value; if (!row) return;
    await material(() => recruitmentIntakesApi.parse(row.id, revision.value, fileId), '解析已开始，手填资料会保留。', 'parse');
  }
  async function extractAttachment(partId:string){const row=current.value;if(!row)return;await material(()=>recruitmentIntakesApi.extractAttachment(row.id,revision.value,partId),'附件已提取，请预览并核对资料。','upload',true);}
  function applySuggestions() {
    if (!editable.value || busy.value || unknown.value || blocked.value) return;
    draft.value = applyIntakeSuggestions(draft.value, current.value?.parseResult?.fields || {}, chosenSuggestions.value); chosenSuggestions.value = [];
  }
  async function upload(file: File) {
    if (!editable.value || busy.value || preparing.value || blocked.value || unknown.value) return;
    if (!TALENT_FILE_EXTENSIONS.includes(file.name.split('.').pop()?.toLowerCase() || '') || !file.size) { error.value = '请选择 PDF、Word、JPG 或 PNG 简历。'; return; }
    const token = epoch; preparing.value = true;
    try {
      const prepared = await prepareTalentFile(file);
      if (prepared.size > TALENT_MAX_FILE_BYTES) { error.value = '简历文件不能超过20MB。'; return; }
      if (token !== epoch || !canEdit.value) return;
      if (!current.value || dirty.value) await save();
      const row = current.value;
      if (!row || token !== epoch || !canEdit.value || blocked.value || unknown.value || dirty.value) return;
      await material(() => recruitmentIntakesApi.upload(row.id, revision.value, prepared), '简历已上传，请核对资料；也可选用解析。', 'upload');
    } catch (cause) { if (token === epoch) error.value = intakeError(cause); }
    finally { if (token === epoch) preparing.value = false; }
  }
  async function close() {
    const row = current.value; if (!row) return;
    if (!closeReason.value.trim() || closeReason.value.length > 2000) { error.value = '请填写关闭原因（最多2000字）。'; return; }
    await material(() => recruitmentIntakesApi.close(row.id, { expectedRevision: revision.value, reason: closeReason.value.trim() }), '收件已关闭，来源和原跟进记录保留。');
  }
  async function associate(target: RecruitmentIntake) {
    const row = current.value; if (!row || row.transport !== 'email' || target.state !== 'awaiting_resume') return;
    await material(() => recruitmentIntakesApi.associate(row.id, { expectedRevision: revision.value, targetIntakeId: target.id, expectedTargetRevision: target.revision }), '已关联原待收简历，来源及跟进记录保留。');
  }
  watch(() => draft.value.phone, () => { ++phoneEpoch; phone.value = null; checkedPhone.value = ''; phoneCheckError.value = ''; reuseExisting.value = false; checkingPhone.value = false; existingProfile.value = null; existingApplications.value = []; existingApplicationId.value = ''; existingLoad = null; }, { flush: 'sync' });
  watch(() => form.sourceChannel, source => { draft.value.sourceChannel = source || undefined; });
  watch(reuseExisting, reuse => { if (reuse) void loadExisting(); else { existingApplicationId.value = ''; existingProfile.value = null; existingApplications.value = []; } });
  watch(() => ({ ...draft.value }), value => { fieldErrors.value = validateIntakeDraft(value, requireIdentity); });
  watch([() => auth.user?.id, canEdit], () => { reset(); });
  watch(opened, value => { if (!value) stopPolling(); });
  onScopeDispose(() => { ++epoch; ++phoneEpoch; stopPolling(); });
  fill();
  return { mergeSources,extractAttachment, current, opened, loading, busy: computed(() => busy.value || preparing.value), editable, error, result, revision, blocked, unknown, canReconfirmVersion, reconfirmLabel, form, draft, application, dirty,
    phone, checkingPhone, phoneCheckError, reuseExisting, chosenSuggestions, closeReason, createIntent, confirmIntent, fieldErrors,
    existingProfile, existingApplications, existingApplicationId, existingLoading, existingError, existingFollowUpPlan, followUpPlanAction,
    followUpSources, followUpSourceIntakeId, selectedFollowUpSource, followUpSourceError,
    open, start, save, refresh, reconfirm, checkPhone, loadExisting, confirm, parse, applySuggestions, upload, close, associate, reset };
}
