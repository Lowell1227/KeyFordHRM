import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { ArrayMaxSize, ArrayUnique, IsArray, IsInt, IsString, Min } from 'class-validator';
import { SysRole } from '@prisma/client';
import { HR_CAPABILITIES } from '../auth/hr-capabilities';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { FormalLoginRequired } from '../common/decorators/formal-login.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AuthUser } from '../common/types/auth.types';
import { ModulePermissionsService } from './module-permissions.service';

export class UpdateModulePermissionsDto {
  @IsInt() @Min(0) version!: number;
  @IsArray() @ArrayUnique() @ArrayMaxSize(HR_CAPABILITIES.length) @IsString({ each: true }) capabilities!: string[];
}

@Controller('users/:id/module-permissions')
@FormalLoginRequired()
@Roles(SysRole.system_admin)
export class ModulePermissionsController {
  constructor(private readonly permissions: ModulePermissionsService) {}
  @Get() get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() operator: AuthUser) {
    return this.permissions.get(id, operator);
  }
  @Patch(':moduleKey') update(@Param('id', ParseUUIDPipe) id: string, @Param('moduleKey') moduleKey: string,
    @Body() input: UpdateModulePermissionsDto, @CurrentUser() operator: AuthUser) {
    return this.permissions.update(id, moduleKey, input, operator);
  }
}
