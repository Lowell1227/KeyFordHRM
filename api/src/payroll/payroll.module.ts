import { Module } from '@nestjs/common';
import { PrismaModule } from '@/prisma/prisma.module';
import { RosterSensitiveExportService } from '@/users/roster-sensitive-export.service';
import { PayrollAccessModule } from './payroll-access.module';
import { PayrollController } from './payroll.controller';
import { PayrollDataService } from './payroll-data.service';
import { PayrollSourcesService } from './payroll-sources.service';
import { PayrollBatchesService } from './payroll-batches.service';
import { PayrollExportService } from './payroll-export.service';
import { PayrollParameterReleasesService } from './payroll-parameter-releases.service';
import { PayrollGrantsController } from './payroll-grants.controller';
import { PayrollGrantsService } from './payroll-grants.service';
import { DingtalkModule } from '@/dingtalk/dingtalk.module';
import { PayrollAttendanceSyncService } from './payroll-attendance-sync.service';
import { PayrollAttendanceSyncController } from './payroll-attendance-sync.controller';
import { PayrollReadinessController } from './payroll-readiness.controller';
import { PayrollReadinessService } from './payroll-readiness.service';
import { PayrollAbsenceController } from './payroll-absence.controller';
import { PayrollAbsenceService } from './payroll-absence.service';
import { PayrollRecoveryController } from './payroll-recovery.controller';
import { PayrollRecoveryService } from './payroll-recovery.service';
import { PayrollMonthlyController } from './payroll-monthly.controller';
import { PayrollMonthlyService } from './payroll-monthly.service';
import { MyPayslipsController, PayrollPayslipsController } from './payroll-payslips.controller';
import { PayrollPayslipsService } from './payroll-payslips.service';
import { PayrollAttendanceWindowController } from './payroll-attendance-window.controller';
import { PayrollAttendanceWindowService } from './payroll-attendance-window.service';
import { PayrollAttendanceWindowWorker } from './payroll-attendance-window.worker';

import { PayrollScheduleController } from './payroll-schedule.controller';
import { PayrollScheduleService } from './payroll-schedule.service';
import { PayrollAttendanceComparisonController } from './payroll-attendance-comparison.controller';
import { PayrollAttendanceComparisonService } from './payroll-attendance-comparison.service';

import { PayrollAttendanceReportController } from './payroll-attendance-report.controller';
import { PayrollInsightsController } from './payroll-insights.controller';
import { PayrollSpecialPlansController } from './payroll-special-plans.controller';
import { PayrollMemosController } from './payroll-memos.controller';
import { PayrollAttendanceReportService } from './payroll-attendance-report.service';
import { PayrollInsightsService } from './payroll-insights.service';
import { PayrollSpecialPlansService } from './payroll-special-plans.service';
import { PayrollMemosService } from './payroll-memos.service';

@Module({ imports: [PrismaModule, PayrollAccessModule, DingtalkModule], controllers: [
  PayrollAttendanceReportController, PayrollInsightsController, PayrollSpecialPlansController, PayrollMemosController,
  PayrollScheduleController, PayrollAttendanceComparisonController, PayrollController, PayrollGrantsController, PayrollAttendanceSyncController, PayrollAttendanceWindowController, PayrollReadinessController, PayrollAbsenceController, PayrollRecoveryController, PayrollMonthlyController, PayrollPayslipsController, MyPayslipsController], providers: [
  PayrollAttendanceReportService, PayrollInsightsService, PayrollSpecialPlansService, PayrollMemosService,
  PayrollScheduleService, PayrollAttendanceComparisonService, PayrollDataService, PayrollGrantsService, PayrollAttendanceSyncService, PayrollAttendanceWindowService, PayrollAttendanceWindowWorker, PayrollReadinessService, PayrollAbsenceService, PayrollRecoveryService, PayrollMonthlyService, PayrollPayslipsService,
  PayrollSourcesService, { provide: 'PAYROLL_SOURCE_READER', useExisting: PayrollSourcesService }, PayrollBatchesService,
  RosterSensitiveExportService, PayrollExportService, PayrollParameterReleasesService] })
export class PayrollModule {}
