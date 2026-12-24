import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { listAgents } from "../../../../../src/presentation/http/controllers/agent_catalog.controller";
import { container } from "../../../../../src/shared/di/container";
import * as serializer from "../../../../../src/presentation/http/serializers/agent_catalog.serializer";
import type { Agent } from "../../../../../src/domain/entities/agent.entity";

vi.mock("../../../../../src/shared/di/container", () => ({
  container: { agentCatalogService: { listVisiblePage: vi.fn() } },
}));

describe("catalog response reuse", () => {
  it("serializes each authorized page once and rechecks scope and generation before 304", async () => {
    const app = express();
    const read = vi.mocked(container.agentCatalogService.listVisiblePage);
    const convert = vi.spyOn(serializer, "toAgentCatalogDto");
    const agent = {
      agentId: "a",
      name: "José",
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as Agent;
    const page = { items: [agent], total: 1, page: 1, pageSize: 20 };
    read
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce(page)
      .mockResolvedValueOnce({ ...page, items: [], total: 0 });
    app.get(
      "/",
      (req, res, next) => {
        res.locals.authUser = { sub: "owner", role: "admin" };
        res.locals.activeAccountUserSnapshot = { role: "user" };
        res.locals.validated = { query: req.query };
        next();
      },
      listAgents,
    );
    try {
      const first = await request(app).get("/").expect(200);
      expect(first.body.agents[0].name).toBe("José");
      const tag = first.headers.etag!;
      await request(app).get("/").set("If-None-Match", tag).expect(304);
      await request(app).get("/?scope=global").set("If-None-Match", tag).expect(403);
      const changed = await request(app).get("/").set("If-None-Match", tag).expect(200);
      expect(changed.body.agents).toEqual([]);
      expect(changed.headers.etag).not.toBe(tag);
      expect(read).toHaveBeenCalledTimes(3);
      expect(convert).toHaveBeenCalledTimes(1);
    } finally {
      convert.mockRestore();
      read.mockReset();
    }
  });
});
