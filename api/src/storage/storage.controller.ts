import {
  BadRequestException,
  ForbiddenException,
  Controller,
  Get,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { UploadFileInterceptor } from '@/common/upload-file.interceptor';
import { Response } from 'express';
import { StorageService, UploadedFileMeta, UploadPurpose } from './storage.service';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthUser } from '@/common/types/auth.types';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { SysRole } from '@prisma/client';
import { LegacyTaskAttachmentsService } from './legacy-task-attachments.service';
import { PrismaService } from '@/prisma/prisma.service';
import { assertRecruitmentReader, assertRecruitmentEditor } from '@/talent-pool/talent-recruitment-policy';

@Controller('storage')
export class StorageController {
  constructor(
    private readonly storageService: StorageService,
    private readonly taskAttachments: LegacyTaskAttachmentsService,
    private readonly prisma: PrismaService,
  ) {}

  /** POST /storage/upload — 通用单文件上传，返回可持久访问的下载 URL。 */
  @Post('upload')
  @UseInterceptors(UploadFileInterceptor())
  async upload(
    @UploadedFile() file: Express.Multer.File,
    @Query('purpose') purpose: UploadPurpose = 'general',
    @CurrentUser() operator: AuthUser,
  ): Promise<UploadedFileMeta> {
    if (!['general', 'employee-contract-image', 'employee-contract-attachment', 'talent-resume'].includes(purpose)) {
      throw new BadRequestException({ code: 'PARAM_INVALID', message: '上传用途不正确' });
    }
    if (purpose.startsWith('employee-contract-') && !hasHrCapability(operator, 'employee_contract_manage')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '无权限管理合同材料' });
    }
    if (purpose === 'talent-resume') await assertRecruitmentEditor(this.prisma, operator);
    return this.storageService.uploadFile(file, purpose, operator.id);
  }

  /** GET /storage/download?key=... — 代理下载 MinIO 对象。 */
  @Get('download')
  async download(
    @Query('key') key: string,
    @Res() res: Response,
    @CurrentUser() operator: AuthUser,
  ): Promise<void> {
    if (!key) {
      res.status(400).json({ code: 'PARAM_INVALID', message: '缺少 key 参数' });
      return;
    }
    const objectName = decodeURIComponent(key);
    if (objectName.startsWith('recruitment-intake/')) {
      const published = await this.prisma.talentResumeFile.findFirst({
        where: { objectKey: objectName, candidate: { deletedAt: null } }, select: { id: true },
      });
      if (!published) throw new ForbiddenException({ code: 'FORBIDDEN', message: '请从简历收件中查看待核对附件' });
      await assertRecruitmentReader(this.prisma, operator);
      await this.storageService.pipeDownload(objectName, res);
      return;
    }
    if (objectName.startsWith('confirmation-internal/')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '请从转正申请中下载内部评议附件' });
    }
    if (objectName.startsWith('performance-evidence/')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '请从月度自评中查看附件' });
    }
    if (objectName.startsWith('employee-contracts/')) {
      if (!this.canAccessContractMaterials(operator)) {
        throw new ForbiddenException({ code: 'FORBIDDEN', message: '无权限访问合同材料' });
      }
    }
    if (objectName.startsWith('talent-resume/')) {
      await assertRecruitmentReader(this.prisma, operator);
    }
    if (!objectName.startsWith('employee-contracts/') && !objectName.startsWith('talent-resume/')) {
      await this.taskAttachments.assertDownload(objectName, operator);
    }
    await this.storageService.pipeDownload(objectName, res);
  }

  private canAccessContractMaterials(operator: AuthUser): boolean {
    return hasHrCapability(operator, 'employee_contract_manage')
      || hasHrCapability(operator, 'employee_archive_view')
      || hasHrCapability(operator, 'employee_archive_edit')
      || hasHrCapability(operator, 'employee_archive_review');
  }
}
