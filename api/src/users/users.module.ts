import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { RosterSensitiveExportService } from './roster-sensitive-export.service';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { EmployeeAccountAccessService } from './employee-account-access.service';
import { EmployeeAccountAccessController } from './employee-account-access.controller';
import { EmployeeAccountSourcesController } from './employee-account-sources.controller';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [UsersController, EmployeeAccountAccessController, EmployeeAccountSourcesController],
  providers: [UsersService, RosterSensitiveExportService, EmployeeAccountAccessService],
  exports: [UsersService],
})
export class UsersModule {}
