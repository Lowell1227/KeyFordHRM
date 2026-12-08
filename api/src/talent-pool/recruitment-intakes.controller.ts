import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { SysRole } from '@prisma/client';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { HrCapabilities } from '@/common/decorators/hr-capabilities.decorator';
import { Roles } from '@/common/decorators/roles.decorator';
import { UploadFileInterceptor } from '@/common/upload-file.interceptor';
import { TalentManagementGuard } from './talent-management.guard';
import type { AuthUser } from '@/common/types/auth.types';
import { AssociateRecruitmentIntakeDto, CloseRecruitmentIntakeDto, ConfirmRecruitmentIntakeDto, CreateRecruitmentIntakeDto, ParseRecruitmentIntakeDto, RecruitmentIntakeQueryDto, RecruitmentIntakeVersionDto, SyncRecruitmentMailboxDto, UpdateRecruitmentIntakeDto } from './recruitment-intakes.dto';
import { RecruitmentIntakesService } from './recruitment-intakes.service';
import { RecruitmentMailReviewQueryDto, ClassifyRecruitmentMailDto, StartRecruitmentBackfillDto } from './recruitment-intakes.dto';
import {ExtractRecruitmentAttachmentDto} from './recruitment-intakes.dto';
import {TALENT_FILE_BYTES} from './talent-file-limits';
import {MergeRecruitmentIntakesDto} from './recruitment-intakes.dto';
import {CheckRecruitmentIntakesMergeDto,UndoRecruitmentIntakesMergeDto} from './recruitment-intakes.dto';

@Controller('recruitment-intakes')
@Roles(SysRole.hr,SysRole.system_admin)
@HrCapabilities('recruitment_edit','employee_archive_edit')
@UseGuards(TalentManagementGuard)
export class RecruitmentIntakesController {
  constructor(private readonly intakes: RecruitmentIntakesService) {}
  @Get() @Header('Cache-Control','no-store, private') list(@Query() query:RecruitmentIntakeQueryDto,@CurrentUser() user:AuthUser){return this.intakes.list(query,user);}
  @Post() create(@Body() input:CreateRecruitmentIntakeDto,@CurrentUser() user:AuthUser){return this.intakes.create(input,user);}
  @Post('merge') merge(@Body() input:MergeRecruitmentIntakesDto,@CurrentUser() user:AuthUser){return this.intakes.merge(input,user);}
  @Post('merge-check') checkMerge(@Body() input:CheckRecruitmentIntakesMergeDto,@CurrentUser() user:AuthUser){return this.intakes.checkMerge(input,user);}
  @Post('filing-check') filingCheck(@Body() input:CheckRecruitmentIntakesMergeDto,@CurrentUser() user:AuthUser){return this.intakes.filingCheck(input,user);}
  @Get(':id/merge-undo') mergeUndo(@Param('id',new ParseUUIDPipe()) id:string,@CurrentUser() user:AuthUser){return this.intakes.mergeUndo(id,user);}
  @Post(':id/undo-merge') undoMerge(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:UndoRecruitmentIntakesMergeDto,@CurrentUser() user:AuthUser){return this.intakes.undoMerge(id,input,user);}
  @Get('mailboxes') @Header('Cache-Control','no-store, private') mailboxes(@CurrentUser() user:AuthUser){return this.intakes.mailboxes(user);}
  @Get('mailbox/status') @Header('Cache-Control','no-store, private') mailboxStatus(@CurrentUser() user:AuthUser,@Query('mailboxId') mailboxId?:string){return this.intakes.mailboxStatus(user,mailboxId);}
  @Post('mailbox/sync') sync(@Body() input:SyncRecruitmentMailboxDto,@CurrentUser() user:AuthUser){return this.intakes.syncMailbox(input,user);}
  @Post('mailbox/backfill') @Roles(SysRole.system_admin) startBackfill(@Body() input:StartRecruitmentBackfillDto,@CurrentUser() user:AuthUser){return this.intakes.startBackfill(input,user);}
  @Get('mail-reviews') @Header('Cache-Control','no-store, private') mailReviews(@Query() query:RecruitmentMailReviewQueryDto,@CurrentUser() user:AuthUser){return this.intakes.mailReviews(query,user);}
  @Post('mail-reviews/:id/classify') classifyMail(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:ClassifyRecruitmentMailDto,@CurrentUser() user:AuthUser){return this.intakes.classifyMail(id,input,user);}
  @Get(':id') @Header('Cache-Control','no-store, private') detail(@Param('id',new ParseUUIDPipe()) id:string,@CurrentUser() user:AuthUser){return this.intakes.detail(id,user);}
  @Patch(':id') update(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:UpdateRecruitmentIntakeDto,@CurrentUser() user:AuthUser){return this.intakes.update(id,input,user);}
  @Post(':id/files') @UseInterceptors(UploadFileInterceptor('file',{fileSize:TALENT_FILE_BYTES+1,files:1,fields:1,parts:3,fieldSize:128,fieldNameSize:32,headerPairs:20}))
  upload(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:RecruitmentIntakeVersionDto,@UploadedFile() file:Express.Multer.File,@CurrentUser() user:AuthUser){return this.intakes.upload(id,input.expectedRevision,file,user);}
  @Get(':id/mail-attachments') @Header('Cache-Control','no-store, private') mailAttachments(@Param('id',new ParseUUIDPipe()) id:string,@CurrentUser() user:AuthUser){return this.intakes.mailAttachments(id,user);}
  @Post(':id/extract') extract(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:ExtractRecruitmentAttachmentDto,@CurrentUser() user:AuthUser){return this.intakes.extractAttachment(id,input,user);}
  @Get(':id/files/:fileId') @Header('Cache-Control','no-store, private') @Header('X-Content-Type-Options','nosniff')
  file(@Param('id',new ParseUUIDPipe()) id:string,@Param('fileId',new ParseUUIDPipe()) fileId:string,@CurrentUser() user:AuthUser){return this.intakes.file(id,fileId,user);}
  @Post(':id/parse') parse(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:ParseRecruitmentIntakeDto,@CurrentUser() user:AuthUser){return this.intakes.parse(id,input,user);}
  @Post(':id/confirm') confirm(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:ConfirmRecruitmentIntakeDto,@CurrentUser() user:AuthUser){return this.intakes.confirm(id,input,user);}
  @Post(':id/delete') @HttpCode(200) delete(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:RecruitmentIntakeVersionDto,@CurrentUser() user:AuthUser){return this.intakes.trash(id,input.expectedRevision,false,user);}
  @Post(':id/restore') @HttpCode(200) restore(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:RecruitmentIntakeVersionDto,@CurrentUser() user:AuthUser){return this.intakes.trash(id,input.expectedRevision,true,user);}
  @Post(':id/close') close(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:CloseRecruitmentIntakeDto,@CurrentUser() user:AuthUser){return this.intakes.close(id,input,user);}
  @Post(':id/associate') associate(@Param('id',new ParseUUIDPipe()) id:string,@Body() input:AssociateRecruitmentIntakeDto,@CurrentUser() user:AuthUser){return this.intakes.associate(id,input,user);}
}
