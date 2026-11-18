import {
  Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Req, UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { IsBoolean } from 'class-validator';
import { AdminGuard, AdminRequest } from './admin.guard';
import { AdminInstitutionsService, AdminPrincipal } from './admin-institutions.service';
import { CreateInstitutionDto } from './dto/create-institution.dto';
import { ProbeDto, TestConnectionDto } from './dto/test-connection.dto';
import { UpdateInstitutionDto } from './dto/update-institution.dto';

class SetEnabledDto {
  @IsBoolean()
  enabled: boolean;
}

type AdminReq = Request & AdminRequest;

/** The principal as the service needs it: identity and client address, never the session token. */
const principal = (req: AdminReq): AdminPrincipal => ({ id: req.admin.id, email: req.admin.email, ip: req.ip });

// Probing sends a real mailbox password to a mail server; keep it off a brute-force path.
const PROBE_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

@UseGuards(AdminGuard)
@Controller('admin')
export class AdminInstitutionsController {
  constructor(private readonly service: AdminInstitutionsService) {}

  @Get('connectors')
  connectors() {
    return this.service.connectors();
  }

  @Get('institutions')
  list() {
    return this.service.list();
  }

  @Post('institutions')
  create(@Body() dto: CreateInstitutionDto, @Req() req: AdminReq) {
    return this.service.create(principal(req), dto);
  }

  // Declared before the :id routes so "test" is never read as an id.
  @Throttle(PROBE_THROTTLE)
  @Post('institutions/test')
  @HttpCode(HttpStatus.OK)
  test(@Body() dto: TestConnectionDto, @Req() req: AdminReq) {
    return this.service.test(principal(req), dto, dto.probe);
  }

  @Get('institutions/:id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Patch('institutions/:id')
  update(@Param('id') id: string, @Body() dto: UpdateInstitutionDto, @Req() req: AdminReq) {
    return this.service.update(principal(req), id, dto);
  }

  @Post('institutions/:id/enabled')
  @HttpCode(HttpStatus.OK)
  setEnabled(@Param('id') id: string, @Body() dto: SetEnabledDto, @Req() req: AdminReq) {
    return this.service.setEnabled(principal(req), id, dto.enabled);
  }

  @Throttle(PROBE_THROTTLE)
  @Post('institutions/:id/health')
  @HttpCode(HttpStatus.OK)
  checkHealth(@Param('id') id: string, @Body() dto: ProbeDto, @Req() req: AdminReq) {
    return this.service.checkHealth(principal(req), id, dto);
  }

  @Get('institutions/:id/health')
  healthHistory(@Param('id') id: string) {
    return this.service.healthHistory(id);
  }

  @Get('audit')
  audit() {
    return this.service.auditLog();
  }
}
