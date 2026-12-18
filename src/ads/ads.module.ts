import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Ad } from './ad.entity';
import { AdsService } from './ads.service';
import { AdsController } from './ads.controller';
import { AdminGuard, AdsAdminController } from './ads-admin.controller';
import { MonitoringModule } from '../monitoring/monitoring.module';

@Module({
  imports: [TypeOrmModule.forFeature([Ad]), MonitoringModule],
  controllers: [AdsController, AdsAdminController],
  providers: [AdsService, AdminGuard],
  exports: [AdsService],
})
export class AdsModule {}
