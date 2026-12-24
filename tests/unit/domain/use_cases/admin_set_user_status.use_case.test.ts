import { describe, it, expect, vi, beforeEach } from "vitest";

import { User } from "../../../../src/domain/entities/user.entity";
import type { IAccountStatusRevisionRepository } from "../../../../src/domain/repositories/account_status_revision.repository.interface";
import type { IRefreshTokenRepository } from "../../../../src/domain/repositories/refresh_token.repository.interface";
import type { IUserRepository } from "../../../../src/domain/repositories/user.repository.interface";
import { AdminSetUserStatusUseCase } from "../../../../src/domain/use_cases/admin_set_user_status.use_case";

const makeUserRepo = (): IUserRepository => ({
  findById: vi.fn(),
  findByIds: vi.fn(),
  findByEmail: vi.fn(),
  findByCelular: vi.fn(),
  findActiveSnapshotById: vi.fn(),
  save: vi.fn(),
});

const makeRevisionRepo = (): IAccountStatusRevisionRepository => ({
  append: vi.fn().mockResolvedValue(undefined),
  listByPrincipal: vi.fn().mockResolvedValue([]),
});

const makeTokenRepo = (): IRefreshTokenRepository => ({
  findById: vi.fn(),
  save: vi.fn(),
  revoke: vi.fn(),
  revokeAllForUser: vi.fn(),
  consume: vi.fn(),
});

describe("AdminSetUserStatusUseCase", () => {
  let userRepository: IUserRepository;
  let refreshTokenRepository: IRefreshTokenRepository;
  let revisionRepository: IAccountStatusRevisionRepository;
  let useCase: AdminSetUserStatusUseCase;

  beforeEach(() => {
    userRepository = makeUserRepo();
    refreshTokenRepository = makeTokenRepo();
    revisionRepository = makeRevisionRepo();
    useCase = new AdminSetUserStatusUseCase(
      userRepository,
      refreshTokenRepository,
      revisionRepository,
    );
  });

  it("blocks an active user and revokes refresh tokens", async () => {
    const active = User.create({
      email: "u@test.com",
      passwordHash: "h",
      role: "user",
      status: "active",
    });
    vi.mocked(userRepository.findById).mockResolvedValue(active);
    vi.mocked(userRepository.save).mockResolvedValue();
    vi.mocked(refreshTokenRepository.revokeAllForUser).mockResolvedValue();

    const result = await useCase.execute({ targetUserId: active.id, status: "blocked" });

    expect(result.ok).toBe(true);
    expect(refreshTokenRepository.revokeAllForUser).toHaveBeenCalledWith(active.id);
    expect(userRepository.save).toHaveBeenCalled();
    if (result.ok) expect(result.value.status).toBe("blocked");
    expect(result.ok && result.value.blockedFromStatus).toBe("active");
    expect(result.ok && result.value.authorityVersion).toBe(2);
    expect(revisionRepository.append).toHaveBeenCalled();
  });

  it("unblocks a blocked user that was previously active", async () => {
    const blocked = new User({
      id: "id-1",
      email: "u@test.com",
      passwordHash: "h",
      role: "user",
      status: "blocked",
      blockedFromStatus: "active",
      authorityVersion: 2,
      credentialsUpdatedAt: new Date(),
      createdAt: new Date(),
    });
    vi.mocked(userRepository.findById).mockResolvedValue(blocked);
    vi.mocked(userRepository.save).mockResolvedValue();

    const result = await useCase.execute({ targetUserId: blocked.id, status: "active" });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.status).toBe("active");
    expect(refreshTokenRepository.revokeAllForUser).not.toHaveBeenCalled();
  });

  it("refuses reactivation when previous status is missing or not active", async () => {
    const blocked = new User({
      id: "id-pending",
      email: "p@test.com",
      passwordHash: "h",
      role: "user",
      status: "blocked",
      blockedFromStatus: "pending",
      credentialsUpdatedAt: new Date(),
      createdAt: new Date(),
    });
    vi.mocked(userRepository.findById).mockResolvedValue(blocked);

    const result = await useCase.execute({ targetUserId: blocked.id, status: "active" });

    expect(result.ok).toBe(false);
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it("drops admin role and bumps authority version", async () => {
    const admin = User.create({
      email: "admin@test.com",
      passwordHash: "h",
      role: "admin",
      status: "active",
    });
    vi.mocked(userRepository.findById).mockResolvedValue(admin);
    vi.mocked(userRepository.save).mockResolvedValue();
    vi.mocked(refreshTokenRepository.revokeAllForUser).mockResolvedValue();

    const result = await useCase.setRole({ targetUserId: admin.id, role: "user" });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.role).toBe("user");
      expect(result.value.authorityVersion).toBe(2);
    }
    expect(refreshTokenRepository.revokeAllForUser).toHaveBeenCalledWith(admin.id);
  });

  it("rejects active when user is not blocked", async () => {
    const active = User.create({
      email: "u@test.com",
      passwordHash: "h",
      role: "user",
      status: "active",
    });
    vi.mocked(userRepository.findById).mockResolvedValue(active);

    const result = await useCase.execute({ targetUserId: active.id, status: "active" });

    expect(result.ok).toBe(false);
    expect(userRepository.save).not.toHaveBeenCalled();
  });
});
