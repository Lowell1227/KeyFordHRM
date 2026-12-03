import { APPLICATION_ACTION_LABELS, type TalentApplicationView, type TalentFollowUp, type TalentReserveReason } from '@/types/talent.types';

export interface TalentActivity {
  id: string;
  at: string;
  scope: string;
  title: string;
  actor: string | null;
  note: string | null;
  applicationId?: string;
  reserveReasons?: TalentReserveReason[];
}
export function talentActivities(followUps: TalentFollowUp[], applications: TalentApplicationView[]): TalentActivity[] {
  const activity: TalentActivity[] = followUps.map(row => ({
    id: 'follow-' + row.id, at: row.recordType === 'plan' ? row.createdAt : row.occurredAt,
    scope: '人才跟进', title: row.recordType === 'plan' ? '安排跟进' : '记录沟通',
    actor: row.createdByName || null, note: row.summary,
  }));
  for (const application of applications) {
    for (const event of application.events || []) {
      activity.push({ id: 'application-' + event.id, at: event.createdAt, scope: application.positionName,
        title: APPLICATION_ACTION_LABELS[event.action as keyof typeof APPLICATION_ACTION_LABELS]
          || ({ create: '建立应聘', update: '修改应聘', change_intent: '调整意向需求',
            save_feedback: '保存面试反馈', submit_feedback: '提交面试反馈', return_feedback: '退回面试反馈',
            start_onboarding: '办理入职', activate_onboarding: '入职生效', cancel_onboarding: '撤回入职' } as Record<string, string>)[event.action] || '更新应聘',
        actor: event.actorName || null, note: event.note || null, applicationId: application.id,
        ...(event.action === 'reserve' ? { reserveReasons: [...(event.reserveReasons || [])] } : {}) });
    }
  }
  return activity.sort((left, right) => (Date.parse(right.at) || 0) - (Date.parse(left.at) || 0) || left.id.localeCompare(right.id));
}
