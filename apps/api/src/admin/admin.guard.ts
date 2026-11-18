import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Protects /admin routes. Authenticates with the 'admin-jwt' strategy only and
 * populates `req.admin` (never `req.user`), so an admin principal can't be
 * mistaken for a mailbox user by code that reads req.user.
 */
@Injectable()
export class AdminGuard extends AuthGuard('admin-jwt') {
  getAuthenticateOptions() {
    return { property: 'admin' };
  }
}

export interface AdminRequest {
  admin: { id: string; email: string; sessionId: string; token: string };
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}
