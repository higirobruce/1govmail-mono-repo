import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit/audit.service';
import { hashPassword, verifyPassword } from '../common/crypto/password';
import { AdminLoginDto } from './dto/admin-login.dto';
import { ADMIN_AUDIENCE, ADMIN_SUB_PREFIX } from './strategies/admin-jwt.strategy';

/** Shorter than user sessions: this token can reconfigure the platform. */
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const INVALID = 'Invalid email or password.';
// A real scrypt hash nobody can match. Verified against when the account is
// unknown or inactive, so every login path pays the same scrypt cost and the
// response time cannot reveal which administrators exist.
const DUMMY_HASH = hashPassword(randomUUID());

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

    // Always run one scrypt verification, against a dummy hash when there is
    // no usable account, so unknown, inactive and wrong-password are
    // indistinguishable by timing as well as by message. verifyPassword never
    // throws.
    const usable = !!admin && admin.isActive;
    const matches = verifyPassword(dto.password, usable ? admin!.passwordHash : DUMMY_HASH);
    const ok = usable && matches;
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
