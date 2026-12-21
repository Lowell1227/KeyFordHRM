import http from './http';
import type { Attachment } from '@/types/api.types';
import type { AxiosProgressEvent, AxiosRequestConfig, AxiosResponse } from 'axios';

// A 20 MiB recruitment file can take several minutes over the production tunnel.
export const RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS = 15 * 60 * 1000;

export const uploadApi = {
  /** POST /storage/upload — 通用单文件上传。 */
  upload(file: File, purpose: 'general' | 'employee-contract-image' | 'employee-contract-attachment' | 'talent-resume' = 'general',
    onUploadProgress?: (event: AxiosProgressEvent) => void): Promise<Attachment> {
    const formData = new FormData();
    formData.append('file', file);
    return http.post('/storage/upload', formData, {
      params: { purpose },
      headers: { 'Content-Type': 'multipart/form-data' },
      ...(purpose === 'talent-resume' ? { timeout: RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS, skipErrorMessage: true } : {}),
      onUploadProgress,
    }) as unknown as Promise<Attachment>;
  },

  async download(url: string, timeout?: number, options?: Pick<AxiosRequestConfig, 'signal' | 'onDownloadProgress'>): Promise<Blob> {
    const response = await http.get(url, { responseType: 'blob', ...(timeout ? { timeout } : {}), ...options }) as unknown as AxiosResponse<Blob>;
    return response.data;
  },
};
