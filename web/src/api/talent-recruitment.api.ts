import http from './http';
import type { Paginated } from '@/types/api.types';
import type {
  TalentApplicationAction, TalentApplicationInput, TalentApplicationView, TalentFeedbackOutcome,
  TalentFeedbackResponse, TalentRecruitmentOwner, TalentReserveReason, RecruitmentWorkbenchGroup,
  TalentApplicationQueueItem, TalentApplicationQueueQuery,
} from '@/types/talent.types';

const base = '/talent-recruitment';
const localError = { skipErrorMessage: true };
const recruitmentRead = { timeout: 60000 };
export const talentRecruitmentApi = {
  queue(query: TalentApplicationQueueQuery, signal?: AbortSignal): Promise<Paginated<TalentApplicationQueueItem>> {
    return http.get(`${base}/applications`, { params: query, ...localError, ...recruitmentRead, signal }) as unknown as Promise<Paginated<TalentApplicationQueueItem>>;
  },
  workbench(): Promise<{ groups: RecruitmentWorkbenchGroup[] }> {
    return http.get(`${base}/workbench`, localError) as unknown as Promise<{ groups: RecruitmentWorkbenchGroup[] }>;
  },
  onboardingHandoff(query: { page?: number; pageSize?: number } = {}): Promise<RecruitmentWorkbenchGroup> {
    return http.get(`${base}/workbench/onboarding-handoff`, { params: query, ...localError }) as unknown as Promise<RecruitmentWorkbenchGroup>;
  },
  hiringReviews(): Promise<TalentApplicationView[]> {
    return http.get(`${base}/hiring-reviews`) as unknown as Promise<TalentApplicationView[]>;
  },
  owners(query: { keyword?: string; page?: number; pageSize?: number } = {}): Promise<Paginated<TalentRecruitmentOwner>> {
    return http.get(`${base}/owners`, { params: query }) as unknown as Promise<Paginated<TalentRecruitmentOwner>>;
  },
  applications(candidateId: string): Promise<TalentApplicationView[]> {
    return http.get(`${base}/candidates/${candidateId}/applications`, recruitmentRead) as unknown as Promise<TalentApplicationView[]>;
  },
  create(candidateId: string, body: TalentApplicationInput & { requestId?: string }): Promise<TalentApplicationView> {
    return http.post(`${base}/candidates/${candidateId}/applications`, body, localError) as unknown as Promise<TalentApplicationView>;
  },
  detail(id: string): Promise<TalentApplicationView> {
    return http.get(`${base}/applications/${id}`, recruitmentRead) as unknown as Promise<TalentApplicationView>;
  },
  update(id: string, body: Partial<TalentApplicationInput> & { expectedRevision: number }): Promise<TalentApplicationView> {
    return http.patch(`${base}/applications/${id}`, body, localError) as unknown as Promise<TalentApplicationView>;
  },
  action(id: string, body: { expectedRevision: number; action: TalentApplicationAction; note?: string; expectedEntryDate?: string | null; reserveReasons?: TalentReserveReason[]; recruitmentDemandId?: string; expectedDemandRevision?: number }): Promise<TalentApplicationView> {
    const config = ['submit_hiring', 'terminate_offer'].includes(body.action) ? { ...localError, timeout: 60000 } : localError;
    return http.post(`${base}/applications/${id}/actions`, body, config) as unknown as Promise<TalentApplicationView>;
  },
  feedback(interviewId: string): Promise<TalentFeedbackResponse> {
    return http.get(`${base}/interviews/${interviewId}/feedback`) as unknown as Promise<TalentFeedbackResponse>;
  },
  saveFeedback(interviewId: string, body: { interviewVersion: number; expectedRevision: number; outcome?: TalentFeedbackOutcome; summary?: string; submit: boolean }): Promise<TalentFeedbackResponse> {
    return http.put(`${base}/interviews/${interviewId}/feedback`, body, localError) as unknown as Promise<TalentFeedbackResponse>;
  },
  returnFeedback(interviewId: string, userId: string, body: { interviewVersion: number; expectedRevision: number; note: string }): Promise<TalentFeedbackResponse> {
    return http.post(`${base}/interviews/${interviewId}/feedback/${userId}/return`, body, localError) as unknown as Promise<TalentFeedbackResponse>;
  },
};

export function recruitmentError(error: unknown): string {
  const failure = error as { code?: string; response?: { status?: number; data?: { message?: string | string[] } } };
  const response = failure?.response;
  if (failure?.code === 'ECONNABORTED' || failure?.code === 'ETIMEDOUT') return '请求超时，请核对当前记录后重试。';
  if (response?.status === 409) return '记录已变化，输入已保留。请核对最新记录后重新办理。';
  if (response?.status === 403) return '当前无权执行此操作，请联系经办或管理员核对权限。';
  const message = response?.data?.message;
  return Array.isArray(message) ? message.join('；') : message || '读取或保存失败，请重试。';
}
