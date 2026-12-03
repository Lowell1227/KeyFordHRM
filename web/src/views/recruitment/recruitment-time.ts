import { formatInterviewTime } from '@/views/talent/interview-time';

export function formatRecruitmentTime(value: string): string {
  const formatted = formatInterviewTime(value);
  return formatted === '-' ? '未记录' : `${formatted.slice(0, 16)}（北京时间）`;
}
