import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';

export const ADMIN_AUDIENCE = 'admin';
export const ADMIN_SUB_PREFIX = 'admin:';

/**
 * Validates platform-administrator tokens. Same JWT_SECRET as mailbox users,
 * but the `aud: 'admin'` claim is mandatory (enforced twice: by passport-jwt
 * during verification, and again in validate()) and the token must be backed
 * by a live admin_sessions row. JwtStrategy rejects the reverse direction.
 */
@Injectable()
export class AdminJwtStrategy extends PassportStrategy(Strategy, 'admin-jwt') {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      passReqToCallback: true,
      secretOrKey: config.get<string>('JWT_SECRET') ?? '',
      audience: ADMIN_AUDIENCE,
    });
  }

  async validate(req: Request, payload: { sub?: string; email?: string; aud?: string | string[] }) {
    const aud = Array.isArray(payload?.aud) ? payload.aud : [payload?.aud];
    if (!aud.includes(ADMIN_AUDIENCE) || typeof payload.sub !== 'string' || !payload.sub.startsWith(ADMIN_SUB_PREFIX)) {
      throw new UnauthorizedException();
    }
    const adminId = payload.sub.slice(ADMIN_SUB_PREFIX.length);

    const token = ExtractJwt.fromAuthHeaderAsBearerToken()(req);
    if (!token) throw new UnauthorizedException();

    const session = await this.prisma.adminSession.findUnique({ where: { token } });
    if (!session || session.expiresAt <= new Date() || session.adminUserId !== adminId) {
      throw new UnauthorizedException('Session expired or signed out. Please log in again.');
    }

    // Deactivating an administrator must cut off sessions already issued.
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin || !admin.isActive) {
      throw new UnauthorizedException('Session expired or signed out. Please log in again.');
    }

    // Bookkeeping only; see JwtStrategy for why this is throttled, unawaited
    // and error-swallowing.
    if (Date.now() - session.lastSeenAt.getTime() > 60_000) {
      void this.prisma.adminSession
        .update({ where: { id: session.id }, data: { lastSeenAt: new Date() } })
        .catch(() => {});
    }

    return { id: admin.id, email: admin.email, sessionId: session.id, token };
  }
}
