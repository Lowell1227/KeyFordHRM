<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { contractSubjectsApi, type ContractSubject } from '@/api/contract-subjects.api';
import type { PayrollScopeCandidate, PayrollRuleConfig } from '@/types/payroll.types';
import { isInPayrollScope } from './payroll-employee-scope-form';
const props = defineProps<{
  modelValue: PayrollRuleConfig['employeeScope']; employees: PayrollScopeCandidate[];
  loading: boolean; loadError: string; errors: Record<string, string>; payerName?: string; month: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [NonNullable<PayrollRuleConfig['employeeScope']>]; retry: [] }>();
const selected = computed(() => props.modelValue?.employeeIds ?? []);
const evidence = computed(() => props.modelValue?.evidenceRef ?? '');
const companies = ref<ContractSubject[]>([]);
const companyError = ref('');
const companyLoading = ref(false);
const companyIds = computed(() => props.modelValue?.affiliationCompanyIds ?? []);
const excluded = computed(() => props.modelValue?.excludedEmployeeIds ?? []);
const conflicts = computed(() => props.employees.filter(person => person.unavailableReason));
const included = computed(() => props.employees.filter(person => !person.unavailableReason && isInPayrollScope(person, props.modelValue)));
const exclusions = computed(() => props.employees.filter(person => excluded.value.includes(person.id)
  || person.affiliationCompanyIds?.some(id => companyIds.value.includes(id)) && !selected.value.includes(person.id)));
const unknownCompanyIds = computed(() => companyIds.value.filter(id => !companies.value.some(row => row.id === id)));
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
    <el-alert v-if="loadError" :title="loadError" type="error" :closable="false"><el-button link type="primary" @click="emit('retry')">重新读取</el-button></el-alert>
    <el-alert v-if="conflicts.length" :title="`${conflicts.length}人任职记录冲突，暂不可选择，请先核对员工档案`" type="warning" :closable="false" />
    <el-form-item label="纳入的归属公司" :error="errors.affiliationCompanyIds">
      <el-select :model-value="companyIds" multiple filterable collapse-tags collapse-tags-tooltip fit-input-width
        aria-label="纳入的归属公司" :loading="companyLoading" :disabled="!!companyError" placeholder="选择由当前发薪公司发放的归属公司" @update:model-value="affiliationCompanyIds => update({ affiliationCompanyIds })">
        <el-option v-for="id in unknownCompanyIds" :key="id" :value="id" label="原关联公司" disabled />
        <el-option v-for="company in companies" :key="company.id" :value="company.id" :label="company.name + (company.isActive ? '' : '（已停用）')" />
      </el-select>
      <small v-if="companyError" role="alert">{{ companyError }} <el-button link type="primary" @click="loadCompanies">重新加载</el-button></small>
      <small v-else>按工资归属月的有效任职自动纳入，可关联多家归属公司。</small>
    </el-form-item>
    <el-form-item :label="companyIds.length ? '另行指定纳入的人员' : '本主体发薪人员'" :error="errors.employeeIds">
      <el-select :model-value="selected" multiple filterable fit-input-width :loading="loading" :disabled="loading || !!loadError" placeholder="请选择已确认的发薪人员" @update:model-value="employeeIds => update({ employeeIds })">
        <el-option v-for="person in employees" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo ?? ''}${person.unavailableReason ? ' · 任职记录冲突' : ''}`" :disabled="!!person.unavailableReason && !selected.includes(person.id)" />
      </el-select>
    </el-form-item>
    <el-form-item v-if="companyIds.length" label="从归属公司范围排除" :error="errors.excludedEmployeeIds">
      <el-select :model-value="excluded" multiple filterable collapse-tags collapse-tags-tooltip fit-input-width :loading="loading"
        aria-label="从归属公司范围排除" :disabled="loading || !!loadError" placeholder="有单独发薪安排时选择人员" @update:model-value="excludedEmployeeIds => update({ excludedEmployeeIds })">
        <el-option v-for="person in exclusions" :key="person.id" :value="person.id" :label="`${person.name} ${person.employeeNo ?? ''}`" />
        <el-option v-for="id in excluded.filter(id => !employees.some(person => person.id === id))" :key="id" :value="id" label="原排除人员" />
      </el-select>
      <small v-if="!loading && !loadError" role="status">本月预计纳入 {{ included.length }} 人，任职冲突待核对。</small>
    </el-form-item>
    <el-form-item label="发薪归属确认依据" :error="errors.evidenceRef">
      <el-input :model-value="evidence" type="textarea" :rows="2" maxlength="200" @update:model-value="evidenceRef => update({ evidenceRef })" />
    </el-form-item>
  </section>
</template>
<style scoped>
h3 { font-size: 15px; margin: 22px 0 14px; }
:deep(.el-select) { width: 100%; }
.el-alert { margin-bottom: 12px; }
small { color: #667085; }
.scope-context { margin: -4px 0 14px; color: #475467; font-size: 13px; overflow-wrap: anywhere; }
</style>
