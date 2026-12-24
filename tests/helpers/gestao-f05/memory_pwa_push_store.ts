import { randomUUID } from "node:crypto";
import { conflict } from "../../../src/shared/errors/http_errors";
import type {
  PwaPushJob,
  PwaPushMessage,
  PwaPushStore,
  PwaPushSubscription,
} from "../../../src/domain/ports/pwa_push.port";

const pair = (clientId: string, installationId: string): string => `${clientId}:${installationId}`;

/**
 * In-memory F05 pin of the hub push store. Identified as a simulation.
 * Isolated MCP does not use this class; Prisma remains the production store.
 */
export class MemoryPwaPushStore implements PwaPushStore {
  readonly subscriptions = new Map<string, PwaPushSubscription>();
  readonly byInstallation = new Map<string, string>();
  readonly byEndpoint = new Map<string, string>();
  readonly deliveries: Array<{
    readonly id: string;
    readonly clientId: string;
    readonly installationId: string;
    readonly message: PwaPushMessage;
    done: boolean;
    attempts: number;
    availableAt: Date;
  }> = [];

  async save(input: PwaPushSubscription): Promise<void> {
    const owner = this.byInstallation.get(input.installationId);
    if (owner && owner !== input.clientId) {
      throw conflict("Subscription is already registered to another installation");
    }
    const endpointOwner = this.byEndpoint.get(input.endpoint);
    if (endpointOwner && endpointOwner !== pair(input.clientId, input.installationId)) {
      throw conflict("Subscription is already registered to another installation");
    }
    this.subscriptions.set(pair(input.clientId, input.installationId), input);
    this.byInstallation.set(input.installationId, input.clientId);
    this.byEndpoint.set(input.endpoint, pair(input.clientId, input.installationId));
  }

  async remove(clientId: string, installationId: string): Promise<void> {
    const key = pair(clientId, installationId);
    const existing = this.subscriptions.get(key);
    this.subscriptions.delete(key);
    if (existing) {
      this.byEndpoint.delete(existing.endpoint);
    }
    if (this.byInstallation.get(installationId) === clientId) {
      this.byInstallation.delete(installationId);
    }
    for (const delivery of this.deliveries) {
      if (delivery.clientId === clientId && delivery.installationId === installationId) {
        delivery.done = true;
      }
    }
  }

  async enqueue(clientId: string, message: PwaPushMessage): Promise<void> {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.clientId !== clientId) {
        continue;
      }
      this.deliveries.push({
        id: randomUUID(),
        clientId,
        installationId: subscription.installationId,
        message,
        done: false,
        attempts: 0,
        availableAt: new Date(0),
      });
    }
  }

  async claim(now: Date): Promise<PwaPushJob | null> {
    const row = this.deliveries.find(
      (item) => !item.done && item.attempts < 3 && item.availableAt.getTime() <= now.getTime(),
    );
    if (!row) {
      return null;
    }
    const subscription = this.subscriptions.get(pair(row.clientId, row.installationId));
    if (!subscription) {
      row.done = true;
      return this.claim(now);
    }
    row.attempts += 1;
    return {
      id: row.id,
      subscription,
      message: row.message,
      attempts: row.attempts,
    };
  }

  async complete(id: string): Promise<void> {
    const row = this.deliveries.find((item) => item.id === id);
    if (row) {
      row.done = true;
    }
  }

  async retry(id: string, next: Date): Promise<void> {
    const row = this.deliveries.find((item) => item.id === id);
    if (row) {
      row.availableAt = next;
    }
  }
}
