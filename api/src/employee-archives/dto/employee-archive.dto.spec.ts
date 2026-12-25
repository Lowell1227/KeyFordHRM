import { ValidationPipe } from '@nestjs/common';
import { CreateEmploymentRecordDto, ReviseEmployeeResignationDatesDto, CreateEmployeeDto, SaveEmployeeCreateDraftDto, SubmitEmployeeArchiveDraftDto } from './employee-archive.dto';

describe('resignation date input', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true,
    transformOptions: { enableImplicitConversion: true } });
  const body = { effectiveFrom: '2037-03-01', changeType: 'resignation',
    employeeStatus: 'resigned', employmentType: 'full_time', requestVersion: 1,
    lastWorkingDate: '2037-02-15', leaveDate: '2037-02-28' };
  it.each([CreateEmploymentRecordDto, ReviseEmployeeResignationDatesDto])('validates date labels with %p', async metatype => {
    await expect(pipe.transform(body, { type: 'body', metatype })).resolves.toMatchObject({
      lastWorkingDate: new Date('2037-02-15'), leaveDate: new Date('2037-02-28'),
    });
    for (const field of ['lastWorkingDate', 'leaveDate']) {
      await expect(pipe.transform({ ...body, [field]: '2037-02-31' }, { type: 'body', metatype })).rejects.toThrow();
    }
  });
});

describe('SubmitEmployeeArchiveDraftDto with the production validation pipe', () => {
  const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false,
    transformOptions: { enableImplicitConversion: true } });

  it('retains contract rows as objects through implicit conversion and JSON persistence', async () => {
    const body = { employee: {}, profile: {}, contracts: [{ contractType: 'contract', sequence: 0,
      name: 'Synthetic back-signed contract', signingCompany: 'Synthetic subject', signedAt: '2026-11-12',
      effectiveFrom: '2025-11-14', expiresAt: '2028-10-14', termType: '', originalCompany: '', newCompany: '',
      confidentialityAgreement: '', nonCompeteAgreement: '', portraitAgreement: '', images: [], attachments: [],
      contractSubjectId: '454ff4f9-4d7d-44e8-ba83-1409ccba466e' }] };
    const dto = await pipe.transform(body, { type: 'body', metatype: SubmitEmployeeArchiveDraftDto });
    expect(Array.isArray(dto.contracts[0])).toBe(false);
    expect(JSON.parse(JSON.stringify(dto))).toEqual(body);
  });

  it('preserves legacy fields, typed material metadata and invalid raw dates for business validation', async () => {
    const body = { employee: {}, profile: {}, contracts: [{ id: 'legacy-contract', contractType: 'legacy-custom',
      signedAt: 123, effectiveFrom: null, termType: 'Legacy term', sequence: 7,
      attachments: [{ name: 'Synthetic.pdf', url: '/storage/synthetic.pdf', size: 42, mimeType: 'application/pdf' }],
      images: [], sourceCells: ['A1'] }] };
    const dto = await pipe.transform(body, { type: 'body', metatype: SubmitEmployeeArchiveDraftDto });
    expect(JSON.parse(JSON.stringify(dto.contracts))).toEqual(body.contracts);
    expect(dto.contracts[0].signedAt).toBe(123);
    expect(dto.contracts[0].attachments[0].size).toBe(42);
  });
});

import { CreateEmployeeReentryDto, ReviseEmployeeArrivalDateDto } from './employee-onboarding.dto';

describe('CreateEmployeeDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: false,
    transformOptions: { enableImplicitConversion: true },
  });

  it.each([
    ['employee', 'jobGrade', 30], ['profile', 'gender', 20], ['profile', 'childrenStatus', 30],
    ['contracts', 'name', 150], ['contracts', 'signingCompany', 150], ['contracts', 'confidentialityAgreement', 50],
  ])('F05 fits the database column for %s.%s', async (section, key, limit) => {
    const base = { name: 'Synthetic', company: 'fuede', deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: '2026-11-14', effectiveFrom: '2026-11-14', employmentType: 'full_time', employeeStatus: 'probation' };
    const body = (length: number) => ({ ...base, [section]: section === 'contracts' ? [{ [key]: 'x'.repeat(length) }] : { [key]: 'x'.repeat(length) } });
    await expect(pipe.transform(body(limit), { type: 'body', metatype: CreateEmployeeDto })).resolves.toBeDefined();
    await expect(pipe.transform(body(limit + 1), { type: 'body', metatype: CreateEmployeeDto })).rejects.toThrow();
  });

  it.each([SaveEmployeeCreateDraftDto, CreateEmployeeDto, CreateEmployeeReentryDto, ReviseEmployeeArrivalDateDto])(
    'validates probation date mode on %p', async metatype => {
      const body = metatype === ReviseEmployeeArrivalDateDto ? { arrivalDate: '2026-12-21', requestVersion: 2 }
        : metatype === CreateEmployeeReentryDto ? { effectiveDate: '2026-12-21', employmentType: 'full_time', employeeStatus: 'probation' }
        : { name: 'Synthetic', deptId: '30000000-0000-4000-8000-000000000001',
          entryDate: '2026-12-21', effectiveFrom: '2026-12-21', employmentType: 'full_time', employeeStatus: 'probation' };
      for (const plannedRegularDateMode of ['auto', 'manual']) {
        await expect(pipe.transform({ ...body, plannedRegularDateMode }, { type: 'body', metatype }))
          .resolves.toMatchObject({ plannedRegularDateMode });
      }
      await expect(pipe.transform({ ...body, plannedRegularDateMode: 'unexpected' }, { type: 'body', metatype })).rejects.toThrow();
    });

  it.each(['entryDate', 'effectiveFrom'])('rejects a normalized impossible first-hire %s', async field => {
    const body = { name: 'Synthetic', deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: '2037-02-28', effectiveFrom: '2037-02-28', employmentType: 'full_time', employeeStatus: 'probation' };
    for (const metatype of [CreateEmployeeDto, SaveEmployeeCreateDraftDto]) {
      for (const invalid of ['2037-02-31', ' 2037-02-31 ', '2037-2-31']) {
        await expect(pipe.transform({ ...body, [field]: invalid }, { type: 'body', metatype })).rejects.toThrow();
      }
      for (const [valid, expected] of [['2037-02-28T00:00:00.000Z', '2037-02-28'], [' 2037-02-28 ', '2037-02-28'], ['2037-2-8', '2037-02-08']]) {
        await expect(pipe.transform({ ...body, [field]: valid }, { type: 'body', metatype })).resolves.toMatchObject({ [field]: new Date(expected) });
      }
    }
  });

  it.each(['effectiveDate', 'plannedRegularDate'])('rejects a normalized impossible reentry %s', async field => {
    const body = { effectiveDate: '2037-02-28', plannedRegularDate: '2037-05-28', employmentType: 'full_time', employeeStatus: 'probation' };
    for (const invalid of ['2037-02-31', ' 2037-02-31 ', '2037-2-31']) {
      await expect(pipe.transform({ ...body, [field]: invalid }, { type: 'body', metatype: CreateEmployeeReentryDto })).rejects.toThrow();
    }
    for (const [valid, expected] of [['2037-02-28T00:00:00.000Z', '2037-02-28'], [' 2037-02-28 ', '2037-02-28'], ['2037-2-8', '2037-02-08']]) {
      await expect(pipe.transform({ ...body, [field]: valid }, { type: 'body', metatype: CreateEmployeeReentryDto })).resolves.toMatchObject({ [field]: new Date(expected) });
    }
  });

  it.each([['', null], ['  ', null], [null, null], [0, 0], ['0', 0]])('keeps blank probation months distinct from zero (%j)', async (input, expected) => {
    const result = await pipe.transform({ name: 'Synthetic', employee: { probationMonths: input } },
      { type: 'body', metatype: SaveEmployeeCreateDraftDto });
    expect(result.employee.probationMonths).toBe(expected);
  });

  it('accepts the real name-only wizard draft payload with unfilled optional dates and department', async () => {
    const result = await pipe.transform({
      name: '草稿员工', deptId: '', entryDate: '', effectiveFrom: '',
      employee: { plannedRegularDate: '', actualRegularDate: '', leaveDate: '' },
      profile: { birthDate: '', graduationDate: '', socialSecurityStartDate: '', housingFundStartDate: '' },
      contracts: [{ signedAt: '', effectiveFrom: '', expiresAt: '' }],
    }, { type: 'body', metatype: SaveEmployeeCreateDraftDto });
    expect(result.deptId).toBeNull();
    expect(result.entryDate).toBeNull();
    expect(result.employee.leaveDate).toBeNull();
  });

  it('allows empty optional dates but still requires employment dates on submission', async () => {
    const body = { name: '新员工', company: 'fuede', deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: '2026-09-26', effectiveFrom: '2026-09-26', employmentType: 'full_time',
      employeeStatus: 'probation', employee: { leaveDate: '', actualRegularDate: '' }, profile: { birthDate: '' } };
    await expect(pipe.transform(body, { type: 'body', metatype: CreateEmployeeDto })).resolves.toBeDefined();
    await expect(pipe.transform({ ...body, entryDate: '' }, { type: 'body', metatype: CreateEmployeeDto })).rejects.toThrow();
  });

  it('strips nested fields that are outside the employee creation wizard boundary', async () => {
    const value = await pipe.transform({
      name: '白名单员工', company: 'fuede', deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: '2026-09-18', effectiveFrom: '2026-09-18',
      employmentType: 'full_time', employeeStatus: 'probation',
      employee: { jobGrade: 'P2', organizationEnsurePaths: [['不应创建的部门']], sysRole: 'admin' },
      profile: { education: '本科', unexpectedSecret: 'drop-me' },
      contracts: [{ contractType: 'contract', name: '劳动合同', organizationPath: ['drop-me'] }],
      performance: { managerId: null, canApproveAnything: true },
    }, { type: 'body', metatype: CreateEmployeeDto });

    expect(value.employee).toEqual({ jobGrade: 'P2' });
    expect(value.profile).toEqual({ education: '本科' });
    expect(value.contracts).toEqual([{ contractType: 'contract', name: '劳动合同' }]);
    expect(value.performance).toEqual({ managerId: null });
  });

  it('rejects impossible calendar dates in nested archive fields', async () => {
    await expect(pipe.transform({
      name: '日期校验员工', company: 'fuede', deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: '2026-09-18', effectiveFrom: '2026-09-18',
      employmentType: 'full_time', employeeStatus: 'probation',
      employee: { plannedRegularDate: '2026-02-30' },
      profile: { birthDate: '1990-13-01' },
      contracts: [{ signedAt: 'not-a-date' }],
    }, { type: 'body', metatype: CreateEmployeeDto })).rejects.toThrow();
  });

  it('accepts valid UUID v5 manager IDs when saving a new-employee draft', async () => {
    const result = await pipe.transform({
      name: '草稿员工',
      rosterManagerId: '886313e1-3b8a-5372-9b90-0c9aee199e5d',
      performanceManagerId: '21f7f8de-8051-5b89-8680-0195ef798b6a',
      performance: { managerId: '21f7f8de-8051-5b89-8680-0195ef798b6a' },
    }, { type: 'body', metatype: SaveEmployeeCreateDraftDto });

    expect(result.rosterManagerId).toBe('886313e1-3b8a-5372-9b90-0c9aee199e5d');
    expect(result.performanceManagerId).toBe('21f7f8de-8051-5b89-8680-0195ef798b6a');
    expect(result.performance.managerId).toBe('21f7f8de-8051-5b89-8680-0195ef798b6a');
  });

  it('accepts valid UUID v5 manager IDs when submitting a new employee', async () => {
    const result = await pipe.transform({
      name: '新员工', company: 'fuede', deptId: '30000000-0000-4000-8000-000000000001',
      entryDate: '2026-09-29', effectiveFrom: '2026-09-29', employmentType: 'full_time',
      employeeStatus: 'probation', rosterManagerId: '886313e1-3b8a-5372-9b90-0c9aee199e5d',
      performanceManagerId: '21f7f8de-8051-5b89-8680-0195ef798b6a',
      performance: { managerId: '21f7f8de-8051-5b89-8680-0195ef798b6a' },
    }, { type: 'body', metatype: CreateEmployeeDto });

    expect(result.rosterManagerId).toBe('886313e1-3b8a-5372-9b90-0c9aee199e5d');
    expect(result.performanceManagerId).toBe('21f7f8de-8051-5b89-8680-0195ef798b6a');
    expect(result.performance.managerId).toBe('21f7f8de-8051-5b89-8680-0195ef798b6a');
  });

  it.each([
    [{ rosterManagerId: 'FD300055' }, '花名册直属主管信息无效，请重新选择'],
    [{ performanceManagerId: 'FD300055' }, '绩效直属上级信息无效，请重新选择'],
    [{ performance: { managerId: 'FD300055' } }, '绩效直属上级信息无效，请重新选择'],
  ])('returns a business-facing message for invalid manager input %#', async (managerInput, message) => {
    const validation = pipe.transform({ name: '草稿员工', ...managerInput }, {
      type: 'body', metatype: SaveEmployeeCreateDraftDto,
    });
    await expect(validation).rejects.toMatchObject({
      response: { message: [expect.stringContaining(message)] },
    });
    await expect(validation).rejects.not.toMatchObject({
      response: { message: [expect.stringContaining('must be a UUID')] },
    });
  });
});
