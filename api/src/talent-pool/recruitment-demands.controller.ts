import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthUser } from '@/common/types/auth.types';
import { CreateLocalRecruitmentDemandDto, LocalRecruitmentDemandActionDto, MapRecruitmentDemandDto, RecruitmentDemandIntentOptionsQueryDto, RecruitmentDemandOptionsQueryDto, RecruitmentDemandQueryDto, SyncRecruitmentDemandsDto, UpdateLocalRecruitmentDemandDto } from './recruitment-demands.dto';
import { RecruitmentDemandsService } from './recruitment-demands.service';
import { RecruitDemandMergeDto, RecruitDemandMergeQueryDto, RecruitDemandUnmergeDto, RenameRecruitmentDemandDto } from './recruitment-demands.dto';
import { RecruitmentDemandApplicationsQueryDto, RecruitmentDemandApplicationsService } from './recruitment-demand-applications.service';

@Controller('recruitment-demands')
export class RecruitmentDemandsController {
  constructor(private readonly demands: RecruitmentDemandsService, private readonly applications: RecruitmentDemandApplicationsService) {}

  @Get() list(@Query() query: RecruitmentDemandQueryDto, @CurrentUser() user: AuthUser) { return this.demands.list(query, user); }
  @Get('status') status(@CurrentUser() user: AuthUser) { return this.demands.status(user); }
  @Get('directories') directories(@CurrentUser() user: AuthUser, @Query('includeReviewers') includeReviewers?: string) {
    return this.demands.directories(user, includeReviewers === 'true');
  }
  @Get('options') options(@Query() query: RecruitmentDemandOptionsQueryDto, @CurrentUser() user: AuthUser) { return this.demands.options(query, user); }
  @Get('intent-options') intentOptions(@Query() query: RecruitmentDemandIntentOptionsQueryDto, @CurrentUser() user: AuthUser) { return this.demands.intentOptions(query, user); }
  @Get(':id') detail(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser) { return this.demands.detail(id, user); }
  @Get(':id/applications') listApplications(@Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: RecruitmentDemandApplicationsQueryDto, @CurrentUser() user: AuthUser) { return this.applications.list(id, query, user); }
  @Get(':id/progress') progress(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser) { return this.applications.progress(id, user); }
  @Get(':id/merge-preview') mergePreview(@Param('id', new ParseUUIDPipe()) id: string, @Query() query: RecruitDemandMergeQueryDto, @CurrentUser() user: AuthUser) { return this.demands.mergePreview(id, query.targetId, user); }
  @Post(':id/merge') merge(@Param('id', new ParseUUIDPipe()) id: string, @Body() input: RecruitDemandMergeDto, @CurrentUser() user: AuthUser) { return this.demands.merge(id, input, user); }
  @Post(':id/unmerge') unmerge(@Param('id', new ParseUUIDPipe()) id: string, @Body() input: RecruitDemandUnmergeDto, @CurrentUser() user: AuthUser) { return this.demands.unmerge(id, input, user); }
  @Post('sync') sync(@Body() input: SyncRecruitmentDemandsDto, @CurrentUser() user: AuthUser) { return this.demands.sync(input, user); }
  @Post('local') createLocal(@Body() input: CreateLocalRecruitmentDemandDto, @CurrentUser() user: AuthUser) { return this.demands.createLocal(input, user); }
  @Patch(':id/local') updateLocal(@Param('id', new ParseUUIDPipe()) id: string, @Body() input: UpdateLocalRecruitmentDemandDto, @CurrentUser() user: AuthUser) { return this.demands.updateLocal(id, input, user); }
  @Patch(':id/name') rename(@Param('id', new ParseUUIDPipe()) id: string, @Body() input: RenameRecruitmentDemandDto, @CurrentUser() user: AuthUser) { return this.demands.rename(id, input, user); }
  @Post(':id/local-actions') actLocal(@Param('id', new ParseUUIDPipe()) id: string, @Body() input: LocalRecruitmentDemandActionDto, @CurrentUser() user: AuthUser) { return this.demands.actLocal(id, input, user); }
  @Post(':id/refresh') refresh(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser) { return this.demands.refresh(id, user); }
  @Patch(':id/mapping') map(@Param('id', new ParseUUIDPipe()) id: string, @Body() input: MapRecruitmentDemandDto, @CurrentUser() user: AuthUser) { return this.demands.map(id, input, user); }
}
