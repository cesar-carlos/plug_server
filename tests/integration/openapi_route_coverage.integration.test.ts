import { Router } from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";

it("documents exactly the HTTP methods and paths mounted under /api/v1", async () => {
  // Express 5 does not expose the mount prefix on a router layer. Observe
  // registration so the inventory follows the real mounts, including aliases.
  const mounts = vi.spyOn(Router.prototype, "use");
  try {
    const { createApp } = await import("../../src/app");
    const { httpRouter } = await import("../../src/presentation/http/routes");
    const response = await request(createApp()).get("/docs.json").expect(200);
    const methods = ["get", "post", "put", "patch", "delete", "options", "head", "trace"];
    const documented = Object.entries(response.body.paths as Record<string, object>).flatMap(
      ([path, item]) => methods.filter((method) => method in item).map((m) => `${m} ${path}`),
    );
    const registered: string[] = [];
    function visit(router: Router, prefix: string): void {
      for (const layer of router.stack) {
        if (layer.route) {
          const route = layer.route;
          const path = (prefix + route.path).replace(/\/$/, "").replace(/:(\w+)/g, "{$1}");
          for (const method of new Set(route.stack.map((handler) => handler.method))) {
            registered.push(`${method} ${path}`);
          }
        }
      }
      mounts.mock.calls.forEach(([path, child], index) => {
        if (mounts.mock.contexts[index] === router && typeof path === "string" && isRouter(child)) {
          visit(child, prefix + (path === "/" ? "" : path));
        }
      });
    }
    visit(httpRouter, "");
    expect(documented.sort()).toEqual(registered.sort());
  } finally {
    mounts.mockRestore();
  }
});

function isRouter(handler: unknown): handler is Router {
  return typeof handler === "function" && "stack" in handler && Array.isArray(handler.stack);
}
