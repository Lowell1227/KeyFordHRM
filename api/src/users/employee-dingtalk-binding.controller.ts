import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Equals, IsBoolean, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { HrCapabilities } from '../common/decorators/hr-capabilities.decorator';
import { AuthUser } from '../common/types/auth.types';
import { EmployeeDingtalkBindingService } from './employee-dingtalk-binding.service';

export class PreviewEmployeeDingtalkBindingDto {
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsString() @MaxLength(30) mobile?: string;
}
export class ConfirmEmployeeDingtalkBindingDto {
  @IsString() @MaxLength(8192) proof!: string;
  @IsBoolean() @Equals(true) confirmed!: boolean;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
@Controller('users/:id/dingtalk-binding')
@HrCapabilities('employee_account_manage')
export class EmployeeDingtalkBindingController {
  constructor(private readonly binding: EmployeeDingtalkBindingService) {}
  @Post('preview') preview(@Param('id', ParseUUIDPipe) id: string, @Body() input: PreviewEmployeeDingtalkBindingDto, @CurrentUser() actor: AuthUser) {
    return this.binding.preview(id, input, actor);
  }
  @Post('confirm') confirm(@Param('id', ParseUUIDPipe) id: string, @Body() input: ConfirmEmployeeDingtalkBindingDto, @CurrentUser() actor: AuthUser) {
    return this.binding.confirm(id, input, actor);
  }
}
