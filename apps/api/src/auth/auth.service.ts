import { connectorCache } from '../provider/connector/connector.cache';
import { Injectable, UnauthorizedException, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailProviderResolver } from '../provider/mail-provider.resolver';
import { ProviderAuthResult } from '../provider/provider-types';
import { MailProvider } from '../provider/mail-provider.interface';
import { AuditService } from '../common/audit/audit.service';
import { emailDomainOf, InstitutionRegistry } from './institution.registry';
import { LoginDto } from './dto/login.dto';

export interface AuthContext {
  ip?: string | null;
  userAgent?: string | null;
}

interface ResolvedInstitution {
  provider: string;
  institutionId: string;
}

/**
 * The institution dropdown is gone, so the only unresolved-institution failure
 * a real user can reach is "my address domain is not registered" — say exactly
 * that, and name the domain they typed (which tells them nothing they did not
 * just type). An explicit institution/zimbraHost only arrives from an older
 * client, where naming a domain would be misleading.
 */
function unresolvedInstitutionMessage(dto: LoginDto): string {
  if (dto.institution || dto.zimbraHost) return 'Unknown institution.';
  const domain = emailDomainOf(dto.email);
  return domain
    ? `${domain} isn't set up on 1Gov Mail yet — contact your IT administrator.`
    : 'Enter your full work email address.';
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: MailProviderResolver,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly institutionRegistry: InstitutionRegistry,
  ) {}

  async login(dto: LoginDto, ctx: AuthContext = {}) {
    const { email, password } = dto;

    // No institution and no legacy host means the current web client, which
    // sends email + password only — the institution comes from the address
    // domain. Explicit values still win so older clients are unaffected.
    const inst = dto.institution
      ? await this.institutionRegistry.resolve(dto.institution)
      : dto.zimbraHost
        ? await this.institutionRegistry.resolveByHost(dto.zimbraHost)
        : await this.institutionRegistry.resolveByEmail(email);
    if (!inst) {
      throw new BadRequestException(unresolvedInstitutionMessage(dto));
    }
    if (dto.zimbraHost && !dto.institution) {
      this.logger.warn(`Legacy zimbraHost login for ${inst.id} — client should send institution`);
    }
    // The resolver IS the gate: Task 3's temporary `inst.provider !== 'zimbra'
    // throw is gone, so an institution on a backend this build does not speak
    // yet fails here with the resolver's BadRequestException — and the moment
    // Phase 2/3 registers that provider, login starts working with no change
    // to this method. The resolver's message names the internal provider key
    // (fine for its other call sites); re-wrap it here so a user-facing login
    // error never leaks that key — only the institution's own label.
    let provider: MailProvider;
    try {
      provider = this.resolver.forUser({ provider: inst.provider });
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw new BadRequestException(`${inst.label} sign-in is not supported on this server yet.`);
      }
      throw err;
    }
    const zimbraHost = inst.host;
    const resolvedInstitution: ResolvedInstitution = { provider: inst.provider, institutionId: inst.id };

    // Resolved once so the first leg and any 2FA challenge see the same policy.
    const connector = connectorCache.get(inst.id);
    let zimbraResult: ProviderAuthResult;
    try {
      // EWS needs the institution's NTLM domain (Institution.ewsDomain →
      // `DOMAIN\localpart`); zimbra/memory accept-and-ignore the 4th arg
      // (Task 1 widened their signatures). No plaintext is persisted: for EWS
      // the returned `authToken` is already the AES-256-GCM-encrypted
      // credential blob, and createSession stores it unchanged.
      zimbraResult = await provider.authenticate(zimbraHost, email, password, {
        ntlmDomain: inst.ewsDomain ?? undefined,
        // Same timeout/TLS the connection test used. Absent until the cache
        // has the institution; the transport then keeps its own defaults.
        connector,
      });
    } catch (err) {
      await this.audit.record('LOGIN_FAILURE', {
        email,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        success: false,
        metadata: { zimbraHost, reason: 'zimbra_auth_failed' },
      });
      throw err;
    }

    // ── Two-Factor Authentication required ────────────────────────────────────
    // The token Zimbra returned is only a pre-auth token — not usable for
    // mailbox SOAP calls.  Issue a short-lived (5 min) JWT encoding the
    // pre-auth state so the frontend can complete the TOTP challenge.
    if (zimbraResult.twoFactorRequired) {
      this.logger.log(`login(${email}): 2FA required — issuing two-factor challenge token`);
      const twoFactorToken = this.jwt.sign(
        {
          sub: 'zimbra:two-factor',
          email,
          zimbraHost,
          preAuthToken: zimbraResult.authToken,
          provider: resolvedInstitution.provider,
          institutionId: resolvedInstitution.institutionId,
          // The connection policy the first leg used (timeout / TLS only, no
          // secrets), so the second leg has no session to resolve it from yet
          // must still talk to the server the same way.
          connectorPolicy: connector?.explicit,
        },
        { expiresIn: '5m' },
      );
      await this.audit.record('LOGIN_2FA_REQUIRED', {
        email,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        metadata: { zimbraHost },
      });
      return { requiresTwoFactor: true as const, twoFactorToken };
    }

    return this.createSession(email, zimbraHost, zimbraResult, ctx, resolvedInstitution);
  }

  async loginTwoFactor(twoFactorToken: string, code: string, ctx: AuthContext = {}) {
    let payload: {
      sub: string;
      email: string;
      zimbraHost: string;
      preAuthToken: string;
      provider?: string;
      institutionId?: string;
      connectorPolicy?: { timeoutMs?: number; tlsRejectUnauthorized?: boolean };
    };
    try {
      payload = this.jwt.verify(twoFactorToken) as typeof payload;
    } catch {
      throw new UnauthorizedException('Two-factor session expired. Please sign in again.');
    }
    if (payload.sub !== 'zimbra:two-factor') {
      throw new UnauthorizedException('Invalid two-factor session token.');
    }

    const { email, zimbraHost, preAuthToken, provider, institutionId } = payload;

    // Challenge tokens minted before the provider column existed carry no
    // `provider`; they can only have come from the Zimbra login leg, so
    // default to it rather than 400-ing a 2FA prompt that is already open.
    const mailProvider = this.resolver.forUser({ provider: provider ?? 'zimbra' });

    let zimbraResult: ProviderAuthResult;
    try {
      zimbraResult = await mailProvider.verifyTwoFactor(
        zimbraHost,
        email,
        preAuthToken,
        code,
        { explicit: payload.connectorPolicy },
      );
    } catch (err) {
      await this.audit.record('LOGIN_2FA_FAILURE', {
        email,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        success: false,
        metadata: { zimbraHost },
      });
      throw err;
    }

    return this.createSession(
      email,
      zimbraHost,
      zimbraResult,
      ctx,
      provider && institutionId ? { provider, institutionId } : undefined,
    );
  }

  /** Persist the Zimbra session and return a signed JWT for the frontend. */
  private async createSession(
    email: string,
    originalHost: string,
    zimbraResult: ProviderAuthResult,
    ctx: AuthContext,
    institution?: ResolvedInstitution,
  ) {
    const effectiveHost = zimbraResult.redirectHost ?? originalHost;
    // Guard against a misconfigured/omitted Zimbra `lifetime`: if it were
    // falsy, NaN, or unreasonably small, tokenExpiry would land at or before
    // "now" — the very next request would fail JwtStrategy's expiresAt check,
    // bounce back to login, which would succeed and immediately fail again:
    // an infinite login loop with no way out. Floor it to a sane minimum and
    // fall back to a conservative default when the value isn't usable.
    const MIN_SESSION_LIFETIME_MS = 60_000; // 60s
    const DEFAULT_SESSION_LIFETIME_MS = 60 * 60 * 1000; // 1h
    const lifetimeMs =
      Number.isFinite(zimbraResult.lifetime) && zimbraResult.lifetime >= MIN_SESSION_LIFETIME_MS
        ? zimbraResult.lifetime
        : DEFAULT_SESSION_LIFETIME_MS;
    const tokenExpiry = new Date(Date.now() + lifetimeMs);

    const user = await this.prisma.user.upsert({
      where: { email },
      update: {
        authToken: zimbraResult.authToken,
        csrfToken: zimbraResult.csrfToken ?? null,
        tokenExpiry,
        displayName: zimbraResult.displayName ?? undefined,
        zimbraHost: effectiveHost,
        ...(institution ? { provider: institution.provider, institutionId: institution.institutionId } : {}),
      },
      create: {
        email,
        zimbraHost: effectiveHost,
        authToken: zimbraResult.authToken,
        csrfToken: zimbraResult.csrfToken ?? null,
        tokenExpiry,
        displayName: zimbraResult.displayName,
        ...(institution ? { provider: institution.provider, institutionId: institution.institutionId } : {}),
      },
    });

    const accessToken = this.jwt.sign({ sub: user.id, email: user.email });

    try {
      await this.prisma.session.create({
        data: {
          userId: user.id,
          token: accessToken,
          expiresAt: tokenExpiry,
          userAgent: ctx.userAgent ?? null,
          ipAddress: ctx.ip ?? null,
        },
      });
    } catch (err) {
      // Two logins for the same user within the same JWT `iat` second (e.g. a
      // double-submitted form, or two tabs racing) can sign byte-identical
      // tokens, colliding on Session.token's unique constraint. The session
      // for this token already exists — treat it as already recorded rather
      // than failing an otherwise-successful login. Any other failure (e.g. a
      // bad userId foreign key) should still propagate.
      const isDuplicateToken =
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
      if (!isDuplicateToken) {
        throw err;
      }
    }

    await this.audit.record('LOGIN_SUCCESS', {
      userId: user.id,
      email: user.email,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      metadata: { zimbraHost: effectiveHost },
    });

    return {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        zimbraHost: user.zimbraHost,
      },
    };
  }

  /** My Day preferences, exposed so the web client needs no extra call. */
  private todayPrefs(user: {
    todayMode?: string | null;
    todayIntroSeenAt?: Date | null;
    todayLastShownDate?: string | null;
    timeZone?: string | null;
  }) {
    return {
      todayMode: user.todayMode ?? null,
      todayIntroSeenAt: user.todayIntroSeenAt ?? null,
      todayLastShownDate: user.todayLastShownDate ?? null,
      timeZone: user.timeZone ?? null,
    };
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      zimbraHost: user.zimbraHost,
      ...this.todayPrefs(user),
    };
  }

  async logout(userId: string, ctx: AuthContext = {}) {
    await this.prisma.session.deleteMany({ where: { userId } });
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { authToken: null, tokenExpiry: null },
      select: { email: true, provider: true },
    });
    // Drop any keep-alive transport socket held for this mailbox. Only EWS
    // caches an authenticated per-mailbox https.Agent (NTLM authenticates the
    // connection); the resolver no-ops for every other provider. Evicting an
    // unknown email is harmless, so this is unconditional at the call site.
    this.resolver.evictSession({ provider: user.provider }, user.email);
    await this.audit.record('LOGOUT', {
      userId,
      email: user.email,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  }

  async getSessions(userId: string, currentSessionId: string) {
    const sessions = await this.prisma.session.findMany({
      // JwtStrategy already rejects expired sessions, so a row surviving past
      // its expiresAt is unusable dead weight — exclude it here too, or the
      // Settings panel (and revokeOtherSessions' count) would treat it as live.
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { lastSeenAt: 'desc' },
    });
    return sessions.map((s) => ({
      id: s.id,
      userAgent: s.userAgent,
      ipAddress: s.ipAddress,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      isCurrent: s.id === currentSessionId,
    }));
  }

  async revokeSession(userId: string, sessionId: string) {
    const session = await this.prisma.session.findFirst({ where: { userId, id: sessionId } });
    if (!session) throw new NotFoundException('Session not found');
    await this.prisma.session.delete({ where: { id: sessionId } });
    return { success: true };
  }

  async revokeOtherSessions(userId: string, currentSessionId: string) {
    const { count } = await this.prisma.session.deleteMany({
      where: { userId, id: { not: currentSessionId } },
    });
    return { success: true, revoked: count };
  }
}
