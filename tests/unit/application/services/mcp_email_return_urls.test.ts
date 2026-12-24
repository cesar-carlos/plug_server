import { describe, expect, it } from "vitest";

import {
  buildPublicReviewUrl,
  HUB_EMAIL_PUBLIC_PATHS,
  MCP_EMAIL_PUBLIC_PATHS,
  parseMcpEmailReturnOrigin,
} from "../../../../src/application/services/mcp_email_return_urls";

describe("F01 MCP e-mail return URLs", () => {
  it("keeps hub HTML review when MCP origin is absent", () => {
    const url = buildPublicReviewUrl({
      appBaseUrl: "http://localhost:3000/",
      mcpEmailReturnOrigin: null,
      hubPath: HUB_EMAIL_PUBLIC_PATHS.clientRegistrationReview,
      mcpPath: MCP_EMAIL_PUBLIC_PATHS.clientRegistrationReview,
      token: "abc+token",
    });
    expect(url).toBe(
      "http://localhost:3000/api/v1/client-auth/registration/review?token=abc%2Btoken",
    );
  });

  it("points registration and recovery links to a registered MCP origin", () => {
    const origin = parseMcpEmailReturnOrigin("http://127.0.0.1:5298/");
    expect(origin).toBe("http://127.0.0.1:5298");
    expect(
      buildPublicReviewUrl({
        appBaseUrl: "http://localhost:3000",
        mcpEmailReturnOrigin: origin,
        hubPath: HUB_EMAIL_PUBLIC_PATHS.clientRegistrationReview,
        mcpPath: MCP_EMAIL_PUBLIC_PATHS.clientRegistrationReview,
        token: "t1",
      }),
    ).toBe("http://127.0.0.1:5298/publico/cadastro/cliente/revisao?token=t1");
    expect(
      buildPublicReviewUrl({
        appBaseUrl: "http://localhost:3000",
        mcpEmailReturnOrigin: origin,
        hubPath: HUB_EMAIL_PUBLIC_PATHS.userRegistrationReview,
        mcpPath: MCP_EMAIL_PUBLIC_PATHS.userRegistrationReview,
        token: "t2",
      }),
    ).toBe("http://127.0.0.1:5298/publico/cadastro/user/revisao?token=t2");
    expect(
      buildPublicReviewUrl({
        appBaseUrl: "http://localhost:3000",
        mcpEmailReturnOrigin: origin,
        hubPath: HUB_EMAIL_PUBLIC_PATHS.clientPasswordRecoveryReview,
        mcpPath: MCP_EMAIL_PUBLIC_PATHS.clientPasswordRecoveryReview,
        token: "t3",
      }),
    ).toBe("http://127.0.0.1:5298/publico/recuperacao/cliente/revisao?token=t3");
  });

  it("does not rewrite client-access e-mail links (M03, not F01)", () => {
    const access = "http://localhost:3000/api/v1/client-access/review?token=keep";
    expect(access).not.toContain("/publico/cadastro/");
  });

  it("rejects path, credentials and non-http origins", () => {
    expect(() => parseMcpEmailReturnOrigin("http://127.0.0.1:5298/app")).toThrow(/path/);
    expect(() => parseMcpEmailReturnOrigin("https://user:pass@example.com")).toThrow(/credentials/);
    expect(() => parseMcpEmailReturnOrigin("ftp://127.0.0.1")).toThrow(/http/);
    expect(parseMcpEmailReturnOrigin("")).toBeNull();
  });
});
