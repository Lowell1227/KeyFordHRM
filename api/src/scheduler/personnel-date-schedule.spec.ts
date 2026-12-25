import 'reflect-metadata';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { SchedulerService } from './scheduler.service';

describe('personnel effective day projection', () => {
  it('starts the effective-day refresh at Shanghai midnight instead of ten minutes later', () => {
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, SchedulerService.prototype.refreshEmployeeEffectiveDates))
      .toMatchObject({ cronTime: '0 0 * * *', timeZone: 'Asia/Shanghai' });
  });
});
