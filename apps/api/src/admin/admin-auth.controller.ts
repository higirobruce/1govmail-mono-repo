import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard, AdminRequest } from './admin.guard';
import { AdminLoginDto } from './dto/admin-login.dto';

@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly service: AdminAuthService) {}

  // Same brute-force gate as the mailbox login: 5 attempts per minute per IP.
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: AdminLoginDto, @Req() req: Request) {
    return this.service.login(dto, { ip: req.ip, userAgent: req.headers['user-agent'] ?? null });
  }

  @UseGuards(AdminGuard)
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() req: Request & AdminRequest) {
    await this.service.logout(req.admin.token, {
      adminUserId: req.admin.id,
      email: req.admin.email,
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }

  @UseGuards(AdminGuard)
  @Get('me')
  me(@Req() req: Request & AdminRequest) {
    return this.service.me(req.admin.id);
  }
}
