import { ObjectivesService } from '@/objectives/objectives.service';
import { ActionItemsService } from '@/action-items/action-items.service';
import { TasksService } from './tasks.service';
import { SysRole } from '@prisma/client';

describe('explicit global performance write authorization after a lock wait', () => {
  const viewer = { id: 'operator', name: 'Operator', sysRole: SysRole.employee, isAssessorOnly: false,
    deptId: null, canViewAll: false, hrCapabilities: ['performance_global_manage'], authVersion: 2, loginMode: 'formal' as const };
  const current = () => ({ ...viewer, status: 'active', accountType: 'employee', accountAccessState: 'enabled', archivedAt: null, deletedAt: null });
  function setup(kind: 'objective' | 'action') {
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const locked = new Promise<void>(resolve => { entered = resolve; });
    const actor = current();
    const target = { id: 'target', title: 'Target', status: 'active', level: 'individual', assigneeId: 'other', ownerId: 'other', createdBy: 'other',
      objectiveId: 'objective', parentId: null, updatedAt: new Date(), createdAt: new Date() };
    const mutation = jest.fn(async ({ data }) => ({ ...target, ...data }));
    const db: any = { user: { findUnique: jest.fn(async () => actor), findMany: jest.fn(async () => []) },
      objective: { findUnique: jest.fn(async () => target), update: mutation },
      actionItem: { findUnique: jest.fn(async () => target), update: mutation, findMany: jest.fn(async () => []) },
      $queryRaw: jest.fn(async (sql: TemplateStringsArray) => {
        if (/FOR UPDATE/.test(sql.join(''))) { entered(); await waiting; }
        return [];
      }) };
    db.$transaction = jest.fn(async callback => callback(db));
    const service = kind === 'objective' ? new ObjectivesService(db, {} as any) : new ActionItemsService(db);
    return { actor, db, mutation, release, locked, operation: () => service.updateProgress('target', { progress: 50 }, viewer) };
  }
  it.each(['objective', 'action'] as const)('rejects %s after a password reset commits during the business lock wait, without writing data', async kind => {
    const test = setup(kind);
    const pending = test.operation();
    await test.locked;
    test.actor.authVersion = 3;
    test.release();
    await expect(pending).rejects.toThrow('登录状态已变化');
    expect(test.mutation).not.toHaveBeenCalled();
  });
  it.each(['objective', 'action'] as const)('permits %s for a standard employee with only the explicit global maintenance capability', async kind => {
    const test = setup(kind);
    const pending = test.operation();
    await test.locked;
    test.release();
    await expect(pending).resolves.toMatchObject({ progress: 50 });
    expect(test.mutation).toHaveBeenCalledTimes(1);
  });
  it('rechecks the original global task operator session after claiming the task version and before changing actual values', async () => {
    const actor = { ...current(), authVersion: 3 };
    const task = { id: 'task', cycleId: 'cycle', employeeId: 'other', managerId: 'another', status: 'self_eval',
      lifecycleStatus: 'active', updatedAt: new Date('2026-12-01'), goalChangeRequests: [] };
    const db: any = { assessmentTask: { findUnique: jest.fn(async () => task), updateMany: jest.fn(async () => ({ count: 1 })) },
      assessmentCycle: { findUnique: jest.fn(async () => null) },
      user: { findUnique: jest.fn(async () => actor) },
      indicatorInstance: { update: jest.fn() }, $queryRaw: jest.fn(async () => []) };
    db.$transaction = jest.fn(async callback => callback(db));
    const service = new TasksService(db, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(service.updateActualValues('task', { indicators: [{ id: 'indicator', actualValue: '2' }] }, viewer)).rejects.toThrow('登录状态已变化');
    expect(db.assessmentTask.updateMany).toHaveBeenCalled();
    expect(db.indicatorInstance.update).not.toHaveBeenCalled();
  });
});
