import { Test, TestingModule } from '@nestjs/testing';
import { UserService } from './user.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { UserRepository } from '../../common/repositories/user.repository';
import { EmailVerificationRepository } from './repository/email-verification.repository';
import { RoleRepository } from '../role/repository/role.repository';
import { UserPermissionResolver } from '@/common/permissions/user-permission.resolver';
import { OrganizationRoleRepository } from '@/common/repositories/organization-role.repository';
import { RefreshTokenRepository } from '@/common/repositories/refresh-token.repository';
import { AdminActionLogger } from '@/common/audit/admin-action-logger';

describe('UserService', () => {
  let service: UserService;
  let deleteUser: jest.Mock;
  let findByIdWithRole: jest.Mock;
  let log: jest.Mock;

  beforeEach(async () => {
    deleteUser = jest.fn();
    findByIdWithRole = jest.fn().mockResolvedValue({
      id: 'user-id',
      username: 'worker',
      organizationId: 'org-id',
      role: { name: 'staff' },
    });
    log = jest.fn();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: PrismaService, useValue: {} },
        { provide: UserRepository, useValue: { deleteUser, findByIdWithRole } },
        { provide: EmailVerificationRepository, useValue: {} },
        { provide: RoleRepository, useValue: {} },
        { provide: UserPermissionResolver, useValue: {} },
        { provide: OrganizationRoleRepository, useValue: {} },
        { provide: RefreshTokenRepository, useValue: {} },
        { provide: AdminActionLogger, useValue: { log } },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('deletes a user through the repository and logs it', async () => {
    deleteUser.mockResolvedValue({ id: 'user-id' });

    await expect(
      service.deleteUser('user-id', 'current-user-id'),
    ).resolves.toEqual({ message: 'User deleted' });
    expect(deleteUser).toHaveBeenCalledWith('user-id');
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'user.delete',
        actorId: 'current-user-id',
        targetId: 'user-id',
      }),
    );
  });

  it("refuses to delete the organization's admin", async () => {
    findByIdWithRole.mockResolvedValue({
      id: 'admin-id',
      username: 'boss',
      organizationId: 'org-id',
      role: { name: 'admin' },
    });

    await expect(
      service.deleteUser('admin-id', 'current-user-id'),
    ).rejects.toThrow("The organization's admin cannot be deleted");
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it('throws when deleting your own account', async () => {
    await expect(
      service.deleteUser('current-user-id', 'current-user-id'),
    ).rejects.toThrow('You cannot delete your own account');
    expect(deleteUser).not.toHaveBeenCalled();
  });
});
