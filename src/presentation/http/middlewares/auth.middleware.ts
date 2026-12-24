import type { NextFunction, Request, RequestHandler, Response } from "express";

import type { Client } from "../../../domain/entities/client.entity";
import type { User } from "../../../domain/entities/user.entity";
import { assertManagementChannel } from "../../../domain/policies/account_authority.policy";
import type { UserActiveSnapshot } from "../../../domain/repositories/user.repository.interface";
import { container } from "../../../shared/di/container";
import { forbidden, unauthorized } from "../../../shared/errors/http_errors";
import type { Result } from "../../../shared/errors/result";
import { verifyAccessToken, type JwtAccessPayload } from "../../../shared/utils/jwt";
import { asyncHandler } from "./async_handler";

export const requireAuth = (request: Request, response: Response, next: NextFunction): void => {
  const authorization = request.headers.authorization;

  if (!authorization?.startsWith("Bearer ")) {
    next(unauthorized("Bearer token required"));
    return;
  }

  const token = authorization.replace("Bearer ", "").trim();
  const result = verifyAccessToken(token);

  if (!result.ok) {
    next(result.error);
    return;
  }

  const user = result.value;
  if (user.agent_id) {
    void container.agentInstallationService
      .assertCurrent(user.agent_id, user.sub, user.installation_version)
      .then(() => {
        response.locals.authUser = user;
        next();
      }, next);
    return;
  }
  response.locals.authUser = user;
  next();
};

export const requireClientAuth = (
  request: Request,
  response: Response,
  next: NextFunction,
): void => {
  const authorization = request.headers.authorization;

  if (!authorization?.startsWith("Bearer ")) {
    next(unauthorized("Bearer token required"));
    return;
  }

  const token = authorization.replace("Bearer ", "").trim();
  const result = verifyAccessToken(token);

  if (!result.ok) {
    next(result.error);
    return;
  }

  const payload = result.value;
  if (payload.principal_type !== "client") {
    next(forbidden("Client token required"));
    return;
  }

  response.locals.authClient = payload;
  next();
};

export const requireRole =
  (...roles: string[]) =>
  (_request: Request, response: Response, next: NextFunction): void => {
    const user = response.locals.authUser as JwtAccessPayload | undefined;
    if (!user?.sub) {
      next(unauthorized("Authentication required"));
      return;
    }
    const channel = assertManagementChannel({
      ...(user.principal_type !== undefined ? { principalType: user.principal_type } : {}),
      ...(user.agent_id !== undefined ? { agentId: user.agent_id } : {}),
    });
    if (!channel.ok) {
      next(channel.error);
      return;
    }
    const loadedUser = response.locals.activeAccountUser as User | undefined;
    const snapshot = response.locals.activeAccountUserSnapshot as UserActiveSnapshot | undefined;
    const currentRole = loadedUser?.role ?? snapshot?.role;
    if (!currentRole || !roles.includes(currentRole)) {
      next(forbidden("Insufficient permissions"));
      return;
    }
    next();
  };

/** Returns the authenticated user from locals, throwing if not set (should not happen after requireAuth). */
export const getAuthUser = (response: Response): JwtAccessPayload => {
  const user = response.locals.authUser as JwtAccessPayload | undefined;
  if (!user) throw unauthorized("Authentication required");
  return user;
};

export const getAuthClient = (response: Response): JwtAccessPayload => {
  const client = response.locals.authClient as JwtAccessPayload | undefined;
  if (!client) throw unauthorized("Client authentication required");
  return client;
};

export const getCurrentManagementRole = (response: Response): string | undefined => {
  const loadedUser = response.locals.activeAccountUser as User | undefined;
  const snapshot = response.locals.activeAccountUserSnapshot as UserActiveSnapshot | undefined;
  return loadedUser?.role ?? snapshot?.role;
};

/**
 * After `requireAuth`: rejects requests when the user account is `blocked` (DB check).
 * Use together with {@link requireAuthAndActiveAccount} on protected HTTP routes.
 */
export const requireActiveAccount = async (
  _request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const authUser = response.locals.authUser as JwtAccessPayload | undefined;
  if (!authUser?.sub) {
    next(unauthorized("Authentication required"));
    return;
  }
  if (authUser.principal_type === "client") {
    next(forbidden("User token required"));
    return;
  }
  const result = await container.authService.getActiveAccountUser(
    authUser.sub,
    response.locals.activeAccountUser,
    authUser.credentials_version,
    authUser.authority_version,
  );
  if (!result.ok) {
    next(result.error);
    return;
  }
  response.locals.activeAccountUser = result.value;
  next();
};

/**
 * Reuses `response.locals.activeAccountUser` when `userId` matches (no extra `findById` on routes
 * that already ran {@link requireActiveAccount}).
 */
export const resolveActiveAccountUser = async (
  response: Response,
  userId: string,
): Promise<Result<User>> => {
  const authUser = response.locals.authUser as JwtAccessPayload | undefined;
  return container.authService.getActiveAccountUser(
    userId,
    response.locals.activeAccountUser,
    authUser?.credentials_version,
    authUser?.authority_version,
  );
};

/** `requireAuth` plus DB check that the account is not blocked. */
export const requireAuthAndActiveAccount: RequestHandler[] = [
  requireAuth,
  asyncHandler(requireActiveAccount),
];

/**
 * Lightweight variant of {@link requireActiveAccount} that loads only the columns
 * needed to validate `status` and `credentials_version` (`UserActiveSnapshot`),
 * skipping `password_hash`, `email`, `celular`, etc. Use on read-mostly routes
 * that already have everything they need from `response.locals.authUser` (the
 * JWT payload) and only need to re-confirm the user is still active.
 *
 * Stores the snapshot in `response.locals.activeAccountUserSnapshot` for
 * downstream handlers that may need `status`/`credentialsUpdatedAt`/`role`.
 */
export const requireActiveAccountSnapshot = async (
  _request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const authUser = response.locals.authUser as JwtAccessPayload | undefined;
  if (!authUser?.sub) {
    next(unauthorized("Authentication required"));
    return;
  }
  if (authUser.principal_type === "client") {
    next(forbidden("User token required"));
    return;
  }
  const result = await container.authService.getFreshActiveAccountUserSnapshot(
    authUser.sub,
    authUser.credentials_version,
    authUser.authority_version,
  );
  if (!result.ok) {
    next(result.error);
    return;
  }
  response.locals.activeAccountUserSnapshot = result.value;
  next();
};

/** `requireAuth` plus the lightweight snapshot DB check (no `User` entity load). */
export const requireAuthAndActiveAccountSnapshot: RequestHandler[] = [
  requireAuth,
  asyncHandler(requireActiveAccountSnapshot),
];

const requirePrincipalActiveAccount = async (
  _request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const authPrincipal = response.locals.authUser as JwtAccessPayload | undefined;
  if (!authPrincipal?.sub) {
    next(unauthorized("Authentication required"));
    return;
  }

  if (authPrincipal.principal_type === "client") {
    const result = await container.clientAuthService.getActiveClient(
      authPrincipal.sub,
      undefined,
      authPrincipal.credentials_version,
      authPrincipal.authority_version,
    );
    if (!result.ok) {
      next(result.error);
      return;
    }
    response.locals.activeAccountClient = result.value;
    next();
    return;
  }

  const result = await container.authService.getActiveAccountUser(
    authPrincipal.sub,
    response.locals.activeAccountUser,
    authPrincipal.credentials_version,
    authPrincipal.authority_version,
  );
  if (!result.ok) {
    next(result.error);
    return;
  }
  response.locals.activeAccountUser = result.value;
  next();
};

export const requirePrincipalAuthAndActiveAccount: RequestHandler[] = [
  requireAuth,
  asyncHandler(requirePrincipalActiveAccount),
];

export const requireClientActiveAccount = async (
  _request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const authClient = response.locals.authClient as JwtAccessPayload | undefined;
  if (!authClient?.sub) {
    next(unauthorized("Client authentication required"));
    return;
  }

  const result = await container.clientAuthService.getActiveClient(
    authClient.sub,
    undefined,
    authClient.credentials_version,
    authClient.authority_version,
  );
  if (!result.ok) {
    next(result.error);
    return;
  }
  response.locals.activeAccountClient = result.value;
  next();
};

export const resolveActiveAccountClient = async (
  response: Response,
  clientId: string,
): Promise<Result<Client>> => {
  const cached = response.locals.activeAccountClient as Client | undefined;
  if (cached && cached.id === clientId) {
    return { ok: true, value: cached };
  }
  return container.clientAuthService.getActiveClient(clientId);
};

export const requireClientAuthAndActiveAccount: RequestHandler[] = [
  requireClientAuth,
  asyncHandler(requireClientActiveAccount),
];

/** Fresh projections preserve immediate REST revocation without loading full entities. */
const requireClientFreshActiveAccount = async (
  _request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const principal = response.locals.authClient as JwtAccessPayload | undefined;
  if (!principal?.sub) {
    next(unauthorized("Client authentication required"));
    return;
  }
  const result = await container.clientAuthService.getFreshActiveClientSnapshot(
    principal.sub,
    principal.credentials_version,
    principal.authority_version,
  );
  if (!result.ok) {
    next(result.error);
    return;
  }
  response.locals.activeAccountClientSnapshot = result.value;
  next();
};

const requirePrincipalFreshActiveAccount = async (
  _request: Request,
  response: Response,
  next: NextFunction,
): Promise<void> => {
  const principal = response.locals.authUser as JwtAccessPayload | undefined;
  if (!principal?.sub) {
    next(unauthorized("Authentication required"));
    return;
  }
  const result =
    principal.principal_type === "client"
      ? await container.clientAuthService.getFreshActiveClientSnapshot(
          principal.sub,
          principal.credentials_version,
          principal.authority_version,
        )
      : await container.authService.getFreshActiveAccountUserSnapshot(
          principal.sub,
          principal.credentials_version,
          principal.authority_version,
        );
  if (!result.ok) {
    next(result.error);
    return;
  }
  if (principal.principal_type === "client")
    response.locals.activeAccountClientSnapshot = result.value;
  else response.locals.activeAccountUserSnapshot = result.value;
  next();
};

export const requireClientAuthAndFreshActiveAccount: RequestHandler[] = [
  requireClientAuth,
  asyncHandler(requireClientFreshActiveAccount),
];
export const requirePrincipalAuthAndFreshActiveAccount: RequestHandler[] = [
  requireAuth,
  asyncHandler(requirePrincipalFreshActiveAccount),
];
