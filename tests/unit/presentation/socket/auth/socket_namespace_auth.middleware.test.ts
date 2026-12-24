import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  authenticateAgentSocket,
  authenticateConsumerSocket,
} from "../../../../../src/presentation/socket/auth/socket_namespace_auth.middleware";
import { overrideEnv } from "../../../../helpers/override_env";
import { AppError } from "../../../../../src/shared/errors/app_error";
import { forbidden } from "../../../../../src/shared/errors/http_errors";
import { err, ok } from "../../../../../src/shared/errors/result";
import * as socketConsumerMetrics from "../../../../../src/shared/metrics/socket_consumer.metrics";
import { verifyAccessToken } from "../../../../../src/shared/utils/jwt";

vi.mock("../../../../../src/shared/utils/jwt", () => ({
  verifyAccessToken: vi.fn(),
}));

vi.mock("../../../../../src/shared/config/env", () => ({
  env: {
    nodeEnv: "test",
    socketAuthRequired: true,
    socketAgentAuthBypassAllowed: false,
    socketAgentRoles: ["agent"],
    socketConsumerRoles: ["user", "admin"],
  },
}));

vi.mock("../../../../../src/shared/di/container", () => ({
  container: {
    authService: {
      getActiveAccountUserSnapshot: vi.fn(),
    },
  },
}));

import { container } from "../../../../../src/shared/di/container";

const mockedVerifyAccessToken = vi.mocked(verifyAccessToken);

type AuthenticatedSocketData = {
  user?: { sub: string; role: string };
};

const authenticatedSocketData = (): AuthenticatedSocketData => ({});
const mockedGetActiveAccountUserSnapshot = vi.mocked(
  container.authService.getActiveAccountUserSnapshot,
);

const activeUserSnapshot = (id: string, role: "user" | "agent" = "user") =>
  ({
    id,
    status: "active" as const,
    credentialsUpdatedAt: new Date(0),
    role,
    authorityVersion: 1,
  }) as const;

describe("authenticateAgentSocket", () => {
  beforeEach(() => {
    mockedVerifyAccessToken.mockReset();
    mockedGetActiveAccountUserSnapshot.mockReset();
    socketConsumerMetrics.resetSocketConsumerMetrics();
    mockedGetActiveAccountUserSnapshot.mockImplementation(async (userId: string) =>
      ok(activeUserSnapshot(userId, userId === "agent-1" ? "agent" : "user")),
    );
  });

  it("rejects connection without token", async () => {
    const socket = {
      handshake: { headers: {}, auth: {} },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateAgentSocket(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error).toBeInstanceOf(AppError);
    expect(error.code).toBe("UNAUTHORIZED");
    expect(mockedGetActiveAccountUserSnapshot).not.toHaveBeenCalled();
  });

  it("allows /agents without token only when test-only auth bypass is enabled", async () => {
    overrideEnv("socketAgentAuthBypassAllowed", true);
    const socket = {
      handshake: { headers: {}, auth: {} },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    try {
      await authenticateAgentSocket(socket as never, next);
    } finally {
      overrideEnv("socketAgentAuthBypassAllowed", false);
    }

    expect(next).toHaveBeenCalledWith();
    expect(mockedGetActiveAccountUserSnapshot).not.toHaveBeenCalled();
  });

  it("rejects /agents without token when auth bypass flag is disabled outside test", async () => {
    overrideEnv("socketAgentAuthBypassAllowed", false);
    const socket = {
      handshake: { headers: {}, auth: {} },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateAgentSocket(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.code).toBe("UNAUTHORIZED");
    expect(mockedGetActiveAccountUserSnapshot).not.toHaveBeenCalled();
  });

  it("rejects role user for /agents", async () => {
    mockedVerifyAccessToken.mockReturnValue({
      ok: true,
      value: {
        sub: "user-1",
        role: "user",
        tokenType: "access",
      },
    });

    const socket = {
      handshake: { headers: {}, auth: { token: "valid" } },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateAgentSocket(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.code).toBe("FORBIDDEN");
    expect(error.message).toContain("not allowed");
    expect(mockedGetActiveAccountUserSnapshot).not.toHaveBeenCalled();
  });

  it("accepts role agent for /agents", async () => {
    mockedVerifyAccessToken.mockReturnValue({
      ok: true,
      value: {
        sub: "agent-1",
        role: "agent",
        tokenType: "access",
      },
    });

    const socket = {
      handshake: { headers: {}, auth: { token: "valid" } },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateAgentSocket(socket as never, next);

    expect(next).toHaveBeenCalledWith();
    expect(mockedGetActiveAccountUserSnapshot).toHaveBeenCalledWith(
      "agent-1",
      undefined,
      undefined,
    );
    expect(socket.data.user).toMatchObject({ sub: "agent-1", role: "agent" });
  });

  it("prefers handshake.auth.token over Authorization Bearer header", async () => {
    mockedVerifyAccessToken.mockImplementation((token: string) => {
      if (token === "handshake-token") {
        return {
          ok: true,
          value: {
            sub: "agent-1",
            role: "agent",
            tokenType: "access",
          },
        };
      }
      return {
        ok: false,
        error: new AppError("Wrong token", { statusCode: 401, code: "INVALID_TOKEN" }),
      };
    });

    const socket = {
      handshake: {
        headers: { authorization: "Bearer header-token" },
        auth: { token: "handshake-token" },
      },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateAgentSocket(socket as never, next);

    expect(mockedVerifyAccessToken).toHaveBeenCalledWith("handshake-token");
    expect(next).toHaveBeenCalledWith();
    expect(socket.data.user).toMatchObject({ sub: "agent-1", role: "agent" });
  });

  it("rejects blocked account for /agents", async () => {
    mockedVerifyAccessToken.mockReturnValue({
      ok: true,
      value: {
        sub: "agent-1",
        role: "agent",
        tokenType: "access",
      },
    });
    mockedGetActiveAccountUserSnapshot.mockResolvedValueOnce(err(forbidden("Account is blocked")));

    const socket = {
      handshake: { headers: {}, auth: { token: "valid" } },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateAgentSocket(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.code).toBe("FORBIDDEN");
    expect(error.message).toBe("Account is blocked");
    expect(socket.data.user).toBeUndefined();
    expect(
      socketConsumerMetrics.getSocketConsumerMetricsSnapshot().authRejects.blocked_account,
    ).toBe(0);
  });
});

describe("authenticateConsumerSocket", () => {
  beforeEach(() => {
    mockedVerifyAccessToken.mockReset();
    mockedGetActiveAccountUserSnapshot.mockReset();
    socketConsumerMetrics.resetSocketConsumerMetrics();
    mockedGetActiveAccountUserSnapshot.mockImplementation(async (userId: string) =>
      ok(activeUserSnapshot(userId, "user")),
    );
  });

  it("rejects connection without token", async () => {
    const socket = {
      handshake: { headers: {}, auth: {} },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateConsumerSocket(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.code).toBe("UNAUTHORIZED");
    expect(mockedGetActiveAccountUserSnapshot).not.toHaveBeenCalled();
  });

  it("still rejects /consumers without token when auth fallback is disabled", async () => {
    overrideEnv("socketAuthRequired", false);
    const socket = {
      handshake: { headers: {}, auth: {} },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    try {
      await authenticateConsumerSocket(socket as never, next);
    } finally {
      overrideEnv("socketAuthRequired", true);
    }

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.code).toBe("UNAUTHORIZED");
    expect(mockedGetActiveAccountUserSnapshot).not.toHaveBeenCalled();
  });

  it("rejects role agent for /consumers", async () => {
    mockedVerifyAccessToken.mockReturnValue({
      ok: true,
      value: {
        sub: "agent-1",
        role: "agent",
        tokenType: "access",
      },
    });

    const socket = {
      handshake: { headers: {}, auth: { token: "valid" } },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateConsumerSocket(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.code).toBe("FORBIDDEN");
    expect(error.message).toContain("cannot connect");
    expect(mockedGetActiveAccountUserSnapshot).not.toHaveBeenCalled();
  });

  it("accepts role user for /consumers", async () => {
    mockedVerifyAccessToken.mockReturnValue({
      ok: true,
      value: {
        sub: "user-1",
        role: "user",
        tokenType: "access",
      },
    });

    const socket = {
      handshake: { headers: {}, auth: { token: "valid" } },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateConsumerSocket(socket as never, next);

    expect(next).toHaveBeenCalledWith();
    expect(mockedGetActiveAccountUserSnapshot).toHaveBeenCalledWith("user-1", undefined, undefined);
    expect(socket.data.user).toMatchObject({ sub: "user-1", role: "user" });
  });

  it("rejects blocked account for /consumers", async () => {
    mockedVerifyAccessToken.mockReturnValue({
      ok: true,
      value: {
        sub: "user-1",
        role: "user",
        tokenType: "access",
      },
    });
    mockedGetActiveAccountUserSnapshot.mockResolvedValueOnce(err(forbidden("Account is blocked")));

    const socket = {
      handshake: { headers: {}, auth: { token: "valid" } },
      data: authenticatedSocketData(),
    };
    const next = vi.fn();

    await authenticateConsumerSocket(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.message).toBe("Account is blocked");
    expect(
      socketConsumerMetrics.getSocketConsumerMetricsSnapshot().authRejects.blocked_account,
    ).toBe(1);
  });
});
