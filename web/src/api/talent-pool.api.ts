import http from './http';
import type { AxiosResponse } from 'axios';
import type { Paginated, User } from '@/types/api.types';
import type {
  BindTalentFileBody,
  CreateFollowUpBody,
  CreateShareBody,
  CreateShareResult,
  ShareView,
  TalentCandidateDetail,
  TalentCandidateInput,
  UpdateTalentInput,
  TalentCandidateListItem,
  TalentFollowUp,
  TalentPhoneCheckResult,
  TalentQuery,
  TalentDeleteImpact,
  TalentInterviewInput,
  TalentInterviewView,
  TalentInterviewQueueQuery,
} from '@/types/talent.types';

const recruitmentRead = { timeout: 60000 };

/**
 * 人才库 API（需求 v2）。候选人不是员工：独立表、独立接口。
 * 除 viewShare / downloadShareFile 外，全部要求人才库权限（后端强制）。
 */
export const talentPoolApi = {
  applicationPositions(): Promise<string[]> {
    return http.get('/talents/application-positions') as unknown as Promise<string[]>;
  },

  exportApplications(query: TalentQuery): Promise<Blob> {
    return http.get('/talents/export', { params: query, responseType: 'blob', skipErrorMessage: true, timeout: 90000 })
      .then(response => (response as { data: Blob }).data)
      .catch(async error => {
        let message = error?.response?.status === 403 ? '当前无权导出人才应聘记录。' : '导出失败，请检查网络后重试。';
        try {
          const body = error?.response?.data instanceof Blob ? JSON.parse(await error.response.data.text()) : error?.response?.data;
          if (typeof body?.message === 'string') message = body.message;
          else if (Array.isArray(body?.message)) message = body.message.join('；');
        } catch { /* Keep a readable message for non-JSON gateway errors. */ }
        throw new Error(message);
      });
  },

  /** GET /talents 列表。 */
  list(query: TalentQuery): Promise<Paginated<TalentCandidateListItem>> {
    return http.get('/talents', { params: query, ...recruitmentRead }) as unknown as Promise<Paginated<TalentCandidateListItem>>;
  },

  /** GET /talents/:id 详情（含简历、跟进、分享记录）。 */
  detail(id: string): Promise<TalentCandidateDetail> {
    return http.get(`/talents/${id}`, recruitmentRead) as unknown as Promise<TalentCandidateDetail>;
  },

  /** POST /talents 新增；手机号重复返回 409（data.reason = TALENT_PHONE_EXISTS）。 */
  create(body: TalentCandidateInput, options?: { skipErrorMessage: boolean }): Promise<TalentCandidateDetail> {
    return http.post('/talents', body, options) as unknown as Promise<TalentCandidateDetail>;
  },

  /** PATCH /talents/:id 编辑；携带读取时的基准，冲突时保留输入。 */
  update(id: string, body: UpdateTalentInput, options?: { skipErrorMessage: boolean }): Promise<TalentCandidateDetail> {
    return http.patch(`/talents/${id}`, body, options) as unknown as Promise<TalentCandidateDetail>;
  },

  /** DELETE /talents/:id 软删除。 */
  remove(id: string, body: { impactVersion: string; force: boolean }): Promise<{ id: string; deleted: boolean }> {
    return http.delete(`/talents/${id}`, { data: body }) as unknown as Promise<{ id: string; deleted: boolean }>;
  },

  deleteImpact(id: string): Promise<TalentDeleteImpact> {
    return http.get(`/talents/${id}/delete-impact`) as unknown as Promise<TalentDeleteImpact>;
  },

  /** GET /talents/check-phone 手机号查重。 */
  checkPhone(phone: string): Promise<TalentPhoneCheckResult> {
    return http.get('/talents/check-phone', { params: { phone } }) as unknown as Promise<TalentPhoneCheckResult>;
  },

  /** POST /talents/:id/files 绑定已上传文件（先走 uploadApi.upload(file, 'talent-resume')）。 */
  bindFile(id: string, body: BindTalentFileBody) {
    return http.post(`/talents/${id}/files`, body, { skipErrorMessage: true });
  },

  /** DELETE /talents/:id/files/:fileId 移除附件记录（对象存储不删）。 */
  unbindFile(id: string, fileId: string) {
    return http.delete(`/talents/${id}/files/${fileId}`);
  },

  /** POST /talents/:id/follow-ups 新增跟进。 */
  addFollowUp(id: string, body: CreateFollowUpBody): Promise<TalentFollowUp> {
    return http.post(`/talents/${id}/follow-ups`, body, { skipErrorMessage: true }) as unknown as Promise<TalentFollowUp>;
  },

  cancelFollowUpPlan(id: string, followUpId: string): Promise<TalentFollowUp> {
    return http.post(`/talents/${id}/follow-ups/${followUpId}/cancel`, undefined, { skipErrorMessage: true }) as unknown as Promise<TalentFollowUp>;
  },

  /** GET /talents/:id/follow-ups 跟进列表（倒序，附记录人姓名）。 */
  listFollowUps(id: string): Promise<TalentFollowUp[]> {
    return http.get(`/talents/${id}/follow-ups`, recruitmentRead) as unknown as Promise<TalentFollowUp[]>;
  },

  /** GET /talents/share-recipients，按当前业务资格搜索接收人。 */
  searchShareRecipients(query: { keyword?: string; page?: number; pageSize?: number }) {
    return http.get('/talents/share-recipients', { params: query }) as unknown as Promise<Paginated<{
      id: string; name: string; employeeNo: string | null; deptName: string | null;
    }>>;
  },

  /** POST /talents/:id/shares 创建单条只读分享。 */
  createShare(id: string, body: CreateShareBody): Promise<CreateShareResult> {
    return http.post(`/talents/${id}/shares`, body) as unknown as Promise<CreateShareResult>;
  },

  /** DELETE /talents/shares/:shareId 撤销分享。 */
  revokeShare(shareId: string): Promise<{ id: string; revoked: boolean }> {
    return http.delete(`/talents/shares/${shareId}`) as unknown as Promise<{ id: string; revoked: boolean }>;
  },

  /**
   * GET /talents/shares/:token 被分享人脱敏视图。
   * 新外链免登录；旧分享仍需登录、接收人及当前资格。失败统一403。
   */
  viewShare(token: string): Promise<ShareView> {
    return http.get(`/talents/shares/${token}`) as unknown as Promise<ShareView>;
  },

  /** GET /talents/shares/:token/file/:fileId 被分享人下载简历（仅 includeResume=true）。 */
  async downloadShareFile(token: string, fileId: string): Promise<Blob> {
    const response = await http.get(`/talents/shares/${token}/file/${fileId}`, {
      responseType: 'blob',
    }) as unknown as AxiosResponse<Blob>;
    return response.data;
  },
};

export type TalentInterviewParticipant = Pick<User, 'id' | 'name' | 'employeeNo' | 'status' | 'archivedAt'>;

export const talentInterviewsApi = {
  participants(query: { keyword?: string; id?: string; page?: number; pageSize?: number }): Promise<Paginated<TalentInterviewParticipant>> {
    return http.get('/talent-interviews/participants', { params: query, skipErrorMessage: true }) as unknown as Promise<Paginated<TalentInterviewParticipant>>;
  },
  list(query: TalentInterviewQueueQuery): Promise<TalentInterviewView[]> {
    return http.get('/talent-interviews', { params: query, ...recruitmentRead }) as unknown as Promise<TalentInterviewView[]>;
  },
  queue(query: TalentInterviewQueueQuery, signal?: AbortSignal): Promise<Paginated<TalentInterviewView>> {
    return http.get('/talent-interviews/queue', { params: query, skipErrorMessage: true, ...recruitmentRead, signal }) as unknown as Promise<Paginated<TalentInterviewView>>;
  },
  detail(id: string, signal?: AbortSignal): Promise<TalentInterviewView> {
    return http.get(`/talent-interviews/${id}`, { ...recruitmentRead, signal }) as unknown as Promise<TalentInterviewView>;
  },
  create(body: TalentInterviewInput): Promise<TalentInterviewView> {
    return http.post('/talent-interviews', body) as unknown as Promise<TalentInterviewView>;
  },
  update(id: string, body: Partial<Omit<TalentInterviewInput, 'candidateId' | 'applicationId' | 'requestId'>> & { version: number }): Promise<TalentInterviewView> {
    return http.patch(`/talent-interviews/${id}`, body) as unknown as Promise<TalentInterviewView>;
  },
  action(id: string, action: 'cancel' | 'complete' | 'retry-sync', version: number): Promise<TalentInterviewView> {
    return http.post(`/talent-interviews/${id}/${action}`, { version }) as unknown as Promise<TalentInterviewView>;
  },
  reconcileCalendar(id: string, version: number): Promise<{ status: 'pending' | 'unconfigured' | 'uncertain'; version: number; reason?: string }> {
    return http.post(`/talent-interviews/${id}/reconcile-calendar`, { version }) as unknown as Promise<{
      status: 'pending' | 'unconfigured' | 'uncertain'; version: number; reason?: string;
    }>;
  },
};
