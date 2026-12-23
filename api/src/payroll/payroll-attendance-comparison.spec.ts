import { ForbiddenException } from '@nestjs/common';
import { compareAttendance } from './payroll-attendance-comparison';
import { PayrollAttendanceComparisonService } from './payroll-attendance-comparison.service';
import { readArchivePayrollRoster } from './payroll-archive-roster';

jest.mock('./payroll-archive-roster', () => ({ readArchivePayrollRoster: jest.fn() }));

const date = '2037-01-04';
const month = '2037-01';
const employeeId = 'fixture-a';
const cell = { employeeId, workDate: date };
function fixture() {
  const item = { ...cell, type: 'outing', state: 'effective', unit: 'hour', sourceId: 'fixture-1', sourceVersion: 2, hours: '1', kind: 'regular',
    startsAt: date + 'T09:00:00+08:00', endsAt: date + 'T10:00:00+08:00', resolution: 'usable', effectiveHours: '1' };
  const day = { ...cell, required: true, records: [item, { ...item, type: 'normal', sourceId: 'normal',
    startsAt: item.endsAt, endsAt: date + 'T18:00:00+08:00', hours: '8', effectiveHours: '8' }], issues: [] as string[] };
  const payload = { month, days: [day], sync: { complete: true, coverage: [{ ...cell, complete: true }] },
    dingtalk: { jobId: 'fixture-job', complete: true, sourceCoverageComplete: true, provider: 'dingtalk', issues: [] } };
  const source = { employeeId, workDate: new Date(date), sourceId: item.sourceId, sourceVersion: 2, record: { schema: 1, record: { ...item },
    proof: { kind: 'approval', identityHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64) } } };
  const roster = [{ employeeId, name: '虚构员工', employeeNo: 'A1', workDates: [date],
    status: 'included' as const, reason: '', assignmentSource: 'company' as const }];
  const shifts = [{ employeeId, workDate: new Date(date), shift: '早班', startAt: new Date(date + 'T01:00Z'),
    endAt: new Date(date + 'T10:00Z'), isRest: false }];
  return { month, roster, shifts, snapshot: { version: 4, status: 'review', payload },
    workflowRead: true, sources: [source], job: { id: 'fixture-job', status: 'completed', snapshotVersion: 4 } };
}

describe('六类考勤核对', () => {
  it('按排班和经过核实的原单时段对照，缺少审批数据不报相符', () => {
    const result = compareAttendance(fixture());
    expect(result.entries).toHaveLength(6);
    expect(result.entries.filter(row => !row.reason).map(row => row.key)).toEqual(['outing']);
    expect(result.entries.at(-1)?.details[0].shift).toBe('早班 09:00–18:00');
    expect(JSON.stringify(result)).not.toContain('fixture-1');
    expect(JSON.stringify(result)).not.toContain('a'.repeat(64));
  });

  it.each(['unread', 'missing shift', 'later job', 'stale source', 'rest day', 'missing date', 'no snapshot'])(
    '%s 阻止误报相符', mode => {
      const data = fixture();
      if (mode === 'unread') data.workflowRead = false;
      if (mode === 'missing shift') data.shifts = [];
      if (mode === 'later job') data.job.id = 'another';
      if (mode === 'stale source') data.sources[0].sourceVersion++;
      if (mode === 'rest day') data.shifts[0].isRest = true;
      if (mode === 'missing date') data.roster[0].workDates.push('2037-01-05');
      const result = compareAttendance({ ...data, snapshot: mode === 'no snapshot' ? null : data.snapshot });
      expect(result.entries.every(entry => entry.reason)).toBe(true);
    });

  it('同一出差单分段去重，不用人日数表示审批单数', () => {
    const data = fixture();
    const [day] = data.snapshot.payload.days;
    day.records[0].type = data.sources[0].record.record.type = 'business_trip';
    const second = { ...day.records[0], sourceId: 'fixture-2', startsAt: date + 'T11:00:00+08:00', endsAt: date + 'T12:00:00+08:00' };
    day.records.push(second);
    const source = data.sources[0];
    data.sources.push({ ...source, sourceId: second.sourceId, record: { ...source.record, record: second } });
    expect(compareAttendance(data).entries.find(row => row.key === 'trip')).toMatchObject({ value: 1, people: 1 });
  });

  it('普通带薪假无法区分调休，不推算请假单数或调休使用时数', () => {
    const data = fixture();
    data.snapshot.payload.days[0].records[0].type = data.sources[0].record.record.type = 'paid_leave';
    const { entries } = compareAttendance(data);
    for (const key of ['leave', 'timeOff']) expect(entries.find(row => row.key === key)).toMatchObject({ value: null, reason: expect.any(String) });
  });

  it('未在当期档案范围内的历史考勤不返回明细', () => {
    const result = compareAttendance({ ...fixture(), roster: [] });
    expect(result.entries.every(entry => !entry.details.length && entry.reason)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('虚构员工');
  });

  it('仅有部分外出时段，班次剩余时段未核实不能相符', () => {
    const data = fixture();
    data.snapshot.payload.days[0].records.pop();
    expect(compareAttendance(data).entries.find(row => row.key === 'outing')?.reason).toContain('完整班次');
  });

  it('原单匹配仍逐段找出班中缺口，补齐乱序相邻时段后才显示相符', () => {
    const data = fixture(), day = data.snapshot.payload.days[0];
    const normal = day.records[1];
    normal.startsAt = date + 'T15:00:00+08:00';
    const outing = () => compareAttendance(data).entries.find(row => row.key === 'outing')!;
    expect(outing().details[0].result).toContain('原单匹配');
    expect(outing().reason).toContain('10:00–15:00 缺少记录');
    expect(outing()).toMatchObject({ status: 'review', differenceCount: 0 });
    expect(outing().reason).not.toMatch(/缺勤|旷工|扣薪/);
    Object.assign(normal, { hours: '3', effectiveHours: '3' });
    day.records.push({ ...normal, sourceId: 'late-morning', startsAt: day.records[0].endsAt,
      endsAt: date + 'T12:00:00+08:00', hours: '2', effectiveHours: '2' });
    expect(outing().reason).toContain('12:00–15:00 缺少记录');
    day.records.push({ ...normal, sourceId: 'afternoon', startsAt: date + 'T13:00:00+08:00',
      endsAt: normal.startsAt, hours: '2', effectiveHours: '2' });
    expect(outing().reason).toContain('12:00–13:00 缺少记录');
    day.records.push({ ...normal, sourceId: 'midday', startsAt: date + 'T12:00:00+08:00',
      endsAt: date + 'T13:00:00+08:00', hours: '1', effectiveHours: '1' });
    expect(outing()).toMatchObject({ reason: '', status: 'matched', differenceCount: 0 });
  });

  it('跨夜用实际日期合并，同一班次的次日缺口带日期标记', () => {
    const data = fixture(), day = data.snapshot.payload.days[0];
    const startsAt = date + 'T22:00:00+08:00', endsAt = '2037-01-05T06:00:00+08:00';
    Object.assign(data.shifts[0], { startAt: new Date(startsAt), endAt: new Date(endsAt) });
    Object.assign(day.records[0], { startsAt, endsAt: date + 'T23:00:00+08:00' });
    Object.assign(data.sources[0].record.record, day.records[0]);
    Object.assign(day.records[1], { startsAt: '2037-01-05T02:00:00+08:00', endsAt, hours: '4', effectiveHours: '4' });
    const outing = () => compareAttendance(data).entries.find(row => row.key === 'outing')!;
    expect(outing().reason).toContain('23:00–次日02:00 缺少记录');
    day.records.push({ ...day.records[1], sourceId: 'overnight', startsAt: day.records[0].endsAt,
      endsAt: '2037-01-05T01:00:00+08:00', hours: '2', effectiveHours: '2' });
    expect(outing().reason).toContain('次日01:00–02:00 缺少记录');
    Object.assign(day.records[2], { endsAt: day.records[1].startsAt, hours: '3', effectiveHours: '3' });
    expect(outing()).toMatchObject({ reason: '', status: 'matched' });
  });

  it('可合并同一人日已核实的出差时段，证据失效后重新显示缺口', () => {
    const data = fixture(), day = data.snapshot.payload.days[0];
    const trip = { ...day.records[0], type: 'business_trip', sourceId: 'fixture-2',
      startsAt: day.records[0].endsAt, endsAt: date + 'T15:00:00+08:00', hours: '5', effectiveHours: '5' };
    Object.assign(day.records[1], { startsAt: trip.endsAt, hours: '3', effectiveHours: '3' });
    day.records.push(trip);
    const source = data.sources[0];
    data.sources.push({ ...source, sourceId: trip.sourceId, record: { ...source.record, record: trip,
      proof: { ...source.record.proof, identityHash: 'd'.repeat(64) } } });
    expect(compareAttendance(data).entries.find(row => row.key === 'outing')).toMatchObject({ status: 'matched' });
    data.sources[1].sourceVersion++;
    expect(compareAttendance(data).entries.find(row => row.key === 'outing')?.reason).toContain('10:00–15:00 缺少记录');
  });

  it('来源覆盖明确不完整时，已完成的同步任务也不能代替来源核实', () => {
    const data = fixture();
    data.snapshot.payload.dingtalk.sourceCoverageComplete = false;
    const result = compareAttendance(data);
    expect(result.sourceReady).toBe(false);
    expect(result.entries.filter(row => row.key !== 'timeOff').every(row => row.status === 'source')).toBe(true);
  });

  it('旧版快照缺少来源覆盖标志时，不能凭已完成任务判断相符、差异或未见关联单', () => {
    const data = fixture();
    Reflect.deleteProperty(data.snapshot.payload.dingtalk, 'sourceCoverageComplete');
    const result = compareAttendance(data);
    expect(result.sourceReady).toBe(false);
    expect(result.problems).toContain('来源读取不完整，请到月度汇总核对同步记录');
    for (const row of result.entries.filter(row => row.key !== 'timeOff'))
      expect(row).toMatchObject({ status: 'source', differenceCount: 0 });
    expect(result.entries.find(row => row.key === 'outing')?.details[0].result).toContain('来源待核');
  });

  it.each([{ type: 'overtime' }, { type: 'paid_leave' }, { type: 'late' }, { state: 'pending' },
    { employeeId: 'other' }, { workDate: '2037-01-05' }, { resolution: 'duplicate' }, { effectiveHours: '0' }])(
    '不能用未核实、其他人日或非有效出勤时段填补班次 %j', change => {
      const data = fixture(), day = data.snapshot.payload.days[0];
      Object.assign(day.records[1], change);
      expect(compareAttendance(data).entries.find(row => row.key === 'outing')?.reason).toContain('10:00–18:00');
    });

  it('同一人日缺班只列一次，来源未读全和调休未接入不计入审批差异', () => {
    const data = fixture();
    data.shifts = [];
    data.roster[0].workDates.push(date);
    const result = compareAttendance({ ...data, snapshot: null, workflowRead: false });
    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0].result).toContain('缺少排班');
    expect(result.problems.join(' ')).toMatch(/尚未读取考勤.*原单读取未核实/);
    expect(result).toMatchObject({ sourceReady: false });
    for (const row of result.entries) {
      expect(row).toMatchObject({ status: row.key === 'timeOff' ? 'ledger' : 'source', differenceCount: 0, details: [], value: null });
      expect(row.reason).not.toMatch(/无单|缺少排班|相符/);
    }
  });

  it('完整日考勤只证明没有关联单，缺班和审批来源不全都不能判定整月相符或无单', () => {
    const data = fixture();
    const result = compareAttendance(data);
    expect(result).toMatchObject({ sourceReady: true });
    expect(result.entries.find(row => row.key === 'trip')).toMatchObject({ status: 'unlinked', value: null, differenceCount: 0 });
    expect(JSON.stringify(result)).not.toContain('本月无单');
    expect(compareAttendance({ ...data, shifts: [] }).entries.find(row => row.key === 'outing'))
      .toMatchObject({ status: 'blocked', differenceCount: 0 });
    data.snapshot.payload.days[0].records.pop();
    expect(compareAttendance({ ...data, workflowRead: false }).entries.find(row => row.key === 'outing'))
      .toMatchObject({ status: 'source', differenceCount: 0 });
    expect(compareAttendance({ ...data, workflowRead: false }).entries.find(row => row.key === 'outing')?.details[0].result)
      .not.toContain('原单匹配');
  });

  it('多个未覆盖时段逐个提示，仅确证的原单与排班差异才按原单去重计数', () => {
    const data = fixture(), day = data.snapshot.payload.days[0];
    const second = { ...day.records[0], sourceId: 'fixture-2', startsAt: date + 'T11:00:00+08:00', endsAt: date + 'T12:00:00+08:00' };
    day.records[1] = second;
    const source = data.sources[0];
    data.sources.push({ ...source, sourceId: second.sourceId, record: { ...source.record, record: second } });
    const result = compareAttendance(data);
    expect(result.entries.find(row => row.key === 'outing')).toMatchObject({ status: 'review', differenceCount: 0 });
    expect(result.entries.find(row => row.key === 'outing')?.reason).toContain('10:00–11:00、12:00–18:00 缺少记录');
    data.shifts[0].startAt = new Date(date + 'T12:00:00+08:00');
    expect(compareAttendance(data).entries.find(row => row.key === 'outing')).toMatchObject({
      status: 'difference', differenceCount: 1, reason: '审批时段与排班不一致',
    });
  });

  it('补卡在途时可核对缺卡点与原单索引，不能当作已补卡计数', () => {
    const data = fixture();
    Object.assign(data.snapshot.payload.dingtalk, { makeups: [{ ...cell, status: 'pending', processHash: 'c'.repeat(64),
      missingSourceIds: ['punch'], approvalReference: 'TEST-12', plannedTimes: [date + 'T09:00:00+08:00'] }] });
    const item = compareAttendance(data).entries.find(row => row.key === 'makeup')!;
    expect(item.value).toBeNull();
    expect(item.details[0].interval).toContain('原单 TEST-12 · 审批中 · 缺卡点 09:00');
    expect(item.reason).toContain('尚未匹配');
  });
});

describe('考勤核对只读权限', () => {
  function setup(capabilities: string[]) {
    const tx = { payrollAttendanceSnapshot: { findFirst: jest.fn().mockResolvedValue(null) },
      payrollAttendanceSyncJob: { findFirst: jest.fn().mockResolvedValue(null) },
      payrollScheduleDay: { findMany: jest.fn().mockResolvedValue([]) } };
    const db = { $transaction: jest.fn(fn => fn(tx)) };
    const access = { getAccess: jest.fn().mockResolvedValue({ enabled: true, subjects: [{ id: 'company', capabilities }] }),
      assert: jest.fn(), assertDomain: jest.fn().mockResolvedValue('validation'), maintenancePurpose: () => 'validation' };
    (readArchivePayrollRoster as jest.Mock).mockClear().mockResolvedValue([]);
    const settings = { get: jest.fn().mockReturnValue('false') };
    return { tx, db, access, service: new PayrollAttendanceComparisonService(db as never, access as never, settings as never, {} as never) };
  }
  it('无考勤职责或仅有其他公司权限时，在查询前拒绝访问', async () => {
    for (const [company, role] of [['company', 'payroll_edit'], ['other', 'attendance_edit']]) {
      const { service, db } = setup([role]);
      await expect(service.read(company, month, {} as never)).rejects.toThrow(ForbiddenException);
      expect(db.$transaction).not.toHaveBeenCalled();
    }
  });
  it.each(['attendance_edit', 'attendance_seal'])('正式域 %s 在读取名单前拒绝测试或缺失登录身份', async role => {
    for (const loginMode of ['test', undefined]) {
      const { service, tx, access } = setup([role]);
      access.assertDomain.mockResolvedValue('formal');
      await expect(service.read('company', month, { loginMode } as never)).rejects.toThrow(ForbiddenException);
      expect(readArchivePayrollRoster).not.toHaveBeenCalled();
      expect(tx.payrollScheduleDay.findMany).not.toHaveBeenCalled();
      expect(tx.payrollAttendanceSnapshot.findFirst).not.toHaveBeenCalled();
      expect(tx.payrollAttendanceSyncJob.findFirst).not.toHaveBeenCalled();
    }
  });
  it('正式身份有本公司考勤权限时继续读取正式名单和同步任务', async () => {
    const { service, tx, access } = setup(['attendance_edit']);
    access.assertDomain.mockResolvedValue('formal');
    await service.read('company', month, { loginMode: 'formal' } as never);
    expect(readArchivePayrollRoster).toHaveBeenCalledWith(tx, 'company', month, 'formal');
    expect(tx.payrollAttendanceSyncJob.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { month, subjectId: 'company', domain: 'formal' },
    }));
  });
  it.each(['attendance_edit', 'attendance_seal'])('按 %s 核验公司、月份和数据域，演练不读正式任务', async role => {
    const { service, tx, access } = setup([role]);
    const actor = {} as never;
    await service.read('company', month, actor);
    expect(access.assert).toHaveBeenCalledWith(tx, actor, 'company', role);
    expect(readArchivePayrollRoster).toHaveBeenCalledWith(tx, 'company', month, 'validation');
    const where = { month, subjectId: 'company', domain: 'validation' };
    expect(tx.payrollAttendanceSnapshot.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(tx.payrollScheduleDay.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(tx.payrollAttendanceSyncJob.findFirst).not.toHaveBeenCalled();
  });
});
