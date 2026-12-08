import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { UsersModule } from '../users/users.module';
import { ReportsModule } from '../reports/reports.module';

@Module({
  imports: [UsersModule, ReportsModule],
  controllers: [AdminController],
})
export class AdminModule {}
