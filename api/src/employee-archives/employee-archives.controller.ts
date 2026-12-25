import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { UploadFileInterceptor } from '@/common/upload-file.interceptor';
import { SysRole } from '@prisma/client';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Roles } from '@/common/decorators/roles.decorator';
import { AuthUser } from '@/common/types/auth.types';
import {
  BindDingtalkIdentityDto,
  ArchivePersonnelRecordsDto,
  CreateEmployeeDto,
  EmployeeApplicationQueryDto,
  CreateEmploymentRecordDto,
  ReviseEmployeeResignationDatesDto,
  EmployeeDraftQueryDto,
  PreviewEmployeeRosterDto,
  SaveEmployeeCreateDraftDto,
  SetDingtalkIdentityStateDto,
  UpdateEmployeeProfileDto,
  SubmitEmployeeArchiveDraftDto,
  SubmitDepartmentAssignmentsDto,
} from './dto/employee-archive.dto';
import { EmployeeArchivesService } from './employee-archives.service';
import { withContractRecordStates } from './employee-contract-record-state';
import { EmployeeDataReviewsService } from './employee-data-reviews.service';
import { EmployeeRosterImportService } from './employee-roster-import.service';
import { EmployeeRosterImportClosedGuard } from './employee-roster-import-closed.guard';
import {
  ApproveEmployeeDataReviewsDto,
  EmployeeDataReviewQueryDto,
  ProposePerformanceManagerDto,
  SetPendingPerformanceManagerDto,
  RejectEmployeeDataReviewsDto,
} from './dto/employee-data-review.dto';
import { HrCapabilities } from '@/common/decorators/hr-capabilities.decorator';
import { FormalLoginRequired } from '@/common/decorators/formal-login.decorator';
import { buildEmployeeRosterTemplate } from './employee-roster.excel';
import { PersonnelDiagnosticsService } from './personnel-diagnostics.service';
import { EmployeeIdentityMatchService } from './employee-identity-match.service';
import { EmployeeOnboardingService } from './employee-onboarding.service';
import {
  CancelEmployeeReentryDto,
  ConfirmEmployeeArrivalDto,
  ReviseEmployeeArrivalDateDto,
  CreateEmployeeReentryDto,
  CreateOnboardingIntakeDto,
  EmployeeIdentityLookupDto,
  ReviseEmployeeReentryDto,
} from './dto/employee-onboarding.dto';

@Controller('employee-archives')
@Roles(SysRole.hr, SysRole.system_admin)
export class EmployeeArchivesController {
  constructor(
    private readonly archives: EmployeeArchivesService,
    private readonly imports: EmployeeRosterImportService,
    private readonly reviews: EmployeeDataReviewsService,
    private readonly diagnostics: PersonnelDiagnosticsService,
    private readonly identityMatch: EmployeeIdentityMatchService,
    private readonly onboarding: EmployeeOnboardingService,
  ) {}

  @Get('diagnostics')
  @HrCapabilities('employee_archive_view')
  inspectDiagnostics() {
    return this.diagnostics.inspect();
  }

  @Post('identity-lookup')
  @HrCapabilities('employee_lifecycle_manage')
  lookupIdentity(@Body() input: EmployeeIdentityLookupDto) {
    return this.identityMatch.lookup(input);
  }

  @Post('onboarding-intakes')
  @HrCapabilities('employee_lifecycle_manage')
  createOnboardingIntake(@Body() input: CreateOnboardingIntakeDto, @CurrentUser() operator: AuthUser) {
    return this.onboarding.createOnboardingIntake(input, operator);
  }

  @Post(':userId/reentry')
  @HrCapabilities('employee_lifecycle_manage')
  async createReentry(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() input: CreateEmployeeReentryDto,
    @CurrentUser() operator: AuthUser,
  ) {
    const view = await this.onboarding.createReentry(userId, input, operator);
    return { ...view, reviewOutcome: 'pending' as const };
  }

  @Get(':userId/reentry/current')
  @HrCapabilities('employee_lifecycle_manage')
  getCurrentReentry(@Param('userId', new ParseUUIDPipe()) userId: string,
    @Query('talentApplicationId', new ParseUUIDPipe({ optional: true })) talentApplicationId?: string) {
    return this.onboarding.getCurrentReentry(userId, talentApplicationId);
  }

  @Patch('applications/:id/resignation-dates')
  @HrCapabilities('employee_lifecycle_manage')
  reviseResignationDates(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: ReviseEmployeeResignationDatesDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.reviseResignationDates(id, input, operator);
  }

  @Patch('reentry/:requestId')
  @HrCapabilities('employee_lifecycle_manage')
  async reviseReentry(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() input: ReviseEmployeeReentryDto,
    @CurrentUser() operator: AuthUser,
  ) {
    const view = await this.onboarding.reviseReentry(requestId, input, operator);
    return { ...view, reviewOutcome: 'pending' as const };
  }

  @Post('reentry/:requestId/cancel')
  @HrCapabilities('employee_lifecycle_manage')
  cancelReentry(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() input: CancelEmployeeReentryDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.onboarding.cancelReentry(requestId, input, operator);
  }

  @Get('reviews/list')
  @HrCapabilities('employee_archive_review')
  findReviews(@Query() dto: EmployeeDataReviewQueryDto) {
    return this.reviews.findAll(dto);
  }

  @Post('reviews/approve')
  @HrCapabilities('employee_archive_review')
  approveReviews(
    @Body() dto: ApproveEmployeeDataReviewsDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.reviews.approveBatch(dto, operator);
  }

  @Post('reviews/reject')
  @HrCapabilities('employee_archive_review')
  rejectReviews(
    @Body() dto: RejectEmployeeDataReviewsDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.reviews.rejectBatch(dto.requestIds, dto.reason, operator, dto.requestVersions);
  }

  @Patch('reviews/:requestId/performance-manager')
  @HrCapabilities('employee_archive_review')
  setPendingPerformanceManager(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() dto: SetPendingPerformanceManagerDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.reviews.setPendingPerformanceManager(requestId, dto.managerId, operator);
  }

  @Post(':id/performance-manager-review')
  @HrCapabilities('employee_archive_edit')
  async proposePerformanceManager(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ProposePerformanceManagerDto,
    @CurrentUser() operator: AuthUser,
  ) {
    const view = await this.reviews.proposePerformanceManager(id, dto, operator);
    return { ...view, reviewOutcome: 'not_required' as const };
  }

  @Get('imports/template')
  @HrCapabilities('employee_archive_edit')
  @UseGuards(EmployeeRosterImportClosedGuard)
  async downloadImportTemplate() {
    const buffer = await buildEmployeeRosterTemplate();
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="employee-roster-template.xlsx"',
    });
  }

  @Post()
  @HrCapabilities('employee_lifecycle_manage')
  createEmployee(
    @Body() dto: CreateEmployeeDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.createEmployee(dto, operator);
  }

  @Post('drafts')
  @HrCapabilities('employee_lifecycle_manage')
  saveEmployeeCreateDraft(
    @Body() dto: SaveEmployeeCreateDraftDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.saveEmployeeCreateDraft(dto, operator);
  }

  @Get('drafts/list')
  @HrCapabilities('employee_lifecycle_manage')
  listDrafts(@Query() dto: EmployeeDraftQueryDto, @CurrentUser() operator: AuthUser) {
    return this.archives.listDrafts(dto, operator);
  }

  @Get('applications/list')
  @HrCapabilities('employee_lifecycle_manage', 'employee_archive_view')
  listApplications(@Query() dto: EmployeeApplicationQueryDto) {
    return this.archives.listApplications(dto);
  }

  @Get('applications/:id')
  @HrCapabilities('employee_lifecycle_manage', 'employee_archive_view')
  getApplication(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() operator: AuthUser) {
    return this.archives.getApplication(id, operator);
  }

  @Post('applications/:id/cancel')
  @HrCapabilities('employee_lifecycle_manage')
  cancelApplication(@Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: CancelEmployeeReentryDto, @CurrentUser() operator: AuthUser) {
    return this.archives.cancelApplication(id, input.reason, operator);
  }

  @Post('applications/:id/confirm-arrival')
  @HrCapabilities('employee_lifecycle_manage')
  confirmArrival(@Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: ConfirmEmployeeArrivalDto, @CurrentUser() operator: AuthUser) {
    return this.onboarding.confirmArrival(id, input, operator);
  }

  @Patch('applications/:id/arrival-date')
  @HrCapabilities('employee_lifecycle_manage')
  reviseArrivalDate(@Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: ReviseEmployeeArrivalDateDto, @CurrentUser() operator: AuthUser) {
    return this.onboarding.reviseArrivalDate(id, input, operator);
  }

  @Post('drafts/archive')
  @HrCapabilities('employee_archive_edit')
  archiveDrafts(
    @Body() dto: ArchivePersonnelRecordsDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.batchArchive(dto.ids, operator, 'draft');
  }

  @Post('archive')
  @HrCapabilities('employee_archive_edit')
  archiveEmployees(
    @Body() dto: ArchivePersonnelRecordsDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.batchArchive(dto.ids, operator, 'employee');
  }

  @Post('restore')
  @HrCapabilities('employee_archive_edit')
  restoreEmployees(@Body() dto: ArchivePersonnelRecordsDto, @CurrentUser() operator: AuthUser) {
    return this.archives.restoreRecords(dto.ids, operator, 'employee');
  }

  @Post('drafts/restore')
  @HrCapabilities('employee_archive_edit')
  restoreDrafts(@Body() dto: ArchivePersonnelRecordsDto, @CurrentUser() operator: AuthUser) {
    return this.archives.restoreRecords(dto.ids, operator, 'draft');
  }

  @Get(':id/lifecycle-profile')
  @HrCapabilities('employee_lifecycle_manage')
  lifecycleProfile(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.archives.lifecycleProfile(id);
  }

  @Get(':id')
  @HrCapabilities('employee_archive_view')
  async findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    const archive = await this.archives.findOne(id);
    const history = await this.archives.history(id);
    return { ...archive, ...history,
      employeeContracts: withContractRecordStates(archive.employeeContracts, history.changeHistory),
    };
  }

  @Patch(':id/profile')
  @HrCapabilities('employee_archive_edit')
  async updateProfile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateEmployeeProfileDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.upsertProfile(id, dto, operator);
  }

  @Patch(':id/draft')
  @HrCapabilities('employee_archive_edit', 'employee_contract_manage')
  submitDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SubmitEmployeeArchiveDraftDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.submitDraft(id, dto, operator);
  }

  @Patch(':id/draft/save')
  @HrCapabilities('employee_archive_edit', 'employee_contract_manage')
  saveArchiveDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SubmitEmployeeArchiveDraftDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.saveArchiveDraft(id, dto, operator);
  }

  @Post('department-assignments')
  @HrCapabilities('employee_archive_edit')
  submitDepartmentAssignments(
    @Body() dto: SubmitDepartmentAssignmentsDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.submitDepartmentAssignments(dto.userIds, dto.departmentId, operator, dto.expectUnassigned);
  }

  @Post(':id/employments')
  @HrCapabilities('employee_lifecycle_manage')
  createEmployment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateEmploymentRecordDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.createEmploymentRecord(id, dto, operator);
  }

  @Post(':id/dingtalk-binding')
  @FormalLoginRequired()
  @HrCapabilities('employee_account_manage')
  bindDingtalk(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: BindDingtalkIdentityDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.bindDingtalkIdentity(id, dto, operator);
  }

  @Patch(':id/dingtalk-binding')
  @FormalLoginRequired()
  @HrCapabilities('employee_account_manage')
  setDingtalkState(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SetDingtalkIdentityStateDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.archives.setDingtalkIdentityEnabled(id, dto.enabled, dto.reason ?? null, operator);
  }

  @Post('imports/preview')
  @HrCapabilities('employee_archive_edit')
  @UseGuards(EmployeeRosterImportClosedGuard)
  @UseInterceptors(UploadFileInterceptor())
  previewImport(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: PreviewEmployeeRosterDto,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.imports.preview(file, dto.mode, operator);
  }

  @Post('imports/:batchId/confirm')
  @HrCapabilities('employee_archive_edit')
  @UseGuards(EmployeeRosterImportClosedGuard)
  @UseInterceptors(UploadFileInterceptor())
  confirmImport(
    @Param('batchId', new ParseUUIDPipe()) batchId: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() operator: AuthUser,
  ) {
    return this.imports.confirm(batchId, file, operator);
  }

  @Get('imports/:batchId')
  @HrCapabilities('employee_archive_edit')
  @UseGuards(EmployeeRosterImportClosedGuard)
  getImportBatch(@Param('batchId', new ParseUUIDPipe()) batchId: string) {
    return this.imports.findBatch(batchId);
  }
}
