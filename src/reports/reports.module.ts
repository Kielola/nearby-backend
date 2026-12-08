import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { UsersModule } from '../users/users.module';

@Module({
  imports: [UsersModule],
  controllers: [ReportsController],
  providers: [ReportsService],
  // The admin queue reads and resolves the same reports, so the service is
  // exported rather than duplicated behind a second set of queries.
  exports: [ReportsService],
})
export class ReportsModule {}
