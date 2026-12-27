import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Response } from "express";

import { Agent } from "../../../../../src/domain/entities/agent.entity";
import { ok } from "../../../../../src/shared/errors/result";
import {
  getMyClientAgent,
  listMyClientAgents,
} from "../../../../../src/presentation/http/controllers/client_agents.controller";

const mockListApprovedAgentsPage = vi.fn();
const mockFindApprovedAgent = vi.fn();
const mockHasClientTokenForAgent = vi.fn();
const mockIsAgentConnected = vi.fn();
const mockCluster = vi.fn();
const mockDiscovery = vi.fn();
const mockGetConnectedAgentIdSet = vi.fn();
const mockSourceSchemaCapability = vi.fn((..._args: unknown[]) => 1);
const mockSourceConstraintsCapability = vi.fn((..._args: unknown[]) => 1);

vi.mock("../../../../../src/shared/di/container", () => ({
  container: {
    clientAgentAccessQueryService: {
      listApprovedAgentsPage: (...args: unknown[]) => mockListApprovedAgentsPage(...args),
      findApprovedAgent: (...args: unknown[]) => mockFindApprovedAgent(...args),
      hasClientTokenForAgent: (...args: unknown[]) => mockHasClientTokenForAgent(...args),
    },
    restAgentBridgeService: {
      queryCapabilities: () => ({ sqlReadOnly: 1 }),
      sqlOperationCapabilities: () => null,
      sourceIdentityCapability: () => 1,
      isAgentConnectedCluster: (...args: unknown[]) => mockCluster(...args),
      sourceDiscoveryCapability: (...args: unknown[]) => mockDiscovery(...args),
      sourceSchemaCapability: (...args: unknown[]) => mockSourceSchemaCapability(...args),
      sourceConstraintsCapability: (...args: unknown[]) => mockSourceConstraintsCapability(...args),
      isAgentConnected: (...args: unknown[]) => mockIsAgentConnected(...args),
      getConnectedAgentIdSet: (...args: unknown[]) => mockGetConnectedAgentIdSet(...args),
    },
  },
}));

vi.mock("../../../../../src/shared/metrics/client_me_agents.metrics", () => ({
  recordClientMeAgentsListResponse: vi.fn(),
  recordClientMeAgentsDetailResponse: vi.fn(),
}));

const sampleAgent = new Agent({
  agentId: "agent-a",
  name: "Agent A",
  tradeName: undefined,
  document: undefined,
  documentType: undefined,
  phone: undefined,
  mobile: undefined,
  email: undefined,
  street: undefined,
  number: undefined,
  district: undefined,
  postalCode: undefined,
  city: undefined,
  state: undefined,
  notes: undefined,
  profileUpdatedAt: undefined,
  profileVersion: 1,
  lastLoginUserId: undefined,
  status: "active",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
});

describe("client_agents.controller", () => {
  beforeEach(() => {
    mockListApprovedAgentsPage.mockReset();
    mockFindApprovedAgent.mockReset();
    mockHasClientTokenForAgent.mockReset();
    mockIsAgentConnected.mockReset();
    mockCluster.mockReset();
    mockDiscovery.mockReset();
    mockGetConnectedAgentIdSet.mockReset();
  });

  describe("listMyClientAgents", () => {
    it("should map isHubConnected via restAgentBridgeService", async () => {
      mockListApprovedAgentsPage.mockResolvedValue({
        items: [{ agent: sampleAgent, hasClientToken: true }],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      mockIsAgentConnected.mockReturnValue(true);
      mockGetConnectedAgentIdSet.mockReturnValue(new Set(["agent-a"]));

      const response = Object.assign(new EventEmitter(), {
        locals: {
          authClient: { sub: "client-1" },
          validated: { query: {} },
        },
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      }) as unknown as Response;

      await listMyClientAgents({} as never, response);

      expect(mockGetConnectedAgentIdSet).toHaveBeenCalledOnce();
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          agents: [expect.objectContaining({ agentId: "agent-a", isHubConnected: true })],
        }),
      );
    });
  });

  describe("getMyClientAgent", () => {
    it.each([
      { local: true, cluster: true, scope: "local", discovery: 1 },
      { local: true, cluster: false, scope: "local", discovery: null },
      { local: false, cluster: true, scope: "remote" },
      { local: false, cluster: false, scope: "offline" },
    ])(
      "distinguishes $scope observation from missing support ($discovery)",
      async ({ local, cluster, scope, discovery }) => {
        mockFindApprovedAgent.mockResolvedValue(ok(sampleAgent));
        mockIsAgentConnected.mockReturnValue(local);
        mockCluster.mockResolvedValue(cluster);
        mockDiscovery.mockReturnValue(discovery);
        mockHasClientTokenForAgent.mockResolvedValue(false);

        const response = Object.assign(new EventEmitter(), {
          locals: {
            authClient: { sub: "client-1" },
            validated: { params: { agentId: "agent-a" } },
          },
          status: vi.fn().mockReturnThis(),
          json: vi.fn(),
        }) as unknown as Response;
        const next = vi.fn();

        await getMyClientAgent({} as never, response, next);

        expect(mockIsAgentConnected).toHaveBeenCalledWith("agent-a");
        if (!local) {
          expect(mockDiscovery).not.toHaveBeenCalled();
          expect(vi.mocked(response.json).mock.calls[0]?.[0]).not.toHaveProperty(
            "agent.sourceDiscovery",
          );
        }
        expect(response.json).toHaveBeenCalledWith({
          agent: expect.objectContaining({
            agentId: "agent-a",
            isHubConnected: cluster || local,
            capabilityScope: scope,
            ...(local ? { sourceDiscovery: discovery } : {}),
            ...(local ? { sqlReadOnly: 1 } : {}),
            sourceSchema: local ? 1 : null,
            sourceConstraints: local ? 1 : null,
          }),
        });
      },
    );
  });
});
