import type { SetIndicatorBody, TaskDetail } from '@/types/api.types';
import { TASK_STATUS_META } from '@/types/enums';
import { normalizeIndicatorVisibilityScopes } from './indicator-visibility';

export function uncertainIndicatorWrite(error: unknown): boolean {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return !status || status === 408 || status >= 500;
}

export function currentIndicatorStatus(task: TaskDetail): string {
  const handler = task.workflowContext?.currentHandler?.name;
  return `${TASK_STATUS_META[task.status]?.label ?? task.status}${handler ? `，当前办理人：${handler}` : ''}`;
}

type Item = SetIndicatorBody['instances'][number];
const text = (value?: string | null) => value?.trim() || '';
const ids = (values?: string[]) => [...new Set(values ?? [])].sort();

function canonical(item: Item, index: number, count: number) {
  return {
    templateIndicatorId: text(item.templateIndicatorId), name: text(item.name),
    description: text(item.description), scoringStandard: text(item.scoringStandard),
    dataSource: text(item.dataSource), dataCaliber: text(item.dataCaliber),
    targetValue: item.targetValue ?? null, targetValueText: text(item.targetValueText), unit: text(item.unit),
    weight: item.weight ?? 1 / count, indicatorType: item.indicatorType ?? 'kpi',
    dimensionName: text(item.dimensionName) || 'KPI维度', dimensionWeight: item.dimensionWeight ?? 1,
    sortOrder: item.sortOrder ?? index,
    visibilityScopes: ids(normalizeIndicatorVisibilityScopes(item.visibilityScopes, item.visibilityScope)),
    visibleDepartmentIds: ids(item.visibleDepartmentIds), visibleUserIds: ids(item.visibleUserIds),
    alignedObjectiveIds: ids(item.alignedObjectiveIds), alignedParentIndicatorIds: ids(item.alignedParentIndicatorIds),
  };
}

function serverItems(task: TaskDetail) {
  return task.indicatorInstances.map((item, index) => ({ id: item.id, ...canonical({
    ...item, alignedObjectiveIds: item.alignedObjectives?.map(row => row.id) ?? [],
    alignedParentIndicatorIds: item.alignedParentIndicators?.map(row => row.id) ?? [],
  }, index, task.indicatorInstances.length) }));
}

export function canContinueIndicatorEditing(before: TaskDetail, body: SetIndicatorBody, actorId: string, latest: TaskDetail): boolean {
  if (!actorId || latest.id !== before.id || latest.cycleId !== before.cycleId
    || latest.employeeId !== before.employeeId || latest.managerId !== before.managerId
    || latest.goalWorkflowVersion !== before.goalWorkflowVersion || latest.status !== before.status
    || latest.isExempt || (latest.lifecycleStatus && latest.lifecycleStatus !== 'active')
    || !latest.updatedAt || !before.updatedAt || !Number.isFinite(Date.parse(latest.updatedAt))
    || Date.parse(latest.updatedAt) !== Date.parse(body.expectedUpdatedAt)
    || Date.parse(before.updatedAt) !== Date.parse(body.expectedUpdatedAt)
    || !before.flowRecords || !latest.flowRecords) return false;
  const employee = latest.employeeId === actorId;
  const manager = latest.managerId === actorId;
  const allowed = (employee && ['indicator_drafting', 'indicator_setting'].includes(latest.status))
    || (manager && ((latest.goalWorkflowVersion ?? 1) < 2 || !employee) && ['indicator_reviewing', 'indicator_setting'].includes(latest.status));
  if (!allowed) return false;
  const sorted = (task: TaskDetail) => serverItems(task).sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(sorted(before)) === JSON.stringify(sorted(latest))
    && JSON.stringify(before.flowRecords.map(row => row.id).sort()) === JSON.stringify(latest.flowRecords.map(row => row.id).sort());
}

export function matchesIndicatorWrite(before: TaskDetail, body: SetIndicatorBody, actorId: string, latest: TaskDetail): boolean {
  if (!actorId || latest.id !== before.id || latest.cycleId !== before.cycleId
    || latest.employeeId !== before.employeeId || latest.isExempt
    || (latest.lifecycleStatus && latest.lifecycleStatus !== 'active')
    || !latest.updatedAt || !(Date.parse(latest.updatedAt) > Date.parse(body.expectedUpdatedAt))
    || !before.flowRecords || !latest.flowRecords || !Array.isArray(latest.indicatorInstances)) return false;
  const previousIds = new Set(before.flowRecords.map(record => record.id));
  const events = latest.flowRecords.filter(record => !previousIds.has(record.id));
  const writes = events.filter(record => record.extraData?.type !== 'goal_node_skipped');
  const event = writes[0];
  if (writes.length !== 1 || !event || event.actorId !== actorId || event.taskId !== latest.id || event.cycleId !== latest.cycleId
    || event.nodeType !== 'indicator_setting' || event.extraData?.batchId
    || (typeof event.extraData?.count === 'number' && event.extraData.count !== body.instances.length)
    || events.some(row => row.actorId !== actorId || row.taskId !== latest.id || row.cycleId !== latest.cycleId)
    || text(event.comment) !== text(body.note)) return false;
  const type = event.extraData?.type;
  if (body.action === 'save') {
    if (latest.status !== before.status || event.action !== 'comment'
      || !['indicator_draft_saved', 'indicator_review_saved'].includes(String(type))) return false;
  } else if (latest.status === before.status || !(
    (type === 'indicator_employee_submitted' && event.action === 'submit' && (event.extraData?.targetStatus === latest.status || latest.status === 'indicator_reviewing'))
    || (type === 'indicator_review_approved' && event.action === 'submit' && latest.status === 'indicator_confirming')
    || (type === 'goal_step_approved' && event.action === 'approve' && event.extraData?.targetStatus === latest.status)
  )) return false;

  // Missing or filtered data cannot establish equivalence. Compare every writable field, not just names or weights.
  const expected = body.instances.map((item, index) => canonical(item, index, body.instances.length));
  const actual = serverItems(latest).map(({ id: _id, ...item }) => item);
  const ordered = (items: typeof expected) => items.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  return JSON.stringify(ordered(expected)) === JSON.stringify(ordered(actual));
}
