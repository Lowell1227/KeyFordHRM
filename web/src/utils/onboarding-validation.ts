import type { EmployeeCreateDraftPayload } from '@/api/employee-archives.api';
import { validateContractDates } from '@/utils/employee-contract-validation';

function calendarDay(value: unknown): boolean {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isHistoricalFirstHire(employee: { employeeStatus?: unknown; effectiveTo?: unknown }): boolean {
  if (employee.employeeStatus === 'resigned') return true;
  if (typeof employee.effectiveTo !== 'string' || !employee.effectiveTo) return false;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return employee.effectiveTo.slice(0, 10) < today;
}

export function validateOnboardingStep(input: EmployeeCreateDraftPayload, step: number): Record<string, string> {
  const errors: Record<string, string> = {};
  const present = (value: unknown) => value !== null && value !== undefined && String(value).trim() !== '';
  const required = (path: string, value: unknown, message: string) => { if (!present(value)) errors[path] = message; };
  const text = (path: string, value: unknown, max: number) => {
    if (present(value) && (typeof value !== 'string' || value.length > max)) errors[path] = `最多填写 ${max} 个字符`;
  };
  const date = (path: string, value: unknown) => { if (present(value) && !calendarDay(value)) errors[path] = '请填写有效日期'; };
  const integer = (path: string, value: unknown, max: number) => {
    if (present(value) && (!Number.isInteger(value) || Number(value) < 0 || Number(value) > max)) errors[path] = `请填写 0 至 ${max} 的整数`;
  };
  const employee = input.employee ?? {};
  const profile = input.profile ?? {};
  if (step === 0) {
    required('employee.name', input.name, '请填写姓名');
    text('employee.name', input.name, 50);
    if (present(input.phone) && !/^1\d{10}$/.test(String(input.phone))) errors['profile.phone'] = '请填写完整的 11 位手机号';
    if (present(input.idNumber) && !/^(?:\d{15}|\d{17}[\dX])$/.test(String(input.idNumber))) errors['profile.idNumber'] = '请填写完整的身份证号，或清空后稍后补充';
  }
  if (step === 1) {
    required('employee.companyText', employee.contractSubjectId || employee.companyText || input.company, '请选择所属公司');
    required('employee.deptId', input.deptId, '请选择部门');
    required('employee.positionId', input.positionId, '请选择岗位目录中的岗位');
    const historical = isHistoricalFirstHire(input);
    required('employee.entryDate', input.entryDate, historical ? '请选择入职日期' : '请选择拟到岗日期');
    if (historical) required('employee.effectiveFrom', input.effectiveFrom, '请选择任职开始日期');
    else if (input.entryDate && input.effectiveFrom && input.entryDate !== input.effectiveFrom) {
      errors['employee.entryDate'] = '原日期不一致，请重新选择拟到岗日期';
    }
    required('employee.employmentType', input.employmentType, '请选择用工类型');
    required('employee.employeeStatus', input.employeeStatus, '请选择员工状态');
    for (const key of ['entryDate', 'effectiveFrom', 'effectiveTo'] as const) date(`employee.${key}`, input[key]);
    for (const key of ['plannedRegularDate', 'actualRegularDate', 'leaveDate']) date(`employee.${key}`, employee[key]);
    if (input.effectiveTo && input.effectiveFrom && input.effectiveTo < input.effectiveFrom) errors['employee.effectiveTo'] = '任职结束日期不能早于任职开始日期';
    integer('employee.probationMonths', employee.probationMonths, 12);
    for (const [key, max] of Object.entries({ companyText: 150, position: 100, jobGrade: 30, jobFamily: 100, workLocation: 100 })) text(`employee.${key}`, employee[key], max);
  }
  if (step === 2) {
    for (const [key, max] of Object.entries({ gender: 20, ethnicity: 50, education: 50, professionalTitle: 100, school: 200, major: 100,
      maritalStatus: 30, childrenStatus: 30, politicalStatus: 50, nativePlace: 100, householdType: 50, idAddress: 500, currentAddress: 500,
      emergencyContactName: 100, emergencyContactRelation: 50, emergencyContactPhone: 30, socialSecurityStatus: 50, housingFundStatus: 50,
      bankName: 100, bankBranch: 200, bankAccount: 50 })) text(`profile.${key}`, profile[key], max);
    integer('profile.childrenCount', profile.childrenCount, 20);
    for (const key of ['birthDate', 'graduationDate', 'socialSecurityStartDate', 'housingFundStartDate']) date(`profile.${key}`, profile[key]);
    const contracts = input.contracts ?? [];
    if (contracts.length > 20) errors.contracts = '最多填写 20 份合同';
    contracts.forEach((contract, index) => {
      for (const [key, max] of Object.entries({ contractType: 30, name: 150, signingCompany: 150, termType: 100,
        originalCompany: 150, newCompany: 150, confidentialityAgreement: 50, nonCompeteAgreement: 50, portraitAgreement: 50 })) {
        text(`contracts.${index}.${key}`, contract[key], max);
      }
      for (const [key, error] of Object.entries(validateContractDates(contract))) errors[`contracts.${index}.${key}`] = error;
    });
  }
  return errors;
}
