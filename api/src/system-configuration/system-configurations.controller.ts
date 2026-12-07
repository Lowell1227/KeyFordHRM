import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { SysRole } from "@prisma/client";
import { Roles } from "@/common/decorators/roles.decorator";
import { Public } from "@/common/decorators/public.decorator";
import { CurrentUser } from "@/common/decorators/current-user.decorator";
import { FormalLoginRequired } from "@/common/decorators/formal-login.decorator";
import { AuthUser } from "@/common/types/auth.types";
import {
  SaveConfiguration,
  ConfigurationHistoryQuery,
  SystemConfigurationsService,
  VerifyConfiguration,
} from "./system-configurations.service";

@Controller("system/configurations")
@Roles(SysRole.system_admin)
export class SystemConfigurationsController {
  constructor(private readonly service: SystemConfigurationsService) {}
  @Get(":id/history")
  @Header("Cache-Control", "no-store, private")
  history(
    @Param("id") id: string,
    @Query() query: ConfigurationHistoryQuery,
    @CurrentUser("id") actorId: string,
  ) {
    return this.service.history(id, query, actorId);
  }
  @Get(":id")
  @Header("Cache-Control", "no-store, private")
  get(@Param("id") id: string, @CurrentUser("id") actorId: string) {
    return this.service.get(id, actorId);
  }
  @Put(":id")
  @FormalLoginRequired()
  save(
    @Param("id") id: string,
    @Body() dto: SaveConfiguration,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.service.save(id, dto, actor.id, actor);
  }
  @Post(":id/test")
  @FormalLoginRequired()
  test(
    @Param("id") id: string,
    @Body() dto: VerifyConfiguration,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.service.test(id, dto, actor.id, actor);
  }
  @Post(":id/apply")
  @FormalLoginRequired()
  apply(
    @Param("id") id: string,
    @Body() dto: VerifyConfiguration,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.service.apply(id, dto, actor.id, actor);
  }
}
@Controller("system/configuration-mailboxes")
@Roles(SysRole.system_admin)
export class ConfigurationMailboxesController {
  constructor(private readonly service: SystemConfigurationsService) {}
  @Get()
  @Header("Cache-Control", "no-store, private")
  list(@CurrentUser("id") actorId: string) {
    return this.service.mailboxes(actorId);
  }
  @Post()
  @FormalLoginRequired()
  create(@CurrentUser() actor: AuthUser) {
    return this.service.createMailbox(actor.id, actor);
  }
}
@Controller("auth/dingtalk")
export class DingtalkPublicConfigurationController {
  constructor(private readonly service: SystemConfigurationsService) {}
  @Get("config")
  @Public()
  @Header("Cache-Control", "no-store")
  get() {
    return this.service.publicLogin();
  }
}
