import type { AccountAccessState } from '@/types/api.types';

export const accountAccessLabels: Record<AccountAccessState, string> = {
  pending: '未开通', enabled: '已开通', paused: '已暂停',
};
