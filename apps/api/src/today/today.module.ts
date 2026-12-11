import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CalendarModule } from '../calendar/calendar.module';
import { TodayService } from './today.service';
import { TodayController } from './today.controller';

@Module({
  imports: [PrismaModule, CalendarModule],
  providers: [TodayService],
  controllers: [TodayController],
})
export class TodayModule {}
