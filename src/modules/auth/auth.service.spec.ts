import { UnauthorizedException } from '@nestjs/common';
import { UserService } from '@/modules/user/user.service';
import { AuthService } from './auth.service';
import { JwtService } from '@nestjs/jwt';
import { PasswordResetTokenRepository } from '@/common/repositories/password-reset-token.repository';
import { RefreshTokenRepository } from '@/common/repositories/refresh-token.repository';
import { EmailService } from '@/common/email/email.service';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AppException } from '@/common/errors/app.exception';

describe('AuthService', () => {
  it('should be defined', () => {
    expect(AuthService).toBeDefined();
  });

  function makeService(stored: {
    id: string;
    userId: string;
    familyId: string;
    revoked: boolean;
    expiresAt: Date;
    replacedBy: { revoked: boolean; createdAt: Date } | null;
  }) {
    const refreshTokenRepository = {
      findByHashedToken: jest.fn().mockImplementation(() => Promise.resolve(stored)),
      revokeIfActive: jest.fn().mockImplementation(() => {
        if (stored.revoked) return Promise.resolve(0);
        stored.revoked = true;
        return Promise.resolve(1);
      }),
      create: jest.fn().mockResolvedValue({ id: 'new-id' }),
      setReplacedBy: jest.fn().mockResolvedValue(undefined),
      revokeFamily: jest.fn().mockResolvedValue({ count: 1 }),
      claimGrace: jest.fn().mockResolvedValue(0),
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementation((work: (tx: unknown) => unknown) => work({})),
    };
    const configValues: Record<string, number> = {
      refreshGraceMs: 30000,
      refreshTokenTtlMs: 60000,
    };
    const service = new AuthService(
      { sign: jest.fn().mockReturnValue('access-token') } as unknown as JwtService,
      {
        findById: jest.fn().mockResolvedValue({
          id: 'user-id',
          email: 'user@example.com',
          isActive: true,
        }),
      } as unknown as UserService,
      {} as PasswordResetTokenRepository,
      refreshTokenRepository as unknown as RefreshTokenRepository,
      {} as EmailService,
      {
        getOrThrow: jest.fn().mockImplementation((key: string) => configValues[key]),
      } as unknown as ConfigService,
      prisma as unknown as PrismaService,
    );
    return { service, refreshTokenRepository };
  }

  it('rotates a refresh token once and ends the family when it is reused', async () => {
    const stored = {
      id: 'old-id',
      userId: 'user-id',
      familyId: 'family-id',
      revoked: false,
      expiresAt: new Date(Date.now() + 60_000),
      replacedBy: null,
    };
    const { service, refreshTokenRepository } = makeService(stored);

    await expect(service.refresh('old-refresh-token')).resolves.toMatchObject({
      access_token: 'access-token',
    });
    await expect(service.refresh('old-refresh-token')).rejects.toBeInstanceOf(
      AppException,
    );
    expect(refreshTokenRepository.revokeIfActive).toHaveBeenCalledTimes(2);
    expect(refreshTokenRepository.revokeFamily).toHaveBeenCalledWith(
      'family-id',
      expect.anything(),
    );
  });

  it('accepts a just-rotated token once inside the grace window', async () => {
    const stored = {
      id: 'old-id',
      userId: 'user-id',
      familyId: 'family-id',
      revoked: true,
      expiresAt: new Date(Date.now() + 60_000),
      replacedBy: { revoked: false, createdAt: new Date() },
    };
    const { service, refreshTokenRepository } = makeService(stored);
    refreshTokenRepository.claimGrace.mockResolvedValueOnce(1);

    await expect(service.refresh('old-refresh-token')).resolves.toMatchObject({
      access_token: 'access-token',
    });
    await expect(service.refresh('old-refresh-token')).rejects.toBeInstanceOf(
      AppException,
    );
    expect(refreshTokenRepository.revokeFamily).not.toHaveBeenCalled();
  });
});