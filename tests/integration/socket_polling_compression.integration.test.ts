import { afterEach, expect, it } from "vitest";

import { env } from "../../src/shared/config/env";
import { createTestServer } from "../helpers/test_server";

const original = {
  socketIoHttpCompression: env.socketIoHttpCompression,
  socketIoTransports: env.socketIoTransports,
};

afterEach(() => {
  Object.assign(env, original);
});

it.each([true, false])("serves a polling handshake with compression set to %s", async (enabled) => {
  Object.assign(env, { socketIoHttpCompression: enabled, socketIoTransports: ["polling"] });
  const server = await createTestServer();
  try {
    const response = await fetch(`${server.getUrl()}/socket.io/?EIO=4&transport=polling`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBe(enabled ? "gzip" : null);
    expect(await response.text()).toMatch(/^0\{"sid":/);
  } finally {
    await server.close();
  }
});
