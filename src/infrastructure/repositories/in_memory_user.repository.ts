import type { User } from "../../domain/entities/user.entity";
import type {
  IUserRepository,
  UserActiveSnapshot,
} from "../../domain/repositories/user.repository.interface";

export class InMemoryUserRepository implements IUserRepository {
  private readonly store = new Map<string, User>();

  async findById(id: string): Promise<User | null> {
    return this.store.get(id) ?? null;
  }

  async findActiveSnapshotById(id: string): Promise<UserActiveSnapshot | null> {
    const user = this.store.get(id);
    if (!user) return null;
    return {
      id: user.id,
      status: user.status,
      credentialsUpdatedAt: user.credentialsUpdatedAt,
      role: user.role,
      authorityVersion: user.authorityVersion,
    };
  }

  async findByIds(ids: readonly string[]): Promise<User[]> {
    const out: User[] = [];
    for (const id of new Set(ids)) {
      const user = this.store.get(id);
      if (user) {
        out.push(user);
      }
    }
    return out;
  }

  async findByEmail(email: string): Promise<User | null> {
    const needle = email.trim().toLowerCase();
    if (needle === "") {
      return null;
    }
    for (const user of this.store.values()) {
      if (user.email.toLowerCase() === needle) {
        return user;
      }
    }
    return null;
  }

  async findByCelular(celular: string): Promise<User | null> {
    for (const user of this.store.values()) {
      if (user.celular === celular) return user;
    }
    return null;
  }

  async saveAuthorityChange(previous: User, next: User): Promise<boolean> {
    const current = this.store.get(previous.id);
    if (
      current?.authorityVersion !== previous.authorityVersion ||
      current.status !== previous.status ||
      current.role !== previous.role
    )
      return false;
    this.store.set(previous.id, next);
    return true;
  }
  async save(user: User): Promise<void> {
    this.store.set(user.id, user);
  }

  clear(): void {
    this.store.clear();
  }
}
