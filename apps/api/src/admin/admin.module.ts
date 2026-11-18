import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { SecretCrypto } from '../common/crypto/secret-crypto';
import { PrismaModule } from '../prisma/prisma.module';
import { ProviderModule } from '../provider/provider.module';
import { AdminInstitutionsController } from './admin-institutions.controller';
import { ADMIN_SECRET_CRYPTO, AdminInstitutionsService } from './admin-institutions.service';
import { AdminAuthController } from './admin-auth.controller';
import { AdminAuthService } from './admin-auth.service';
import { AdminGuard } from './admin.guard';
import { AdminJwtStrategy } from './strategies/admin-jwt.strategy';

@Module({
  imports: [
    PassportModule,
    PrismaModule,
    ProviderModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({ secret: config.get<string>('JWT_SECRET') }),
    }),
  ],
  controllers: [AdminAuthController, AdminInstitutionsController],
  providers: [
    AdminAuthService,
    AdminInstitutionsService,
    AdminJwtStrategy,
    AdminGuard,
    // Null (not a crash) without MAIL_CRED_KEY: servers that need no secrets
    // still run, and the service refuses to store one with a clear message.
    { provide: ADMIN_SECRET_CRYPTO, useFactory: () => (process.env.MAIL_CRED_KEY ? new SecretCrypto() : null) },
  ],
  exports: [AdminGuard],
})
export class AdminModule {}
