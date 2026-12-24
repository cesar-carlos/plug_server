import { parseMcpEmailReturnOrigin } from "../../shared/config/mcp_email_return_origin";

export { parseMcpEmailReturnOrigin };

/**
 * F01: e-mail de cadastro/recuperação pode apontar ao MCP só com origem
 * registrada. Sem origem, o pin continua a usar as páginas HTML do hub.
 * Pedidos de acesso ao agente (M03) não entram neste recorte.
 */

export const MCP_EMAIL_PUBLIC_PATHS = {
  userRegistrationReview: "/publico/cadastro/user/revisao",
  clientRegistrationReview: "/publico/cadastro/cliente/revisao",
  clientPasswordRecoveryReview: "/publico/recuperacao/cliente/revisao",
} as const;

export const HUB_EMAIL_PUBLIC_PATHS = {
  userRegistrationReview: "/api/v1/auth/registration/review",
  clientRegistrationReview: "/api/v1/client-auth/registration/review",
  clientPasswordRecoveryReview: "/api/v1/client-auth/password-recovery/review",
} as const;

const normalizeOrigin = (value: string): string => value.replace(/\/+$/, "");

export const buildPublicReviewUrl = (params: {
  readonly appBaseUrl: string;
  readonly mcpEmailReturnOrigin: string | null;
  readonly hubPath: string;
  readonly mcpPath: string;
  readonly token: string;
}): string => {
  const token = encodeURIComponent(params.token);
  if (params.mcpEmailReturnOrigin) {
    return `${normalizeOrigin(params.mcpEmailReturnOrigin)}${params.mcpPath}?token=${token}`;
  }
  return `${normalizeOrigin(params.appBaseUrl)}${params.hubPath}?token=${token}`;
};
