<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { contractSubjectsApi, type ContractSubject } from '@/api/contract-subjects.api';
import type { PayrollScopeCandidate, PayrollRuleConfig } from '@/types/payroll.types';
import { isInPayrollScope } from './payroll-employee-scope-form';
const props = defineProps<{
  modelValue: PayrollRuleConfig['employeeScope']; employees: PayrollScopeCandidate[];
  loading: boolean; loadError: string; errors: Record<string, string>; payerId?: string; payerName?: string; month: string;
  candidatesLoaded?: boolean; canApplyCompanyScope?: boolean; canConfirmCompanyScope?: boolean; companyScopeSuggested?: boolean;
}>();
const emit = defineEmits<{
  'update:modelValue': [NonNullable<PayrollRuleConfig['employeeScope']>];
  retry: [];
  'apply-company-scope': [];
  'confirm-company-scope': [];
}>();
const selected = computed(() => props.modelValue?.employeeIds ?? []);
const evidence = computed(() => props.modelValue?.evidenceRef ?? '');
const companies = ref<ContractSubject[]>([]);
const companyError = ref('');
const companyLoading = ref(false);
const editing = ref(false);
const companyIds = computed(() => props.modelValue?.affiliationCompanyIds ?? []);
const excluded = computed(() => props.modelValue?.excludedEmployeeIds ?? []);
const usesArchiveCompanies = computed(() => companyIds.value.length > 0);
const hasScope = computed(() => usesArchiveCompanies.value || selected.value.length > 0);
const canShowEstimates = computed(() => !props.loading && !props.loadError && props.candidatesLoaded !== false);
const unresolved = computed(() => props.employees.filter(person => person.unavailableReason));
const inScopeConflicts = computed(() => unresolved.value.filter(person => isInPayrollScope(person, props.modelValue)));
const included = computed(() => props.employees.filter(person => !person.unavailableReason && isInPayrollScope(person, props.modelValue)));
function matchesArchiveCompany(person: PayrollScopeCandidate) {
  return person.affiliationCompanyIds?.some(id => companyIds.value.includes(id)) ?? false;
}
const archiveCount = computed(() => included.value.filter(person => matchesArchiveCompany(person) && !excluded.value.includes(person.id)).length);
const separateCount = computed(() => included.value.length - archiveCount.value);
const manualOptions = computed(() => props.employees.filter(person => selected.value.includes(person.id)
  || excluded.value.includes(person.id) || !matchesArchiveCompany(person)));
const missingSelectedIds = computed(() => selected.value.filter(id => !props.employees.some(person => person.id === id)));
const missingExcludedIds = computed(() => excluded.value.filter(id => !props.employees.some(person => person.id === id)));
const exclusions = computed(() => props.employees.filter(person => excluded.value.includes(person.id)
  || matchesArchiveCompany(person) && !selected.value.includes(person.id)));
const unknownCompanyIds = computed(() => companyIds.value.filter(id => !companies.value.some(row => row.id === id)));
const companyNames = computed(() => companyIds.value.map(id => companies.value.find(company => company.id === id)?.name
  ?? (id === props.payerId ? props.payerName : undefined) ?? '原关联公司'));
const scopeHasFieldError = computed(() => !!(props.errors.affiliationCompanyIds || props.errors.employeeIds || props.errors.excludedEmployeeIds));
watch(scopeHasFieldError, invalid => { if (invalid) editing.value = true; }, { immediate: true });
async function loadCompanies() {
  companyLoading.value = true; companyError.value = '';
  try { companies.value = await contractSubjectsApi.findAll(true); }
  catch { companyError.value = '归属公司加载失败'; }
  finally { companyLoading.value = false; }
}
onMounted(loadCompanies);
function update(change: Partial<NonNullable<PayrollRuleConfig['employeeScope']>>) {
  const value = { employeeIds: [...selected.value], evidenceRef: evidence.value, ...props.modelValue, ...change };
  // The last company removal also clears exceptions to company-based selection.
  if (!value.affiliationCompanyIds?.length) delete value.excludedEmployeeIds;
  else if (value.excludedEmployeeIds?.length) value.excludedEmployeeIds = value.excludedEmployeeIds.filter(id => !value.employeeIds.includes(id));
  emit('update:modelValue', value);
}
</script>
<template>
  <section>
    <h3>发薪人员</h3>
    <p v-if="payerName" class="scope-context">发薪公司 <strong>{{ payerName }}</strong> · 工资归属月 {{ month }}</p>
    <div class="scope-summary" data-testid="payroll-employee-scope-summary">
      <p v-if="usesArchiveCompanies"><strong>员工档案归属</strong> {{ companyNames.join('、') }}</p>
      <p v-else-if="hasScope"><strong>按指定人员纳入</strong></p>
      <p v-else><strong>待设置发薪范围</strong></p>
      <p v-if="usesArchiveCompanies" class="scope-help">按本月有效任职从员工档案自动纳入，入职、离职和调动随档案更新。</p>
      <p v-else-if="hasScope" class="scope-help">当前范围按单独指定且在本月有效任职的员工生成。</p>
      <p v-else class="scope-help">设置员工档案归属公司，即可按本月有效任职自动纳入。</p>
      <p v-if="companyScopeSuggested" class="scope-help">已建议纳入本公司档案人员。请核实本公司实际为这些员工发薪。</p>
      <p v-if="loading" class="scope-help" role="status">正在读取本月任职档案…</p>
      <p v-else-if="hasScope && canShowEstimates" role="status">
        <strong>本月预计纳入 {{ included.length }} 人</strong>
        <span v-if="usesArchiveCompanies"> · 按档案自动纳入 {{ archiveCount }} 人</span>
        <span v-if="separateCount"> · 单独纳入 {{ separateCount }} 人</span>
      </p>
    </div>
    <el-alert v-if="loadError" :title="loadError" type="error" :closable="false"><el-button link type="primary" @click="emit('retry')">重新读取</el-button></el-alert>
    <el-alert v-else-if="canShowEstimates && inScopeConflicts.length"
      :title="`范围内 ${inScopeConflicts.length} 人有任职记录冲突，请核对员工档案`" type="warning" :closable="false" />
    <div class="scope-actions">
      <el-button v-if="canApplyCompanyScope" plain type="primary" @click="emit('apply-company-scope')">按本公司档案纳入</el-button>
      <el-button v-if="canConfirmCompanyScope" plain type="primary" @click="emit('confirm-company-scope')">确认按本公司档案发薪</el-button>
      <el-button link type="primary" :aria-expanded="editing" aria-controls="payroll-employee-scope-options" @click="editing = !editing">
        档案范围与人员例外
      </el-button>
    </div>
    <div v-show="editing" id="payroll-employee-scope-options" class="scope-options">
      <p class="scope-help">顶部的发薪公司是工资发放主体。这里选择员工档案上的公司，由该主体为其人员发薪。只有存在跨公司发薪安排时，才需纳入其他公司的员工。</p>
      <el-form-item label="员工档案归属公司" :error="errors.affiliationCompanyIds">
        <el-select :model-value="companyIds" multiple filterable collapse-tags collapse-tags-tooltip fit-input-width
          aria-label="员工档案归属公司" :loading="companyLoading" :disabled="!!companyError" placeholder="选择自动纳入员工的档案归属公司" @update:model-value="affiliationCompanyIds => update({ affiliationCompanyIds })">
          <el-option v-for="id in unknownCompanyIds" :key="id" :value="id" :label="id === payerId ? payerName ?? '原关联公司' : '原关联公司'" disabled />
          <el-option v-for="company in companies" :key="company.id" :value="company.id" :label="company.name + (company.isActive ? '' : '（已停用）')" />
        </el-select>
        <small v-if="companyError" role="alert">{{ companyError }} <el-button link type="primary" @click="loadCompanies">重新加载</el-button></small>
      </el-form-item>
      <el-form-item label="单独纳入的员工" :error="errors.employeeIds">
        <el-select :model-value="selected" multiple filterable collapse-tags collapse-tags-tooltip fit-input-width
          aria-label="单独纳入的员工" :loading="loading" :disabled="loading || !!loadError" placeholder="仅选择有单独发薪安排的员工" @update:model-value="employeeIds => update({ employeeIds })">
          <el-option v-for="person in manualOptions" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo ?? ''}${person.unavailableReason ? ' · 任职记录冲突' : ''}`" :disabled="!!person.unavailableReason && !selected.includes(person.id)" />
          <el-option v-for="id in missingSelectedIds" :key="id" :value="id" label="原指定人员（本期未匹配）" />
        </el-select>
        <small v-if="canShowEstimates && unresolved.length > inScopeConflicts.length">其他候选中 {{ unresolved.length - inScopeConflicts.length }} 人有任职记录冲突，暂不可纳入。</small>
      </el-form-item>
      <el-form-item v-if="usesArchiveCompanies || errors.excludedEmployeeIds" label="从自动范围排除" :error="errors.excludedEmployeeIds">
        <el-select :model-value="excluded" multiple filterable collapse-tags collapse-tags-tooltip fit-input-width :loading="loading"
          aria-label="从自动范围排除" :disabled="loading || !!loadError" placeholder="有单独发薪安排时选择员工" @update:model-value="excludedEmployeeIds => update({ excludedEmployeeIds })">
          <el-option v-for="person in exclusions" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo ?? ''}`" />
          <el-option v-for="id in missingExcludedIds" :key="id" :value="id" label="原排除人员（本期未匹配）" />
        </el-select>
      </el-form-item>
    </div>
    <el-form-item label="发薪范围依据" :error="errors.evidenceRef" required>
      <el-input :model-value="evidence" type="textarea" :rows="2" maxlength="200" placeholder="填写确认发薪范围的依据" @update:model-value="evidenceRef => update({ evidenceRef })" />
    </el-form-item>
  </section>
</template>
<style scoped>
h3 { font-size: 15px; margin: 22px 0 14px; }
:deep(.el-select) { width: 100%; }
.el-alert { margin-bottom: 12px; }
small, .scope-help { color: var(--el-text-color-secondary); }
.scope-context { margin: -4px 0 12px; color: var(--el-text-color-secondary); font-size: 13px; overflow-wrap: anywhere; }
.scope-summary { padding: 10px 12px; margin-bottom: 10px; border: 1px solid var(--el-border-color-light); border-radius: var(--el-border-radius-base); }
.scope-summary p { margin: 0; overflow-wrap: anywhere; }
.scope-summary p + p { margin-top: 4px; }
.scope-help { font-size: 13px; line-height: 1.5; }
.scope-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-bottom: 12px; }
.scope-actions :deep(.el-button + .el-button) { margin-left: 0; }
.scope-options > .scope-help { margin: 0 0 10px; }
</style>
