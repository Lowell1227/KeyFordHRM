import { ForbiddenException } from '@nestjs/common';
import { readArchivePayrollRosterSource } from './payroll-archive-roster';
import { PayrollSpecialPlansController } from './payroll-special-plans.controller';
import { PayrollSpecialPlansService } from './payroll-special-plans.service';

jest.mock('./payroll-archive-roster', () => ({ readArchivePayrollRosterSource: jest.fn() }));

const actor: any = { id: 'actor', loginMode: 'formal' };
const subjectId = 'company-a', month = '2026-12';
const input = { subjectId, month, id: 'plan-a', version: 0, name: '范围草稿', note: '待人事确认',
  scope: 'company' as const, targetId: subjectId, startsOn: '2026-12-01', endsOn: '2026-12-03' };

function fixture() {
  const employment = { userId: 'a', contractSubjectId: subjectId };
  (readArchivePayrollRosterSource as jest.Mock).mockResolvedValue({
    rows: [
      { employeeId: 'a', name: '甲', employeeNo: '001', status: 'included', workDates: ['2026-12-01', '2026-12-02'] },
      { employeeId: 'b', name: '乙', employeeNo: '002', status: 'conflict', workDates: ['2026-12-02'] },
    ],
    employments: [
      { ...employment, id: '1', effectiveFrom: new Date('2026-12-01'), effectiveTo: new Date('2026-12-01') },
      { ...employment, id: '2', effectiveFrom: new Date('2026-12-02'), effectiveTo: null },
    ],
  });
  const rows = [
    { id: '1', dept: { id: 'd1', name: '一部' }, positionRef: { id: 'p', name: '专员', code: '01' } },
    { id: '2', dept: { id: 'd2', name: '二部' }, positionRef: null },
  ];
  const plans = { count: jest.fn(), findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn(),
    create: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
  const tx: any = {
    $transaction: jest.fn(run => run(tx)), $queryRaw: jest.fn(), payrollSpecialPlan: plans,
    payrollEvent: { create: jest.fn() }, employmentRecord: { findMany: jest.fn().mockResolvedValue(rows) },
  };
  const access: any = { assert: jest.fn(), assertDomain: jest.fn().mockResolvedValue('formal'), maintenancePurpose: () => 'formal' };
  const service = new PayrollSpecialPlansService(tx, access);
  const controller = new PayrollSpecialPlansController(service);
  return { tx, access, controller, plans };
}

describe('特殊计薪方案草稿', () => {
  it('当日任职匹配，缺岗位提示，不推断次日岗位，冲突员工不进入选项', async () => {
    const { controller } = fixture();
    expect(await controller.targets({ subjectId, month, scope: 'employee' }, actor)).toEqual({
      total: 1, items: [{ id: 'a', label: '甲 · 001' }],
    });
    const result = await controller.preview({ ...input, scope: 'position', targetId: 'p' }, actor);
    expect(result).toMatchObject({ pending: 1, missing: 1, covered: 1, conflicts: 0 });
    expect(result.days.map(row => row.covered)).toEqual([1, 0, 0]);
    const next = await controller.preview({ ...input, scope: 'department', targetId: 'd2' }, actor);
    expect(next.days.map(row => row.covered)).toEqual([0, 1, 0]);
  });

  it('只对本公司的其他草稿查重，同日多个交集只计一人，预览无写入', async () => {
    const { controller, plans, tx } = fixture();
    plans.findFirst.mockResolvedValue({ id: input.id });
    const peer = { startsOn: new Date('2026-12-02'), endsOn: null };
    plans.findMany.mockResolvedValue([
      { ...peer, name: '人员方案', scope: 'employee', targetId: 'a' },
      { ...peer, name: '部门方案', scope: 'department', targetId: 'd2' },
    ]);
    const result = await controller.preview({ ...input, version: 1 }, actor);
    expect(result).toMatchObject({ covered: 1, conflicts: 1 });
    expect(result.days.map(row => row.conflicts)).toEqual([0, 1, 0]);
    expect(result.days[1].names).toEqual(['人员方案', '部门方案']);
    expect(plans.findMany.mock.calls[0][0].where).toMatchObject({ subjectId, domain: 'formal', status: 'draft', id: { not: input.id } });
    expect(plans.create).not.toHaveBeenCalled();
    expect(tx.payrollEvent.create).not.toHaveBeenCalled();
  });

  it('拒绝待核员工、外公司对象、月份错位、无效日期和空白名称', async () => {
    const { controller, plans } = fixture();
    for (const change of [{ scope: 'employee' as const, targetId: 'b' }, { targetId: 'other' },
      { endsOn: '2026-11-30' }, { startsOn: '2026-11-31' }, { month: '2027-01' }, { name: ' ' }]) {
      await expect(controller.save({ ...input, ...change }, actor)).rejects.toThrow();
    }
    expect(plans.create).not.toHaveBeenCalled();
  });

  it('公司经办权限逐次复核，授权撤销或测试身份不能写正式域', async () => {
    const { controller, plans, access } = fixture();
    await expect(controller.save(input, { ...actor, loginMode: 'test' })).rejects.toThrow(ForbiddenException);
    access.assert.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ForbiddenException());
    await expect(controller.save(input, actor)).rejects.toThrow(ForbiddenException);
    expect(access.assert).toHaveBeenCalledTimes(2);
    expect(access.assert).toHaveBeenLastCalledWith(expect.anything(), actor, subjectId, 'payroll_edit');
    expect(plans.create).not.toHaveBeenCalled();
  });

  it('预览域保存只写独立草稿和操作留痕，不记录草稿说明', async () => {
    const { controller, plans, tx, access } = fixture();
    access.assertDomain.mockResolvedValue('validation');
    await controller.save(input, actor);
    expect(plans.create.mock.calls[0][0].data).toMatchObject({
      subjectId, domain: 'validation', targetId: subjectId, createdById: actor.id, updatedById: actor.id,
    });
    expect(tx.payrollEvent.create.mock.calls[0][0].data).toMatchObject({ actorId: actor.id, action: 'special_plan_created',
      metadata: { planId: input.id, version: 1, domain: 'validation' } });
    expect(JSON.stringify(tx.payrollEvent.create.mock.calls)).not.toContain(input.note);
  });

  it('编辑和作废都按公司、域、版本和草稿状态条件更新，拒绝并发覆盖', async () => {
    const { controller, plans, tx } = fixture();
    const edit = { ...input, version: 3 };
    await expect(controller.voidDraft(edit, actor)).rejects.toThrow('已变更');
    plans.findFirst.mockResolvedValue(edit);
    plans.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(controller.save({ ...edit, name: '改名' }, actor)).rejects.toThrow('已更新');
    expect(tx.payrollEvent.create).not.toHaveBeenCalled();
    await controller.voidDraft(edit, actor);
    expect(plans.updateMany.mock.calls[1][0]).toMatchObject({
      where: { subjectId, domain: 'formal', id: input.id, status: 'draft', version: 3 },
      data: { status: 'void', version: { increment: 1 }, updatedById: actor.id },
    });
    expect(tx.payrollEvent.create.mock.calls[0][0].data).toMatchObject({ action: 'special_plan_voided', metadata: { version: 4 } });
  });
});
