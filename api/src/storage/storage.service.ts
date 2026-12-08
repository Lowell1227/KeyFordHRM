import { BadRequestException, Injectable, OnModuleInit, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as Minio from 'minio';
import { randomUUID } from 'crypto';
import type { BucketItemStat } from 'minio';
import JSZip from 'jszip';
import {PrismaService} from '@/prisma/prisma.service';
import {reserveIntakeObject} from './intake-storage-quota';

export interface UploadedFileMeta {
  name: string;
  url: string;
  size: number;
  mimeType: string;
}

export interface StoredFileMeta extends UploadedFileMeta {
  objectKey: string;
}

export type UploadPurpose =
  | 'general'
  | 'employee-contract-image'
  | 'employee-contract-attachment'
  | 'confirmation-internal'
  | 'performance-review-evidence'
  | 'talent-resume';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
]);

const ALLOWED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.txt',
]);

const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20MB

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly client: Minio.Client;
  private readonly bucket: string;

  constructor(private readonly config: ConfigService,@Optional() private readonly db?:PrismaService) {
    const endPoint = this.config.getOrThrow<string>('MINIO_ENDPOINT');
    const port = parseInt(this.config.get<string>('MINIO_PORT', '9000'), 10);
    const useSSL = this.config.get<string>('MINIO_USE_SSL', 'false') === 'true';
    this.bucket = this.config.getOrThrow<string>('MINIO_BUCKET');

    this.client = new Minio.Client({
      endPoint,
      port,
      useSSL,
      accessKey: this.config.getOrThrow<string>('MINIO_ACCESS_KEY'),
      secretKey: this.config.getOrThrow<string>('MINIO_SECRET_KEY'),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.ensureBucket();
  }

  /** 上传单个文件到 MinIO，返回可供前端下载的代理 URL。 */
  async uploadFile(file: Express.Multer.File, purpose: UploadPurpose = 'general', uploaderId?: string): Promise<UploadedFileMeta> {
    const { objectKey: _objectKey, ...uploaded } = await this.uploadStoredFile(file, purpose, uploaderId);
    return uploaded;
  }

  async uploadReviewEvidence(file: Express.Multer.File): Promise<StoredFileMeta> {
    return this.uploadStoredFile(file, 'performance-review-evidence');
  }

  /** Intake objects never use the generally readable talent-resume prefix. */
  async uploadIntakeFile(file: Express.Multer.File,scopeKey?:string|null): Promise<StoredFileMeta> {
    return this.uploadStoredFile(file, 'talent-resume', undefined, 'recruitment-intake',scopeKey);
  }

  async readIntakeFile(objectKey: string): Promise<Buffer> {
    if (!objectKey.startsWith('recruitment-intake/')) throw new BadRequestException('收件附件来源无效');
    return this.readResumeObject(objectKey);
  }

  /** Only called after the owning candidate and its stored file reference are authorized. */
  async readTalentResumeFile(objectKey:string):Promise<Buffer>{
    if(!objectKey.startsWith('talent-resume/'))throw new BadRequestException('人才简历来源无效');
    return this.readResumeObject(objectKey);
  }

  private async readResumeObject(objectKey:string):Promise<Buffer>{
    const stat = await this.client.statObject(this.bucket, objectKey);
    if (stat.size <= 0 || stat.size > 20 * 1024 * 1024) throw new BadRequestException('收件附件大小无效');
    const stream = await this.client.getObject(this.bucket, objectKey);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > 20 * 1024 * 1024) { stream.destroy(); throw new BadRequestException('收件附件过大'); }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  private async uploadStoredFile(file: Express.Multer.File, purpose: UploadPurpose, uploaderId?: string, privatePrefix?: 'recruitment-intake',scopeKey?:string|null): Promise<StoredFileMeta> {
    const safeMimeType = await this.assertFileValid(file, purpose);

    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '/');
    const prefix = purpose === 'employee-contract-image'
      ? 'employee-contracts/images'
      : purpose === 'employee-contract-attachment'
        ? 'employee-contracts/attachments'
        : purpose === 'confirmation-internal'
          ? 'confirmation-internal'
          : purpose === 'performance-review-evidence'
            ? 'performance-evidence'
            : purpose === 'talent-resume'
              ? 'talent-resume'
              : 'uploads';
    const safeOriginalName = file.originalname.replace(/[\\/]/g, '_');
    const objectName = `${privatePrefix ?? prefix}/${today}/${randomUUID()}-${safeOriginalName}`;

    if(privatePrefix==='recruitment-intake'){
      if(!this.db)throw new ServiceUnavailableException('收件容量保护暂不可用，请稍后重试');
      await reserveIntakeObject(this.db,objectName,file.size,scopeKey);
    }

    await this.client.putObject(this.bucket, objectName, file.buffer, file.size, {
      'Content-Type': safeMimeType,
      ...(purpose === 'general' && uploaderId ? { 'X-Amz-Meta-Hrm-Uploader': uploaderId } : {}),
    });

    return {
      objectKey: objectName,
      name: file.originalname,
      url: `/storage/download?key=${encodeURIComponent(objectName)}`,
      size: file.size,
      mimeType: safeMimeType,
    };
  }

  /** 获取 MinIO 对象的预签名下载 URL（供后端内部跳转或日志使用）。 */
  async getPresignedUrl(objectName: string, expirySeconds = 3600): Promise<string> {
    return this.client.presignedGetObject(this.bucket, objectName, expirySeconds);
  }

  /** 返回对象在 MinIO 中的元信息，用于验收核对。 */
  async statObject(objectName: string): Promise<BucketItemStat> {
    return this.client.statObject(this.bucket, objectName);
  }

  async removeObject(objectName: string): Promise<void> {
    await this.client.removeObject(this.bucket, objectName);
    if(objectName.startsWith('recruitment-intake/')&&this.db)await this.db.recruitmentMaterialObject.updateMany({where:{objectKey:objectName,removedAt:null},data:{removedAt:new Date()}});
  }

  /** 流式返回对象内容到响应。 */
  async pipeDownload(objectName: string, res: any): Promise<void> {
    const stat = await this.client.statObject(this.bucket, objectName);
    const stream = await this.client.getObject(this.bucket, objectName);

    const originalName = this.extractOriginalFilename(objectName);
    const contentType = stat.metaData?.['content-type'] ?? 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const disposition = objectName.startsWith('employee-contracts/')
      || objectName.startsWith('confirmation-internal/')
      || (objectName.startsWith('performance-evidence/') && !contentType.startsWith('image/'))
      || (objectName.startsWith('talent-resume/') && !contentType.startsWith('image/'))
      ? 'attachment'
      : 'inline';
    res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(originalName)}`);
    stream.pipe(res);
  }

  async ensureBucket(): Promise<void> {
    const exists = await this.client.bucketExists(this.bucket);
    if (!exists) {
      await this.client.makeBucket(this.bucket, 'us-east-1');
    }
  }

  private extractOriginalFilename(objectName: string): string {
    const basename = objectName.slice(objectName.lastIndexOf('/') + 1);
    // objectName: uploads/yyyy/mm/dd/{uuid}-{originalName}
    // uuid 长度 36，加上分隔符 '-' 共 37 位前缀
    return basename.length > 37 ? basename.slice(37) : basename;
  }

  private async assertFileValid(file: Express.Multer.File, purpose: UploadPurpose): Promise<string> {
    if (!file || !file.buffer) {
      throw new BadRequestException({ code: 'PARAM_INVALID', message: '请上传文件' });
    }
    if (purpose === 'employee-contract-image') {
      if (file.size > 2 * 1024 * 1024) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '合同图片单张不能超过 2MB' });
      }
      const ext = file.originalname.toLowerCase().slice(file.originalname.lastIndexOf('.'));
      if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '合同图片仅支持 JPG、PNG、WEBP' });
      }
      const safeMimeType = this.contractImageMime(file.buffer, ext);
      if (!safeMimeType) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '合同图片文件内容与格式不符' });
      }
      return safeMimeType;
    }
    if (purpose === 'employee-contract-attachment') {
      if (file.size > 10 * 1024 * 1024) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '合同附件单个不能超过 10MB' });
      }
      const allowed = [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ];
      const ext = file.originalname.toLowerCase().slice(file.originalname.lastIndexOf('.'));
      if (!allowed.includes(file.mimetype) && !['.pdf', '.doc', '.docx', '.xls', '.xlsx'].includes(ext)) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '合同附件仅支持 PDF、DOC、DOCX、XLS、XLSX' });
      }
      const safeMimeType = await this.contractAttachmentMime(file.buffer, ext);
      if (!safeMimeType) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '合同附件文件内容与格式不符' });
      }
      return safeMimeType;
    }
    if (purpose === 'performance-review-evidence') {
      if (file.size > MAX_FILE_SIZE) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '自评附件单个不能超过 20MB' });
      }
      const ext = file.originalname.toLowerCase().slice(file.originalname.lastIndexOf('.'));
      const imageMimeType = ['.jpg', '.jpeg', '.png'].includes(ext)
        ? this.contractImageMime(file.buffer, ext)
        : null;
      const documentMimeType = ['.pdf', '.doc', '.docx', '.xls', '.xlsx'].includes(ext)
        ? await this.contractAttachmentMime(file.buffer, ext)
        : null;
      const safeMimeType = imageMimeType ?? documentMimeType;
      if (!safeMimeType) {
        throw new BadRequestException({
          code: 'PARAM_INVALID',
          message: ['.jpg', '.jpeg', '.png', '.pdf', '.doc', '.docx', '.xls', '.xlsx'].includes(ext)
            ? '自评附件文件内容与格式不符'
            : '自评附件仅支持 JPG、PNG、PDF、Word、Excel',
        });
      }
      return safeMimeType;
    }
    if (purpose === 'talent-resume') {
      if (file.size > 20 * 1024 * 1024) {
        throw new BadRequestException({ code: 'PARAM_INVALID', message: '简历文件单个不能超过 20MB' });
      }
      const ext = file.originalname.toLowerCase().slice(file.originalname.lastIndexOf('.'));
      const imageMimeType = ['.jpg', '.jpeg', '.png'].includes(ext)
        ? this.contractImageMime(file.buffer, ext)
        : null;
      const documentMimeType = ['.pdf', '.doc', '.docx'].includes(ext)
        ? await this.contractAttachmentMime(file.buffer, ext)
        : null;
      const safeMimeType = imageMimeType ?? documentMimeType;
      if (!safeMimeType) {
        throw new BadRequestException({
          code: 'PARAM_INVALID',
          message: ['.jpg', '.jpeg', '.png', '.pdf', '.doc', '.docx'].includes(ext)
            ? '简历文件内容与格式不符'
            : '简历仅支持 PDF、DOC、DOCX、JPG、PNG',
        });
      }
      return safeMimeType;
    }
    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException({ code: 'PARAM_INVALID', message: '文件大小不能超过 20MB' });
    }

    const ext = file.originalname?.toLowerCase().slice(file.originalname.lastIndexOf('.')) ?? '';
    const mimeOk = file.mimetype && ALLOWED_MIME_TYPES.has(file.mimetype);
    const extOk = ALLOWED_EXTENSIONS.has(ext);
    if (!mimeOk && !extOk) {
      throw new BadRequestException({
        code: 'PARAM_INVALID',
        message: `不支持的文件类型：${ext || file.mimetype}`,
      });
    }
    return this.safeMimeForExtension(ext) ?? (mimeOk ? file.mimetype : 'application/octet-stream');
  }

  private contractImageMime(buffer: Buffer, ext: string): string | null {
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isPng = buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isWebp = buffer.length >= 12
      && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
      && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    if ((ext === '.jpg' || ext === '.jpeg') && isJpeg) return 'image/jpeg';
    if (ext === '.png' && isPng) return 'image/png';
    if (ext === '.webp' && isWebp) return 'image/webp';
    return null;
  }

  private async contractAttachmentMime(buffer: Buffer, ext: string): Promise<string | null> {
    const isPdf = buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    const isOle = buffer.length >= 8
      && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    const isZip = buffer.length >= 4
      && buffer[0] === 0x50 && buffer[1] === 0x4b
      && ((buffer[2] === 0x03 && buffer[3] === 0x04)
        || (buffer[2] === 0x05 && buffer[3] === 0x06)
        || (buffer[2] === 0x07 && buffer[3] === 0x08));
    if (ext === '.pdf' && isPdf) return 'application/pdf';
    if (ext === '.doc' && isOle) return 'application/msword';
    if (ext === '.xls' && isOle) return 'application/vnd.ms-excel';
    if ((ext === '.docx' || ext === '.xlsx') && isZip) {
      try {
        const zip = await JSZip.loadAsync(buffer);
        const entries = Object.keys(zip.files);
        const hasContentTypes = entries.includes('[Content_Types].xml');
        if (ext === '.docx' && hasContentTypes && entries.some((name) => name.startsWith('word/'))) {
          return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        }
        if (ext === '.xlsx' && hasContentTypes && entries.some((name) => name.startsWith('xl/'))) {
          return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  private safeMimeForExtension(ext: string): string | null {
    const mimeTypes: Record<string, string> = {
      '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
      '.pdf': 'application/pdf', '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xls': 'application/vnd.ms-excel',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.txt': 'text/plain; charset=utf-8',
    };
    return mimeTypes[ext] ?? null;
  }
}
