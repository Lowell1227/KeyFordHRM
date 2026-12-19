import type { RecruitmentDemandEvent, RecruitmentDemandView } from '@/types/recruitment-demand.types';
import { demandEventLabel, DEMAND_TRACKING_LABELS, isLocalDemand } from './demand-presentation';

export interface DemandHistoryEntry {
  id: string;
  title: string;
  actorName: string;
  createdAt: string;
  details: string[];
}

function eventDetails(event: RecruitmentDemandEvent, previous?: RecruitmentDemandEvent): string[] {
  const current = event.details, before = previous?.details;
  const fields = [
    ['departmentName', '申请部门'], ['positionName', '申请岗位'],
    ['requestedHeadcount', '申请人数'], ['approvedHeadcount', '批准人数'], ['requestReason', '招聘原因'],
  ] as const;
  const details: string[] = [];
  if (current?.relatedDemandName) details.push('关联需求：' + current.relatedDemandName);
  if (event.action === 'rename' && current?.recruitmentName) {
    details.push('招聘名称：' + (current.previousRecruitmentName ? current.previousRecruitmentName + ' → ' : '') + current.recruitmentName);
  }
  if (current) {
    for (const [key, label] of fields) {
      const value = current[key], old = before?.[key];
      if (value == null || value === '' || value === old) continue;
      const describe = (item: string | number) => typeof item === 'number' ? item + ' 人' : item;
      details.push(label + '：' + (old != null && old !== '' ? describe(old) + ' → ' : '') + describe(value));
    }
    if (event.action === 'tracking_change' && current.trackingState) {
      const target = DEMAND_TRACKING_LABELS[current.trackingState];
      const prior = current.previousTrackingState && DEMAND_TRACKING_LABELS[current.previousTrackingState];
      if (target) details.push('招聘进度：' + (prior ? prior + ' → ' : '') + target);
    }
  }
  if (event.reason && !details.some(text => text === '招聘原因：' + event.reason)) {
    const label = ({ local_create: '招聘原因', local_update: '修改说明', local_edit: '修改说明',
      local_submit: '提交说明', local_submit_approve: '审核意见', local_approve: '审核意见',
      local_return: '退回意见', local_withdraw: '撤销原因', local_restore: '恢复原因', tracking_change: '办理说明',
      logical_delete: '删除原因', rename: '修改原因', merge_source: '归并原因', merge_target: '归并原因',
      unmerge: '取消原因' } as Record<string, string>)[event.action] || '办理说明';
    details.push(label + '：' + event.reason);
  }
  return details;
}

export function demandHistory(events: RecruitmentDemandEvent[] = []): DemandHistoryEntry[] {
  const rows = [...events].sort((left, right) => left.revision - right.revision);
  const result: DemandHistoryEntry[] = [];
  for (let index = 0; index < rows.length; index++) {
    const event = rows[index]!, next = rows[index + 1];
    const entry = { id: event.id, title: demandEventLabel(event.action), actorName: event.actorName || '系统',
      createdAt: event.createdAt, details: eventDetails(event, rows[index - 1]) };
    const gap = next ? Date.parse(next.createdAt) - Date.parse(event.createdAt) : -1;
    if (event.action === 'local_create' && next && ['local_submit', 'local_submit_approve'].includes(next.action)
      && event.actorId && next.actorId === event.actorId && next.revision === event.revision + 1 && gap >= 0 && gap <= 60000) {
      entry.title = next.action === 'local_submit' ? '新建并提交审核' : '新建并审核通过';
      entry.createdAt = next.createdAt;
      const submission = next.reason === event.reason ? { ...next, reason: null } : next;
      entry.details = [...new Set([...entry.details, ...eventDetails(submission, event)])];
      index++;
    }
    result.push(entry);
  }
  return result;
}

export interface DemandStep {
  title: string;
  state: 'done' | 'current' | 'pending' | 'stopped';
  description: string;
}
export function demandSteps(value: Pick<RecruitmentDemandView, 'sourceKind' | 'sourceState'> &
  Partial<Pick<RecruitmentDemandView, 'trackingState' | 'deletedAt' | 'approvedAt' | 'events'>>): DemandStep[] {
  const steps: DemandStep[] = ['提出需求', '审核需求', '开展招聘', '登记结果']
    .map(title => ({ title, state: 'pending', description: '未办理' }));
  const local = isLocalDemand(value);
  const approved = value.sourceState === 'approved' || (value.approvedAt && (value.sourceState === 'withdrawn' || value.deletedAt));
  steps[0] = { title: '提出需求', state: value.sourceState === 'draft' ? 'current' : 'done',
    description: value.sourceState === 'draft' ? '待提交' : '已提交' };
  if (approved) {
    steps[1] = { title: '审核需求', state: 'done', description: '已通过' };
    steps[2] = { title: '开展招聘', state: 'current',
      description: value.trackingState === 'paused' ? '已暂停' : '招聘中' };
    if (value.trackingState === 'filled' || value.trackingState === 'cancelled') {
      steps[2].state = 'done';
      steps[2].description = '已办理';
      steps[3] = { title: '登记结果', state: 'done', description: value.trackingState === 'filled' ? '已招满' : '已取消招聘' };
    }
  } else if (value.sourceState === 'rejected') {
    steps[1] = { title: '审核需求', state: local ? 'current' : 'stopped', description: local ? '已退回，待修改' : '已拒绝' };
  } else if (!local && value.sourceState === 'unknown') {
    steps[0].description = '已同步';
    steps[1] = { title: '审核需求', state: 'current', description: '待核实' };
  } else if (value.sourceState === 'unknown') {
    steps[0] = { title: '提出需求', state: 'current', description: '待核对' };
  } else if (value.sourceState === 'pending') {
    steps[1] = { title: '审核需求', state: 'current', description: local ? '待审核' : '审批中' };
  }
  if (value.sourceState === 'withdrawn' || value.deletedAt) {
    const active = steps.find(step => step.state === 'current') || steps[1]!;
    active.state = 'stopped';
    active.description = value.deletedAt ? '已删除' : '已撤销';
  }
  return steps;
}
