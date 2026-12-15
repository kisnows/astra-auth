import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";

const appid = "wx" + "0".repeat(16);
const identity = "a".repeat(64);
const email = "member@example.com";
const password = randomBytes(15).toString("hex");
let client: { client_id: string; client_secret: string; appid: string };
let sub: string;
const loadRoute = () => import("@/app/api/wechat-mini/route");
const loadDb = () => import("@/server/db");
let route: Awaited<ReturnType<typeof loadRoute>>;
let orm: Awaited<ReturnType<typeof loadDb>>;

function send(input: Record<string, string>, native = false) {
  return route.POST(new Request("https://auth.example.com/api/wechat-mini", {
    method: "POST", headers: { "content-type": native ? "application/json" : "application/x-www-form-urlencoded" },
    body: native ? JSON.stringify(input) : new URLSearchParams({ ...client, ...input }),
  }));
}
async function ok(input: Record<string, string>, native = false) {
  const r = await send(input, native);
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(r.headers.has("set-cookie")).toBe(false);
  return r.json();
}
async function challenge() { return (await ok({ action: "lookup", identity })).challenge; }
async function proof() { return (await ok({ email, password, challenge: await challenge() }, true)).proof; }
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("AUTH_SQLITE_PATH", ":memory:");
  vi.stubEnv("AUTH_UPSTREAM_PROVIDERS_FILE", "");
  route = await loadRoute();
  orm = await loadDb();
  const auth = await import("@/server/services/auth/session");
  const oauth = await import("@/server/oidc/service");
  sub = (await auth.createUserWithPassword({ email, password })).id;
  const c = await oauth.createOAuthClient({ actorUserId: sub, appName: "Example", scopes: "openid",
    trusted: true, redirectUris: ["https://example.com/callback"], allowedUserIds: [sub] });
  client = { client_id: c.client.clientId, client_secret: c.clientSecret, appid };
  vi.stubEnv("AUTH_WECHAT_MINIS", JSON.stringify([{ appId: appid, clientId: client.client_id, name: "示例" }]));
});
afterEach(() => {
  const g = globalThis as typeof globalThis & { sqlite?: { close(): void }; db?: unknown };
  g.sqlite?.close(); delete g.sqlite; delete g.db;
  vi.unstubAllEnvs();
});

describe("微信小程序统一绑定", () => {
  it("绑定只消费一次，拒绝伪造 subject，账号中心解除后原会话立即失效", async () => {
    const first = await challenge();
    expect((await send({ email, password, challenge: first, sub }, true)).status).toBe(403);
    const { proof } = await ok({ email, password, challenge: first }, true);
    expect((await send({ email, password, challenge: first }, true)).status).toBe(403);
    const redeemed = await ok({ action: "redeem", identity, proof });
    expect(redeemed.sub).toBe(sub);
    expect((await send({ action: "redeem", identity, proof })).status).toBe(403);
    expect(orm.db.select().from(orm.schema.authAccounts).all().filter(a => a.accountId === identity)).toHaveLength(0);
    const confirm = { action: "confirm", identity, grant: redeemed.grant };
    const linked = await ok(confirm);
    expect(linked.sub).toBe(sub);
    expect((await send(confirm)).status).toBe(403);
    expect(await ok({ action: "lookup", identity })).toEqual(linked);
    const check = { action: "check", binding: linked.binding };
    expect(await ok(check)).toEqual(linked);
    const { getAccountOverview } = await import("@/server/federation/overview");
    const account = await getAccountOverview({ id: sub, name: null, email });
    expect(account.connections[0]).toMatchObject({ name: "微信小程序 · 示例", providerId: null, mini: true });
    expect(JSON.stringify(account)).not.toContain(identity);
    const { users, oauthClients } = orm.schema;
    orm.db.update(users).set({ isDisabled: true }).where(eq(users.id, sub)).run();
    expect((await send(check)).status).toBe(403);
    orm.db.update(users).set({ isDisabled: false }).where(eq(users.id, sub)).run();
    orm.db.update(oauthClients).set({ allowedUserIds: "[]" }).run();
    expect((await send(check)).status).toBe(403);
    orm.db.update(oauthClients).set({ allowedUserIds: null }).run();
    const { unlinkIdentity } = await import("@/server/federation/identity");
    unlinkIdentity(sub, linked.binding);
    expect((await send(check)).status).toBe(403);
    expect(await challenge()).toHaveLength(43);
  }, 15000);

  it("校验客户端、AppID、微信身份、密码有效期和凭证归属", async () => {
    const lookup = { action: "lookup", identity };
    expect((await send({ ...lookup, client_secret: "wrong" })).status).toBe(403);
    expect((await send({ ...lookup, appid: "wx" + "1".repeat(16) })).status).toBe(403);
    expect((await send({ email, password: "incorrect", challenge: await challenge() }, true)).status).toBe(403);
    const wrong = await proof();
    expect((await send({ action: "redeem", identity: "b".repeat(64), proof: wrong })).status).toBe(403);
    const expired = await proof();
    orm.db.update(orm.schema.authVerifications).set({ expiresAt: new Date(0) }).run();
    expect((await send({ action: "redeem", identity, proof: expired })).status).toBe(403);
    const previous = await proof();
    orm.db.update(orm.schema.users).set({ passwordHash: "changed" }).run();
    expect((await send({ action: "redeem", identity, proof: previous })).status).toBe(403);
  }, 15000);

  it("限制同一个微信反复验证密码", async () => {
    for (let i = 0; i < 9; i++) {
      const r = await send({ email: `unknown${i}@example.com`, password, challenge: await challenge() }, true);
      expect(r.status).toBe(i < 8 ? 403 : 429);
    }
  });
});
