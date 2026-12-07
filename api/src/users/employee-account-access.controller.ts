import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../common/types/auth.types';
import { HrCapabilities } from '../common/decorators/hr-capabilities.decorator';
import { EmployeeAccountAccessService } from './employee-account-access.service';

class SetAccountStateDto {
  @IsIn(['enabled', 'paused']) state!: 'enabled' | 'paused';
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
class RequireAccountPasswordResetDto {
  @IsInt() @Min(0) version!: number;
  @IsString() @MaxLength(500) reason!: string;
}

@Controller('users/:id')
@HrCapabilities('employee_account_manage')
export class EmployeeAccountAccessController {
  constructor(private readonly accounts: EmployeeAccountAccessService) {}
  @Get('account-access') get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.accounts.get(id, user);
  }
  @Patch('account-access') setState(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetAccountStateDto, @CurrentUser() user: AuthUser) {
    return this.accounts.setState(id, dto, user);
  }
  @Post('account-password-reset') requirePasswordReset(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RequireAccountPasswordResetDto, @CurrentUser() user: AuthUser) {
    return this.accounts.requirePasswordReset(id, dto, user);
  }
}
