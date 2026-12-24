import express from "express";
import compression from "compression";
import request from "supertest";
import { describe, expect, it } from "vitest";
import {
  buildWeakETag,
  createSnapshotSender,
  sendIfNoneMatch,
  sendJsonWithWeakETag,
} from "../../../../../src/presentation/http/helpers/weak_etag";

const payload = { text: "ação 漢字 <&>".repeat(500), omitted: undefined, nested: { value: 2 } };
const create = (custom?: { readonly key: string; readonly value: unknown }): express.Express => {
  const app = express();
  app.set("etag", false);
  if (custom) app.set(custom.key, custom.value);
  app.use(
    compression({
      filter: (req, res) =>
        req.headers["x-no-compression"] ? false : compression.filter(req, res),
    }),
  );
  app.use((req, res, next) => {
    if (req.headers.authorization !== "test") {
      res.status(403).json({ error: "denied" });
      return;
    }
    next();
  });
  app.get("/old", (req, res) => {
    if (!sendIfNoneMatch(req, res, buildWeakETag(payload))) res.status(200).json(payload);
  });
  app.get("/new", (req, res) => sendJsonWithWeakETag(req, res, payload));
  const send = createSnapshotSender((value: typeof payload) => value);
  app.get("/snapshot", (req, res) => send(req, res, payload));
  return app;
};

describe("JSON ETag serialization compatibility", () => {
  it("reuses UTF-8 bytes across GETs only for the same snapshot and honors custom JSON settings", async () => {
    const app = express();
    const send = createSnapshotSender((value: typeof payload) => value);
    const bodies: unknown[] = [];
    app.get("/", (req, res) => {
      const original = res.send.bind(res);
      res.send = (body: unknown) => {
        bodies.push(body);
        return original(body);
      };
      send(req, res, payload);
    });
    const first = await request(app).get("/").expect(200);
    const second = await request(app).get("/").expect(200);
    expect(first.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(first.headers["content-length"]).toBe(
      String(Buffer.byteLength(JSON.stringify(payload))),
    );
    expect(second.text).toBe(JSON.stringify(payload));
    expect(Buffer.isBuffer(bodies[0])).toBe(true);
    expect(bodies[1]).toBe(bodies[0]);
    app.set("json spaces", 2);
    const custom = await request(app).get("/").expect(200);
    expect(custom.text).toBe(JSON.stringify(payload, null, 2));
  });

  it("should include ETag on 304 responses and honor Express freshness semantics", async () => {
    const app = create();
    const etag = buildWeakETag(payload);
    for (const method of ["get", "head"] as const) {
      for (const header of [etag, `W/"other", ${etag}`, "*"]) {
        const response = await request(app)
          [method]("/new")
          .set("Authorization", "test")
          .set("If-None-Match", header);
        expect(response.status).toBe(304);
        expect(response.headers.etag).toBe(etag);
      }
    }
    const response = await request(app)
      .get("/new")
      .set("Authorization", "test")
      .set("If-None-Match", etag)
      .set("Cache-Control", "no-cache");
    expect(response.status).toBe(200);
  });

  for (const custom of [
    undefined,
    { key: "json spaces", value: 2 },
    { key: "json escape", value: true },
    {
      key: "json replacer",
      value: (key: string, value: unknown) => (key === "nested" ? undefined : value),
    },
  ]) {
    it.each(["/new", "/snapshot"])(
      `preserves bytes and headers at %s for ${custom?.key ?? "default settings"}, gzip, opt-out and HEAD`,
      async (path) => {
        const app = create(custom);
        for (const compress of [false, true]) {
          for (const verb of ["get", "head"] as const) {
            const call = (path: string): request.Test =>
              request(app)
                [verb](path)
                .set("Authorization", "test")
                .set("Accept-Encoding", "gzip")
                .set("x-no-compression", compress ? "" : "1");
            const before = await call("/old"),
              after = await call(path);
            expect(after.status).toBe(before.status);
            expect(after.text).toBe(before.text);
            for (const key of [
              "etag",
              "content-type",
              "content-length",
              "content-encoding",
              "vary",
            ])
              expect(after.headers[key], key).toEqual(before.headers[key]);
          }
        }
        for (const header of [
          buildWeakETag(payload),
          'W/"different"',
          `W/"different", ${buildWeakETag(payload)}`,
          "*",
        ]) {
          const before = await request(app)
            .get("/old")
            .set("Authorization", "test")
            .set("If-None-Match", header);
          const after = await request(app)
            .get(path)
            .set("Authorization", "test")
            .set("If-None-Match", header);
          expect(after.status).toBe(before.status);
          expect(after.text).toBe(before.text);
          expect(after.headers.etag).toEqual(before.headers.etag);
        }
        expect(
          (await request(app).get(path).set("If-None-Match", buildWeakETag(payload))).status,
        ).toBe(403);
      },
    );
  }
});
