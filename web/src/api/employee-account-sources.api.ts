import http from './http';
import type { Paginated } from '@/types/api.types';

export type SourceLoginMode = 'test' | 'formal' | 'unknown';
export interface EmployeeAccountSource {
  id: string;
  tableName: string;
  entityId: string;
  generation: number;
  createdLoginMode: SourceLoginMode;
  createdAt: string;
  lastLoginMode: SourceLoginMode;
  lastChangedAt: string;
  createdActorUserId: string | null;
  lastActorUserId: string | null;
  hasTestMutation: boolean;
  testMutationCount: number;
  deletedAt: string | null;
}
export interface EmployeeAccountSourceEvent {
  id: string;
  operation: 'insert' | 'update' | 'delete';
  loginMode: SourceLoginMode;
  authMethod: string | null;
  actorUserId: string | null;
  actorName?: string | null;
  occurredAt: string;
  generation: number;
}
export interface EmployeeAccountSourceQuery {
  page: number;
  pageSize: number;
  createdLoginMode?: SourceLoginMode;
  hasTestMutation?: boolean;
}
export const employeeAccountSourcesApi = {
  list(query: EmployeeAccountSourceQuery): Promise<Paginated<EmployeeAccountSource>> {
    return http.get('/employee-account-sources', { params: query }) as unknown as Promise<Paginated<EmployeeAccountSource>>;
  },
  events(id: string, query: { page: number; pageSize: number }): Promise<Paginated<EmployeeAccountSourceEvent>> {
    return http.get(`/employee-account-sources/${encodeURIComponent(id)}/events`, { params: query }) as unknown as Promise<Paginated<EmployeeAccountSourceEvent>>;
  },
};
