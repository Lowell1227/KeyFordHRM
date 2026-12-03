import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { SysRole } from "@prisma/client";
import { Roles } from "@/common/decorators/roles.decorator";
import { HrCapabilities } from "@/common/decorators/hr-capabilities.decorator";
import { CurrentUser } from "@/common/decorators/current-user.decorator";
import type { AuthUser } from "@/common/types/auth.types";
import { TalentManagementGuard } from "./talent-management.guard";
import { RecruitmentMailAutomationService } from "./recruitment-mail-automation.service";
import { SaveMailboxAutomationDto } from "./recruitment-mail-automation.dto";
@Controller("recruitment-mailboxes/:mailboxId/automation")
@Roles(SysRole.hr, SysRole.system_admin)
@HrCapabilities("recruitment_edit", "employee_archive_edit")
@UseGuards(TalentManagementGuard)
export class RecruitmentMailAutomationController {
  constructor(private readonly service: RecruitmentMailAutomationService) {}
  @Get() @Header("Cache-Control", "no-store, private") status(
    @Param("mailboxId") id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.status(id, user);
  }
  @Get("runs") @Header("Cache-Control", "no-store, private") runs(
    @Param("mailboxId") id: string,
    @Query("page") page: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.runs(id, Number(page ?? 1), user);
  }
  @Post("preview") @Roles(SysRole.system_admin) preview(
    @Param("mailboxId") id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.preview(id, user);
  }
  @Put() @Roles(SysRole.system_admin) save(
    @Param("mailboxId") id: string,
    @Body() input: SaveMailboxAutomationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.savePolicy(id, input, user);
  }
}
