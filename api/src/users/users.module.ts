import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { RosterSensitiveExportService } from './roster-sensitive-export.service';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { EmployeeAccountAccessService } from './employee-account-access.service';
import { EmployeeAccountAccessController } from './employee-account-access.controller';
import { EmployeeAccountSourcesController } from './employee-account-sources.controller';
import { ModulePermissionsController } from './module-permissions.controller';
import { ModulePermissionsService } from './module-permissions.service';
import { EmployeeDingtalkBindingService } from './employee-dingtalk-binding.service';
import { EmployeeDingtalkBindingController } from './employee-dingtalk-binding.controller';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [UsersController, EmployeeAccountAccessController, EmployeeAccountSourcesController, ModulePermissionsController, EmployeeDingtalkBindingController],
  providers: [UsersService, RosterSensitiveExportService, EmployeeAccountAccessService, ModulePermissionsService, EmployeeDingtalkBindingService],
  exports: [UsersService],
})
export class UsersModule {}
