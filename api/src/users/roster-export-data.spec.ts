import * as ExcelJS from 'exceljs';
import { rosterArchiveCells, selectRosterContracts, rosterContractDateStatus } from './roster-export-data';
import { buildRosterWorkbook, RosterWorkbookItem } from './users.excel';
import { rosterExportFieldGroups, parseRosterExportColumns, DEFAULT_ROSTER_EXPORT_COLUMNS } from './roster-export-catalog';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const employee = (overrides: Partial<RosterWorkbookItem> = {}): RosterWorkbookItem => ({
  id: 'fictional-employee', employeeNo: '00042', name: '=SUM(1,2)', phone: null, email: null, avatarUrl: null,
  deptId: 'fictional-department', deptName: '示例部门', position: null, sysRole: 'employee', systemPermission: 'standard_user',
  hrCapabilities: [], businessIdentities: [], status: 'active', employmentType: 'full_time', directManagerId: null,
  directManagerName: null, directReportCount: 0, isAssessorOnly: false, canViewAll: false, entryDate: null,
  companyTenure: '待完善', dingtalkBindingState: 'unbound', archivedAt: null, matchedHistoricalEmployeeNo: null,
  ...overrides,
});

describe('roster archive export', () => {
  it.each([
    ['full_time', '全职'], ['part_time', '兼职'], ['internship', '实习'], ['rehire', '返聘'], ['external', '外部'],
  ])('exports the employment type %s with the same label as the form', async (employmentType, label) => {
    const cells = rosterArchiveCells({ status: 'active', employmentType });
    expect(cells.employmentType).toBe(label);
    const built = await buildRosterWorkbook([employee({ archiveFields: cells })], ['employmentType']);
    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(await built.xlsx.writeBuffer() as any);
    expect(reloaded.getWorksheet('花名册')!.getCell('A3').value).toBe(label);
  });

  it('exposes one company field and normalizes retired organization selections without changing access', async () => {
    const viewer = { sysRole: 'hr_user', hrCapabilities: ['employee_archive_export'] };
    const fields = rosterExportFieldGroups(viewer).flatMap(group => group.fields);
    expect(fields.filter(field => field.key === 'companyText')).toHaveLength(1);
    expect(fields.map(field => field.key)).not.toContain('organization');
    expect(parseRosterExportColumns('name,organization,companyText', viewer)).toEqual(['name', 'companyText']);
    expect(parseRosterExportColumns('organization', viewer)).toEqual(['companyText']);
    expect(() => parseRosterExportColumns('organization', { sysRole: 'hr_user', hrCapabilities: ['organization_edit'] })).toThrow('权限');
    expect(() => parseRosterExportColumns('name,name', viewer)).toThrow('重复');
    const book = await buildRosterWorkbook([employee({ archiveFields: { companyText: '示例公司' } })],
      parseRosterExportColumns('organization,companyText', viewer));
    expect(book.getWorksheet('花名册')!.columnCount).toBe(1);
    expect(book.getWorksheet('花名册')!.getCell('A2').value).toBe('所属公司');
    expect(book.getWorksheet('花名册')!.getCell('A3').value).toBe('示例公司');
  });

  it('keeps company snapshots and legacy labels without guessing an employee company from the department', () => {
    const base = { id: 'legacy', effectiveFrom: day('2020-01-01'), effectiveTo: null };
    const source = { status: 'active', dept: { name: '示例部门', company: 'fuede' } };
    expect(rosterArchiveCells({ ...source, employmentHistory: [{ ...base, company: 'fansibao' }] }).companyText).toBe('凡思堡');
    expect(rosterArchiveCells(source).companyText).toBe('');
    expect(rosterArchiveCells({ ...source, employmentHistory: [{ ...base, companyText: '任职时公司名', contractSubject: { name: '目录改名后' } }] }).companyText).toBe('任职时公司名');
  });

  it('returns eight ordered groups without default-selecting additional personal fields', () => {
    const groups = rosterExportFieldGroups({ sysRole: 'hr_user', hrCapabilities: ['employee_archive_export'] });
    expect(groups.map(group => group.key)).toEqual(['employment', 'personal', 'contact', 'insurance', 'bank', 'contract', 'history', 'system']);
    const defaults = groups.flatMap(group => group.fields).filter(field => field.defaultSelected).map(field => field.key);
    expect(defaults).toEqual(['name', 'employeeNo', 'companyText', 'departmentLevel1', 'departmentLevel2', 'departmentLevel3', 'position', 'entryDate', 'status']);
    expect(defaults).not.toContain('contractHistory');
    expect(DEFAULT_ROSTER_EXPORT_COLUMNS).toHaveLength(8);
    expect(rosterExportFieldGroups({ sysRole: 'hr_user', hrCapabilities: ['organization_edit'] }).flatMap(group => group.fields)).toHaveLength(9);
    expect(() => parseRosterExportColumns('contractHistory', { sysRole: 'hr_user', hrCapabilities: ['organization_edit'] })).toThrow('权限');
    expect(() => parseRosterExportColumns('bankAccountEncrypted', { sysRole: 'hr' })).toThrow('有效');
  });

  it('defaults to nine common personnel fields without contracts, keeping organization-only access unchanged', async () => {
    const hr = { sysRole: 'hr_user', hrCapabilities: ['employee_archive_export'] };
    const organization = { sysRole: 'hr_user', hrCapabilities: ['organization_edit'] };
    const columns = parseRosterExportColumns(undefined, hr);
    expect(columns).toHaveLength(9);
    expect(columns.some(key => key.startsWith('latest'))).toBe(false);
    expect(columns).not.toContain('contractHistory');
    expect(parseRosterExportColumns(undefined, organization)).toEqual(DEFAULT_ROSTER_EXPORT_COLUMNS);
    const workbook = await buildRosterWorkbook([employee()], columns);
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['花名册']);
  });

  it('exports only the three department levels, default-selecting them within existing archive permissions', async () => {
    const hr = { sysRole: 'hr_user', hrCapabilities: ['employee_archive_export'] };
    const organization = { sysRole: 'hr_user', hrCapabilities: ['organization_edit'] };
    const levels = ['departmentLevel1', 'departmentLevel2', 'departmentLevel3'];
    const fields = rosterExportFieldGroups(hr).flatMap(group => group.fields);
    expect(fields.filter(field => levels.includes(field.key))).toEqual([
      { key: 'departmentLevel1', label: '一级部门', defaultSelected: true },
      { key: 'departmentLevel2', label: '二级部门', defaultSelected: true },
      { key: 'departmentLevel3', label: '三级部门', defaultSelected: true },
    ]);
    expect(fields.map(field => field.key)).not.toContain('deptName');
    expect(fields.map(field => field.label)).not.toContain('部门');
    expect(parseRosterExportColumns(undefined, hr)).toEqual(expect.arrayContaining(levels));
    expect(() => parseRosterExportColumns('name,deptName', hr)).toThrow('有效');
    expect(() => parseRosterExportColumns(levels.join(','), organization)).toThrow('权限');
    const cells = rosterArchiveCells({ status: 'active', dept: { name: '三级组', fullPath: '一级部 / 二级部 / 三级组' } });
    const built = await buildRosterWorkbook([employee({ archiveFields: cells })], parseRosterExportColumns(undefined, hr));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await built.xlsx.writeBuffer() as any);
    const sheet = workbook.getWorksheet('花名册')!;
    const headers = (sheet.getRow(2).values as unknown[]).slice(1);
    expect(headers).not.toContain('部门');
    expect(headers.slice(3, 6)).toEqual(['一级部门', '二级部门', '三级部门']);
    expect((sheet.getRow(3).values as unknown[]).slice(4, 7)).toEqual(['一级部', '二级部', '三级组']);
  });

  it('offers bank account numbers only within archive permissions and never selects sensitive columns by default', () => {
    const fields = rosterExportFieldGroups({ sysRole: 'hr_user', hrCapabilities: ['employee_archive_export'] }).flatMap(g => g.fields);
    expect(fields.find(field => String(field.key) === 'bankAccount')).toEqual({ key: 'bankAccount', label: '银行卡号', defaultSelected: false });
    expect(fields.find(field => field.key === 'idNumber')?.defaultSelected).toBe(false);
    expect(() => parseRosterExportColumns('bankAccount', { sysRole: 'hr_user', hrCapabilities: ['organization_edit'] })).toThrow('权限');
  });

  it('selects the later effective transfer rather than a later signature or ancillary material', () => {
    const contracts = [
      { id: 'initial', contractType: 'contract', signedAt: day('2026-11-12'), effectiveFrom: day('2026-08-01') },
      { id: 'transfer', contractType: 'transfer', signedAt: day('2026-11-01'), effectiveFrom: day('2026-11-01') },
      { id: 'removed', contractType: 'renewal', effectiveFrom: day('2028-01-01'), isActive: false },
      { id: 'material', contractType: 'attachment', effectiveFrom: day('2029-01-01') },
    ];
    expect(selectRosterContracts(contracts).latest?.id).toBe('transfer');
    expect(selectRosterContracts(contracts).history).toHaveLength(3);
    expect(selectRosterContracts([{ id: 'future', contractType: 'renewal', effectiveFrom: day('2099-01-01') }]).latest?.id).toBe('future');
  });

  it('labels the latest record separately from its Shanghai-day status', async () => {
    const contract = { id: 'pending', contractType: 'renewal', effectiveFrom: day('2026-12-01'), expiresAt: day('2029-11-30') };
    expect(rosterContractDateStatus(contract, new Date('2026-11-30T15:59:59Z'))).toBe('待生效');
    expect(rosterContractDateStatus(contract, new Date('2026-11-30T16:00:00Z'))).toBe('期限内');
    expect(rosterContractDateStatus(contract, new Date('2029-11-30T16:00:00Z'))).toBe('已到期');
    const built = await buildRosterWorkbook([employee({ contracts: [{ ...contract, effectiveFrom: day('2099-01-01'), expiresAt: day('2100-01-01') }] })],
      ['latestContractType', 'latestContractStatus']);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await built.xlsx.writeBuffer() as any);
    expect(book.getWorksheet('花名册')!.getRow(3).values).toEqual([undefined, '续签', '待生效']);
    expect(book.getWorksheet('其他合同记录')).toBeUndefined();
  });

  it('uses the same clear date states for open terms, missing dates and retained records as archive display', () => {
    const base = { id: 'fixture', contractType: 'contract', effectiveFrom: day('2026-01-01') };
    const at = new Date('2026-11-17T04:00:00Z');
    expect(rosterContractDateStatus({ ...base, termType: '无固定期限' }, at)).toBe('期限内');
    expect(rosterContractDateStatus({ ...base, termType: '无固定期限', effectiveFrom: day('2027-01-01') }, at)).toBe('待生效');
    expect(rosterContractDateStatus({ ...base, expiresAt: day('2026-01-01'), effectiveFrom: null }, at)).toBe('待核实');
    expect(rosterContractDateStatus({ ...base, termType: '无固定期限', expiresAt: day('2027-01-01') }, at)).toBe('待核实');
    expect(rosterContractDateStatus({ ...base, expiresAt: new Date('invalid') }, at)).toBe('待核实');
    expect(rosterContractDateStatus({ ...base, effectiveFrom: day('0000-01-01'), expiresAt: day('2027-01-01') }, at)).toBe('待核实');
    expect(rosterContractDateStatus({ ...base, contractType: 'unclassified', expiresAt: day('2027-01-01') }, at)).toBe('待核实');
    expect(rosterContractDateStatus({ ...base, isActive: false }, at)).toBe('历史保留记录');
  });

  it('does not let an undated legacy signature displace a dated current transfer in the workbook', async () => {
    const legacy = { id: 'legacy', contractType: 'contract', signedAt: day('2026-11-12'), effectiveFrom: null };
    const transfer = { id: 'transfer', contractType: 'transfer', effectiveFrom: day('2026-11-01') };
    expect(selectRosterContracts([legacy, transfer]).latest).toBe(transfer);
    expect(selectRosterContracts([legacy]).latest).toBe(legacy);
    const book = await buildRosterWorkbook([employee({ contracts: [legacy, transfer] })], ['latestContractType', 'latestEffectiveFrom']);
    expect(book.getWorksheet('花名册')!.getRow(3).values).toEqual([undefined, '转签', day('2026-11-01')]);
  });

  it('uses formal employment at the business date and does not select a future record', () => {
    const current = { id: 'current', effectiveFrom: day('2026-01-01'), effectiveTo: null, company: 'fuede',
      companyText: '示例合同主体', probationMonths: 0, jobGrade: 'G1', jobFamily: '示例职系',
      plannedRegularDate: day('2026-04-01'), actualRegularDate: day('2026-04-02'), leaveDate: null,
      directManager: { name: '示例主管' }, workLocation: '示例地点' };
    const cells = rosterArchiveCells({ status: 'active', employmentType: 'full_time', entryDate: day('2026-01-01'),
      plannedRegularDate: day('1999-01-01'), dept: { name: '三级组', fullPath: '一级部 / 二级部 / 三级组' },
      employeeProfile: { birthDate: day('2000-11-14'), childrenCount: 0, idNumberFingerprint: 'private-fingerprint',
        bankAccountEncrypted: 'private-cipher', bankAccountFingerprint: 'private-bank-fingerprint' },
      employmentHistory: [current, { ...current, id: 'future', effectiveFrom: day('2027-01-01'), companyText: '未来公司' }],
    }, day('2026-11-13'));
    expect(cells).toMatchObject({ companyText: '示例合同主体', departmentLevel1: '一级部',
      departmentLevel2: '二级部', departmentLevel3: '三级组', age: 25, childrenCount: 0, probationMonths: 0,
      plannedRegularDate: current.plannedRegularDate, actualRegularDate: current.actualRegularDate, leaveDate: null,
      idNumberConfigured: '已录入', bankAccountConfigured: '已录入' });
    expect(JSON.stringify(cells)).not.toMatch(/private-|Encrypted|Fingerprint/);
    expect(cells).not.toHaveProperty('organization');
  });

  it('keeps missing fields empty, rejects future birth dates, and uses latest formal former employment', () => {
    expect(rosterArchiveCells({ status: 'active' }, day('2026-11-13'))).toMatchObject({ companyText: '', birthDate: null, age: null, idNumberConfigured: '' });
    expect(rosterArchiveCells({ status: 'active', employeeProfile: { birthDate: day('2027-01-01') } }, day('2026-11-13')).age).toBeNull();
    expect(rosterArchiveCells({ status: 'resigned', employmentHistory: [{ id: 'ended', effectiveFrom: day('2020-01-01'),
      effectiveTo: day('2021-01-01'), companyText: '历史主体', leaveDate: day('2021-01-01') }] }, day('2026-11-13')))
      .toMatchObject({ companyText: '历史主体', leaveDate: day('2021-01-01') });
  });

  it('round-trips selected fields, real dates, literal strings, leading zeroes and styled two-row headers', async () => {
    const built = await buildRosterWorkbook([employee({ archiveFields: { entryDate: day('2026-10-01'), phone: '0012345', bankAccountConfigured: '已录入' } })],
      ['name', 'employeeNo', 'entryDate', 'phone']);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await built.xlsx.writeBuffer() as any);
    const sheet = workbook.getWorksheet('花名册')!;
    expect((sheet.getRow(2).values as unknown[]).slice(1)).toEqual(['姓名', '工号', '入职日期', '手机号']);
    expect((sheet.getRow(3).values as unknown[]).slice(1)).toEqual(['=SUM(1,2)', '00042', day('2026-10-01'), '0012345']);
    expect(sheet.getCell('A3').type).toBe(ExcelJS.ValueType.String);
    expect(sheet.getCell('B3').numFmt).toBe('@');
    expect(sheet.getCell('C3').numFmt).toBe('yyyy-mm-dd');
    expect(sheet.getCell('A1').fill).toMatchObject({ fgColor: { argb: 'FFC04F15' } });
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', xSplit: 2, ySplit: 2 });
    expect(sheet.autoFilter).toBe('A2:D3');
    expect(sheet.columnCount).toBe(4);
  });

  it('exports current and historical contracts separately without renumbering or repeating the latest contract', async () => {
    const contracts = [
      { id: 'old', sequence: 7, contractType: 'renewal', name: '旧合同', signedAt: day('2024-01-01'), isActive: true },
      { id: 'latest', sequence: 3, contractType: 'contract', name: '最新合同', effectiveFrom: day('2026-10-01'), isActive: true },
      { id: 'disabled', sequence: 9, contractType: 'transfer', name: '停用合同', signedAt: day('2027-01-01'), isActive: false },
    ];
    expect(selectRosterContracts(contracts).latest?.id).toBe('latest');
    const workbook = await buildRosterWorkbook([employee({ contracts })], ['name', 'latestContractName', 'latestEffectiveFrom', 'contractHistory']);
    const main = workbook.getWorksheet('花名册')!;
    expect((main.getRow(3).values as unknown[]).slice(1)).toEqual(['=SUM(1,2)', '最新合同', day('2026-10-01')]);
    const history = workbook.getWorksheet('其他合同记录')!;
    expect(history.getCell('C2').value).toBe('原记录序号');
    expect(history.getCell('C3').value).toBe(10);
    expect(history.getCell('P3').value).toBe('已停用');
    expect(history.getCell('C4').value).toBe(8);
    expect(history.getCell('E4').value).toBe('旧合同');
    expect(history.rowCount).toBe(4);
    expect(main.columnCount).toBe(3);
  });

  it('supports a history-only selection and empty results without blank data rows or an unused main sheet', async () => {
    const historyOnly = await buildRosterWorkbook([], ['contractHistory']);
    expect(historyOnly.worksheets.map(sheet => sheet.name)).toEqual(['其他合同记录']);
    expect(historyOnly.worksheets[0].rowCount).toBe(2);
    const oneColumn = await buildRosterWorkbook([], ['name']);
    expect(oneColumn.worksheets[0].rowCount).toBe(2);
    expect(oneColumn.worksheets[0].views[0]).toMatchObject({ xSplit: 0, ySplit: 2 });
    await expect(oneColumn.xlsx.writeBuffer()).resolves.toBeDefined();
  });
});
