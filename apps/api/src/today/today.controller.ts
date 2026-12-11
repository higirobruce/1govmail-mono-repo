import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { TodayService } from './today.service';
import { UpdateTodayPrefsDto } from './dto/update-today-prefs.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../common/interfaces/authenticated-request.interface';

@UseGuards(JwtAuthGuard)
@Controller('today')
export class TodayController {
  constructor(private readonly today: TodayService) {}

  /** GET /today?tz=Africa/Kigali&date=2026-12-11 — the user always comes from the JWT. */
  @Get()
  get(@Req() req: AuthenticatedRequest, @Query('tz') tz?: string, @Query('date') date?: string) {
    return this.today.getToday(req.user.sub, { tz, date });
  }

  @Patch('prefs')
  @HttpCode(HttpStatus.OK)
  updatePrefs(@Req() req: AuthenticatedRequest, @Body() dto: UpdateTodayPrefsDto) {
    return this.today.updatePrefs(req.user.sub, dto);
  }
}
