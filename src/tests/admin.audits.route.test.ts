import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const resolveAdminUserFromRequestMock = vi.fn();

vi.mock("@/server/admin/guard", () => ({
  resolveAdminUserFromRequest: resolveAdminUserFromRequestMock,
}));

type DbGlobal = typeof globalThis & { sqlite?: { close?: () => void }; db?: unknown };

let tempDir = "";

function resetDbGlobals() {
  const globalForDb = globalThis as DbGlobal;
  globalForDb.sqlite?.close?.();
  delete globalForDb.sqlite;
  delete globalForDb.db;
}

describe("GET /api/admin/audits", () => {
  beforeEach(() => {
    vi.resetModules();
    resetDbGlobals();
    tempDir = mkdtempSync(path.join(tmpdir(), "astra-admin-audits-"));
    vi.stubEnv("AUTH_SQLITE_PATH", path.join(tempDir, "auth.sqlite"));
    resolveAdminUserFromRequestMock.mockResolvedValue({ id: "admin-1" });
  });

  afterEach(() => {
    resetDbGlobals();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = "";
  });

  it("非管理员请求返回 403", async () => {
    resolveAdminUserFromRequestMock.mockResolvedValueOnce(null);
    const { GET } = await import("@/app/api/admin/audits/route");

    const response = await GET(new Request("http://localhost/api/admin/audits"));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "forbidden" });
  });

  it("限制返回数量并提供完整总数及操作者信息", async () => {
    const [{ default: db }, schema, { GET }] = await Promise.all([
      import("@/server/db"),
      import("@/server/db/schema"),
      import("@/app/api/admin/audits/route"),
    ]);
    const actorCreatedAt = new Date("2026-12-01T00:00:00.000Z");

    await db.insert(schema.users).values({
      id: "actor-1",
      email: "admin@example.com",
      name: "审计管理员",
      updatedAt: actorCreatedAt,
    });

    await db.insert(schema.adminAuditLogs).values(
      Array.from({ length: 501 }, (_, index) => ({
        id: `audit-${index + 1}`,
        actorUserId: index === 0 ? "actor-1" : index === 1 ? "unknown-actor" : "actor-1",
        action: index === 0 ? "user_update" : "read",
        targetType: "user",
        targetId: `target-${index + 1}`,
        detail: index === 0 ? '{"source":"test"}' : null,
        createdAt: new Date(actorCreatedAt.getTime() + (500 - index) * 1000),
      })),
    );

    const clampedLow = await GET(new Request("http://localhost/api/admin/audits?limit=0"));
    const lowBody = await clampedLow.json();
    expect(clampedLow.status).toBe(200);
    expect(lowBody.total).toBe(501);
    expect(lowBody.items).toHaveLength(1);

    const clampedHigh = await GET(new Request("http://localhost/api/admin/audits?limit=999"));
    const body = await clampedHigh.json();
    expect(clampedHigh.status).toBe(200);
    expect(body.total).toBe(501);
    expect(body.items).toHaveLength(500);
    expect(body.items[0]).toEqual({
      id: "audit-1",
      actorUserId: "actor-1",
      action: "user_update",
      targetType: "user",
      targetId: "target-1",
      detail: '{"source":"test"}',
      createdAt: "2026-12-01T00:08:20.000Z",
      actorEmail: "admin@example.com",
      actorName: "审计管理员",
    });
    expect(body.items[1].actorEmail).toBeNull();
    expect(body.items[1].actorName).toBeNull();
  });
});
