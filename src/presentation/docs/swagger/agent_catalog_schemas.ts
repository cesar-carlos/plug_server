export const agentCatalogSchemas = {
  AgentAddress: {
    type: "object",
    required: ["street", "number", "district", "postalCode", "city", "state"],
    properties: {
      street: { type: "string", nullable: true, maxLength: 120 },
      number: { type: "string", nullable: true, maxLength: 20 },
      district: { type: "string", nullable: true, maxLength: 120 },
      postalCode: { type: "string", nullable: true, maxLength: 20 },
      city: { type: "string", nullable: true, maxLength: 120 },
      state: { type: "string", nullable: true, maxLength: 2 },
    },
  },
  AgentCatalogRecord: {
    type: "object",
    required: ["agentId", "name", "status", "profileVersion", "createdAt", "updatedAt"],
    properties: {
      agentId: { type: "string", format: "uuid" },
      name: { type: "string", maxLength: 120 },
      tradeName: { type: "string", nullable: true, maxLength: 120 },
      document: {
        type: "string",
        nullable: true,
        description: "Agent registration document (CPF/CNPJ when available).",
      },
      cnpjCpf: {
        type: "string",
        nullable: true,
        description: "Legacy alias for document.",
      },
      documentType: { type: "string", enum: ["cpf", "cnpj"], nullable: true },
      phone: { type: "string", nullable: true, maxLength: 20 },
      mobile: { type: "string", nullable: true, maxLength: 20 },
      email: { type: "string", nullable: true, format: "email" },
      address: { $ref: "#/components/schemas/AgentAddress" },
      notes: { type: "string", nullable: true, maxLength: 2000 },
      observation: { type: "string", nullable: true, maxLength: 2000 },
      lastLoginUserId: { type: "string", format: "uuid", nullable: true },
      profileUpdatedAt: { type: "string", format: "date-time", nullable: true },
      profileVersion: {
        type: "integer",
        minimum: 0,
        description: "Monotonic profile revision counter on the server.",
      },
      status: { type: "string", enum: ["active", "inactive"] },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  AgentSelfProfilePatchRequest: {
    type: "object",
    description:
      "Partial self-service agent profile update. Omitted fields keep their current value; null clears optional fields.",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      tradeName: { type: "string", nullable: true, maxLength: 120 },
      document: {
        type: "string",
        nullable: true,
        maxLength: 40,
        description:
          "When set, must normalize to a valid Brazilian CPF (11 digits) or CNPJ (14 digits) with correct check digits; punctuation is stripped before validation and storage.",
      },
      documentType: { type: "string", enum: ["cpf", "cnpj"], nullable: true },
      phone: { type: "string", nullable: true, maxLength: 20 },
      mobile: { type: "string", nullable: true, maxLength: 20 },
      email: { type: "string", nullable: true, format: "email", maxLength: 255 },
      address: {
        nullable: true,
        allOf: [{ $ref: "#/components/schemas/AgentAddress" }],
      },
      notes: { type: "string", nullable: true, maxLength: 2000 },
      expectedProfileVersion: {
        type: "integer",
        minimum: 0,
        description:
          "Optional CAS token: must match current server profileVersion or the request is rejected with 409.",
      },
      idempotencyKey: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        description:
          "Optional idempotency key when the Idempotency-Key header is not used. Prefer the header for HTTP clients.",
      },
    },
  },
  UserAgentEnriched: {
    type: "object",
    required: ["agentId", "name", "status", "installationVersion"],
    properties: {
      supportsProvisionalCleanup: { type: "boolean" },
      installationVersion: { type: "integer", minimum: 0 },
      agentId: { type: "string", format: "uuid" },
      name: { type: "string" },
      tradeName: { type: "string", nullable: true },
      document: { type: "string", nullable: true },
      notes: { type: "string", nullable: true },
      cnpjCpf: { type: "string", nullable: true },
      observation: { type: "string", nullable: true },
      status: { type: "string", enum: ["active", "inactive"] },
    },
  },
  ClientAccessibleAgent: {
    type: "object",
    required: [
      "agentId",
      "name",
      "status",
      "profileVersion",
      "createdAt",
      "updatedAt",
      "isHubConnected",
      "hasClientToken",
    ],
    properties: {
      capabilityScope: {
        type: "string",
        enum: ["local", "remote", "offline"],
        description:
          "Detail only. Only a local registration supplies capability evidence. Remote presence is an observation on another replica, where capabilities remain unknown here.",
      },
      sourceDiscovery: {
        type: "integer",
        enum: [1, null],
        nullable: true,
        description:
          "Local detail only. Discovery v1 negotiated, or null when unsupported. Omitted for remote and offline observations.",
      },
      sqlReadOnly: {
        type: "integer",
        enum: [1],
        nullable: true,
        description: "Local opt-in read-only execution support. Dispatch rechecks the agent.",
      },
      sqlGuardedPagination: {
        type: "integer",
        enum: [1],
        nullable: true,
        description: "Local read-only pagination capability. Requires sqlReadOnly v1 as well.",
      },
      sqlDescribeQueryParams: {
        type: "integer",
        enum: [1],
        nullable: true,
        description: "Local parameterized description capability. Requires sqlDescribeQuery v1.",
      },
      sqlDescribeQuery: {
        type: "integer",
        enum: [1],
        nullable: true,
        description: "Local query description support without executing the supplied SQL.",
      },
      sourceSchema: {
        type: "integer",
        enum: [1],
        nullable: true,
        description:
          "Authorized detail-only local sourceSchema v1 snapshot; null without live negotiated support. It grants no SQL authority; dispatch revalidates registration.",
      },
      sourceConstraints: {
        type: "integer",
        enum: [1],
        nullable: true,
        description:
          "Authorized detail-only local sourceConstraints v1 snapshot. Technical support does not prove every constraint status or grant SQL authority.",
      },
      sourceIdentity: {
        type: "integer",
        enum: [1],
        nullable: true,
        description:
          "Executing-connection native source identity v1; detail only, dispatch revalidates live registration.",
      },
      sqlOperations: {
        type: "object",
        nullable: true,
        description:
          "Optional detail-only snapshot of SQL operation v1 limits on this hub instance. Null when unavailable. Dispatch revalidates live registration; technical support grants no authority.",
        required: ["version", "maxSteps", "maxAffectedRows", "timeoutMs"],
        properties: {
          version: { type: "integer", enum: [1] },
          protectedBatch: {
            type: "integer",
            enum: [1],
            description:
              "Protected sql.bulkInsert and sql.executeBatch plans with operation journal v1.",
          },
          structureGuard: {
            type: "integer",
            enum: [1],
            description:
              "Optional exact negotiation for expectedStructure before SQL operation begin; absence means unavailable.",
          },
          maxSteps: { type: "integer", minimum: 1, maximum: 32 },
          maxAffectedRows: { type: "integer", minimum: 1, maximum: 100000 },
          timeoutMs: { type: "integer", minimum: 1, maximum: 300000 },
        },
      },
      agentId: { type: "string", format: "uuid" },
      name: { type: "string" },
      tradeName: { type: "string", nullable: true },
      document: { type: "string", nullable: true },
      cnpjCpf: { type: "string", nullable: true },
      documentType: { type: "string", enum: ["cpf", "cnpj"], nullable: true },
      phone: { type: "string", nullable: true },
      mobile: { type: "string", nullable: true },
      email: { type: "string", nullable: true, format: "email" },
      address: { $ref: "#/components/schemas/AgentAddress" },
      notes: { type: "string", nullable: true },
      observation: { type: "string", nullable: true },
      profileUpdatedAt: { type: "string", format: "date-time", nullable: true },
      profileVersion: {
        type: "integer",
        minimum: 0,
        description: "Monotonic profile revision counter on the server.",
      },
      status: { type: "string", enum: ["active", "inactive"] },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
      isHubConnected: {
        type: "boolean",
        description:
          "Snapshot at response time: whether this hub process currently has this agent registered on the /agents Socket.IO namespace after agent:register. May change between polls; with refresh=true the value reflects the registry after any live profile work for that request. Per-process: false if the agent is connected only to another replica or not registered on this instance. Not the same as catalog status (active/inactive). When `HUB_INSTANCE_ID` is set, every Express response (REST, Swagger, /metrics, 404) carries header `X-Hub-Instance-Id` for sticky-session validation and replica correlation.",
      },
      hasClientToken: {
        type: "boolean",
        description:
          "Whether the authenticated client has stored a per-(client, agent) bearer token (used as `sql.execute params.client_token`). The actual value is **not** returned by listing/detail endpoints — fetch it via `GET /client/me/agents/{agentId}/client-token`.",
      },
    },
  },
  ClientAgentTokenRequest: {
    type: "object",
    required: ["clientToken"],
    properties: {
      clientToken: {
        description:
          "Bearer token used by the SQL bridge to authorize this client on the agent. Pass `null` (or an empty string, normalized to `null`) to clear the stored token.",
        oneOf: [
          {
            type: "string",
            minLength: 1,
            maxLength: 512,
            description: "Replace the stored token.",
          },
          { type: "null", description: "Clear the stored token." },
        ],
      },
    },
  },
  ClientAgentTokenResponse: {
    type: "object",
    required: ["agentId", "clientToken"],
    properties: {
      agentId: { type: "string", format: "uuid" },
      clientToken: {
        description: "Currently stored token. `null` when no token is configured.",
        oneOf: [{ type: "string", minLength: 1, maxLength: 512 }, { type: "null" }],
      },
    },
  },
  ClientAgentAccessRequestRecord: {
    type: "object",
    required: [
      "id",
      "clientId",
      "agentId",
      "status",
      "retryCount",
      "requestedAt",
      "createdAt",
      "updatedAt",
    ],
    description: "A client-to-agent access request with its current status and retry counter.",
    properties: {
      revision: { type: "integer", minimum: 1 },
      publicRef: { type: "string" },
      roundId: { type: "string" },
      hasAccess: {
        type: "boolean",
        description:
          "Client list only. Current grant for this pair, independent of request history.",
      },
      retryAfter: {
        type: "string",
        format: "date-time",
        nullable: true,
        description: "Client list only. Earliest resend time for pending requests.",
      },
      canReopen: {
        type: "boolean",
        description:
          "Client list only. The server rechecks status, grant and retry limit on submission.",
      },
      id: { type: "string", format: "uuid" },
      clientId: { type: "string", format: "uuid" },
      agentId: { type: "string", format: "uuid" },
      status: {
        type: "string",
        enum: ["pending", "approved", "rejected", "expired", "revoked"],
      },
      retryCount: {
        type: "integer",
        minimum: 0,
        description:
          "Number of times the client has retried this request after rejection/expiry/revocation. Blocked at CLIENT_AGENT_ACCESS_MAX_RETRIES (default 5; 0 = unlimited).",
      },
      decidedAt: { type: "string", format: "date-time", nullable: true },
      decisionReason: { type: "string", nullable: true },
      requestedAt: { type: "string", format: "date-time" },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
      agentName: {
        type: "string",
        nullable: true,
        description: "Agent name (when enriched by repository).",
      },
    },
  },
  OwnerClientAgentAccessRequestRecord: {
    allOf: [
      { $ref: "#/components/schemas/ClientAgentAccessRequestRecord" },
      {
        type: "object",
        description:
          "Owner inbox shape for `GET /me/client-access-requests`. Adds requesting client identity fields.",
        properties: {
          clientEmail: {
            type: "string",
            format: "email",
            nullable: true,
            description: "Email of the client that requested access.",
          },
          clientName: {
            type: "string",
            nullable: true,
            description: "Display name of the requesting client.",
          },
        },
      },
    ],
  },
  PaginatedAgentCatalogResponse: {
    type: "object",
    required: ["agents", "count", "total", "page", "pageSize"],
    properties: {
      agents: {
        type: "array",
        items: { $ref: "#/components/schemas/AgentCatalogRecord" },
      },
      count: { type: "integer" },
      total: { type: "integer" },
      page: { type: "integer", minimum: 1 },
      pageSize: { type: "integer", minimum: 1 },
    },
  },
} as const;
