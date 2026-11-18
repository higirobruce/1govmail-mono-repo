import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit/audit.service';
import { verifyPassword } from '../common/crypto/password';
import { AdminLoginDto } from './dto/admin-login.dto';
import { ADMIN_AUDIENCE, ADMIN_SUB_PREFIX } from './strategies/admin-jwt.strategy';

/** Shorter than user sessions: this token can reconfigure the platform. */
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const INVALID = 'Invalid email or password.';

export interface AdminRequestContext {
  ip?: string | null;
  userAgent?: string | null;
}

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async login(dto: AdminLoginDto, ctx: AdminRequestContext) {
    const email = dto.email.trim().toLowerCase();
    const admin = await this.prisma.adminUser.findUnique({ where: { email } });

    // verifyPassword never throws. Run it even when the row is missing is not
    // possible without a stored hash, so unknown/inactive/wrong all converge on
    // the same refusal below.
    const ok = !!admin && admin.isActive && verifyPassword(dto.password, admin.passwordHash);
    if (!ok || !admin) {
      // Never put dto.password anywhere in here.
      await this.audit.record('ADMIN_LOGIN_FAILURE', {
        adminUserId: null,
        email,
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        success: false,
      });
      throw new UnauthorizedException(INVALID);
    }

    const token = this.jwt.sign(
      { sub: `${ADMIN_SUB_PREFIX}${admin.id}`, email: admin.email },
      { audience: ADMIN_AUDIENCE, expiresIn: Math.floor(ADMIN_SESSION_TTL_MS / 1000), jwtid: randomUUID() },
    );
    await this.prisma.adminSession.create({
      data: {
        adminUserId: admin.id,
        token,
        expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS),
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
      },
    });
    await this.prisma.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record('ADMIN_LOGIN_SUCCESS', {
      adminUserId: admin.id,
      email: admin.email,
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      success: true,
    });

    return { token, admin: { id: admin.id, email: admin.email, displayName: admin.displayName } };
  }

  async logout(token: string, ctx: AdminRequestContext & { adminUserId: string; email?: string | null }): Promise<void> {
    await this.prisma.adminSession.deleteMany({ where: { token } });
    await this.audit.record('ADMIN_LOGOUT', {
      adminUserId: ctx.adminUserId,
      email: ctx.email ?? null,
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });
  }

  async me(adminUserId: string) {
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminUserId } });
    if (!admin || !admin.isActive) throw new UnauthorizedException();
    return { id: admin.id, email: admin.email, displayName: admin.displayName };
  }
}
