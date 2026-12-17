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

  it("仅开通的客户端可同步本人资料，重新登录读取，拒绝错绑、伪造图片和撤权", async () => {
    const grant = (await ok({ action: "redeem", identity, proof: await proof() })).grant;
    const linked = await ok({ action: "confirm", identity, grant });
    const req = { action: "update-profile", binding: linked.binding, identity, nickname: "星星" };
    expect((await send(req)).status).toBe(403);
    vi.stubEnv("AUTH_WECHAT_MINIS", JSON.stringify([{ appId: appid, clientId: client.client_id, name: "示例", profileSync: true }]));
    expect((await send({ ...req, identity: "b".repeat(64) })).status).toBe(403);
    expect((await send({ ...req, sub })).status).toBe(403);
    expect((await send({ ...req, avatar: "https://example.com" })).status).toBe(403);
    expect((await send({ ...req, avatar: "/9j/AAAA" })).status).toBe(403);
    const sharp = (await import("sharp")).default;
    const avatar = (await sharp({ create: { width: 100, height: 90, channels: 3, background: "green" } })
      .png().toBuffer()).toString("base64");
    const { profile } = await ok({ ...req, avatar });
    expect(profile.nickname).toBe("星星");
    expect(profile.avatar).toMatch(/^data:image\/jpeg;base64,/);
    expect((await ok({ action: "lookup", identity })).profile).toEqual(profile);
    expect(await ok({ action: "check", binding: linked.binding })).toEqual(linked);
    expect((await ok({ ...req, nickname: "新名字" })).profile.avatar).toBe(profile.avatar);
    expect((await ok({ ...req, avatar: "" })).profile.avatar).toBe("");
    orm.db.update(orm.schema.oauthClients).set({ allowedUserIds: "[]" }).run();
    expect((await send(req)).status).toBe(403);
  }, 20000);

  it("限制同一个微信反复验证密码", async () => {
    for (let i = 0; i < 9; i++) {
      const r = await send({ email: `unknown${i}@example.com`, password, challenge: await challenge() }, true);
      expect(r.status).toBe(i < 8 ? 403 : 429);
    }
  });
});

describe("Astra 独立小程序", () => {
  const astra = "wx" + "9".repeat(16);
  const secret = randomBytes(32).toString("hex");
  const native = (action: string, data = {}) => ({ action, code: randomBytes(12).toString("hex"), ...data });
  beforeEach(() => {
    vi.stubEnv("AUTH_ASTRA_APP_ID", astra);
    vi.stubEnv("AUTH_ASTRA_APP_SECRET", secret);
    vi.stubEnv("AUTH_ASTRA_VOICE_SECRET", secret);
    vi.stubEnv("AUTH_ASTRA_WEB_LOGIN", "1");
    vi.stubEnv("AUTH_PUBLIC_URL", "https://auth.example.com");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("stable_token")) return Response.json({ access_token: "example" });
      if (url.includes("getwxacodeunlimit")) return new Response("sample", { headers: { "content-type": "image/png" } });
      return Response.json({ openid: "synthetic", unionid: "ignored" });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("注册幂等、不凭昵称合并、不绕过业务白名单，一次性转写凭据", async () => {
    expect(await ok(native("profile"), true)).toEqual({ linked: false });
    expect((await send(native("register", { sub }), true)).status).toBe(403);
    const first = await ok(native("register"), true);
    expect(first.linked).toBe(true);
    expect(await ok(native("register"), true)).toEqual(first);
    const list = orm.db.select().from(orm.schema.users).all();
    expect(list).toHaveLength(2);
    expect(list.find(u => u.id !== sub)).toMatchObject({ emailVerified: false, passwordHash: null });
    expect((await send(native("approve", { source: appid, challenge: await challenge() }), true)).status).toBe(403);
    expect((await send(native("bind", { email, password }), true)).status).toBe(403);
    const { ticket } = await ok(native("voice"), true);
    const check = { action: "voice-check", ticket, secret };
    expect((await send({ ...check, secret: "0".repeat(64) }, true)).status).toBe(403);
    expect(await ok(check, true)).toEqual({ valid: true });
    expect((await send(check, true)).status).toBe(403);
    vi.stubEnv("AUTH_ASTRA_APP_ID", appid);
    expect((await send(native("profile"), true)).status).toBe(403);
    vi.stubEnv("AUTH_ASTRA_APP_ID", "");
    expect((await send(native("register"), true)).status).toBe(403);
  }, 15000);

  it("原账号绑定与跨程序授权，来源校验、撤销、一次性核销", async () => {
    expect((await send(native("bind", { email, password: "bad" }), true)).status).toBe(403);
    await ok(native("bind", { email, password }), true);
    const request = { source: appid, challenge: await challenge() };
    expect(await ok(native("describe", request), true)).toEqual({ name: "示例" });
    expect((await send(native("approve", { ...request, source: astra }), true)).status).toBe(403);
    const { proof } = await ok(native("approve", request), true);
    expect((await send(native("approve", request), true)).status).toBe(403);
    const result = await ok({ action: "redeem", identity, proof });
    expect(result.sub).toBe(sub);
    const confirmed = await ok({ action: "confirm", identity, grant: result.grant });
    expect(await ok({ action: "lookup", identity })).toEqual(confirmed);
    const next = await ok(native("approve", { source: appid, challenge: (await ok({ action: "lookup", identity: "b".repeat(64) })).challenge }), true);
    orm.db.delete(orm.schema.authAccounts).where(eq(orm.schema.authAccounts.providerId, "external:wechat-mini:" + astra)).run();
    expect((await send({ action: "redeem", identity: "b".repeat(64), proof: next.proof })).status).toBe(403);
  }, 15000);

  it("不对微信专用账号强制改密，已有凭证按会话身份复核", async () => {
    await ok(native("register"), true);
    const u = orm.db.select().from(orm.schema.users).all().find(row => row.id !== sub)!;
    const auth = await import("@/server/services/auth/session");
    const { POST } = await import("@/app/api/admin/users/[userId]/reset-password/route");
    const { reauthenticate } = await import("@/server/federation/http");
    const { hashPassword } = await import("@/server/services/identity/password");
    vi.stubEnv("AUTH_ADMIN_ALLOWLIST", sub);
    vi.stubEnv("AUTH_COOKIE_PREFIX", "fixture");
    const request = async (userId: string) => new Request("https://auth.example.com/", {
      method: "POST", headers: { cookie: "fixture.session_token=" + (await auth.createSession({ userId })).token },
      body: JSON.stringify({ newPassword: password }),
    });
    expect((await POST(await request(sub), { params: Promise.resolve({ userId: u.id }) })).status).toBe(409);
    expect((await ok(native("profile"), true)).linked).toBe(true);
    await auth.upsertCredentialPassword({ userId: u.id, passwordHash: await hashPassword(password), mustChangePassword: false });
    const req = await request(u.id);
    expect((await reauthenticate(req, password)).id).toBe(u.id);
    await expect(reauthenticate(req, "wrong")).rejects.toThrow();
  }, 15000);

  it("制码失败释放待扫码名额，按来源限速，取消不覆盖新扫码 Cookie", async () => {
    const { POST } = await import("@/app/api/astra-scan/route");
    const { NextRequest } = await import("next/server");
    const origin = "https://auth.example.com";
    const web = (body: object, cookie = "", ip = "192.0.2.1") => POST(new NextRequest(origin + "/api/astra-scan", {
      method: "POST", headers: { origin, "content-type": "application/json", cookie, "x-real-ip": ip }, body: JSON.stringify(body),
    }));
    const start = { action: "start", callback: "/account" };
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    expect((await web(start)).status).toBe(403);
    expect(orm.db.select().from(orm.schema.authVerifications).all().filter(t => t.identifier === "mini:browser")).toHaveLength(0);
    const first = await web(start);
    const cookie = first.headers.get("set-cookie")!.split(";")[0];
    const { scene } = await first.json();
    const cancelled = await web({ action: "cancel", scene }, cookie);
    expect(cancelled.status).toBe(200);
    expect(cancelled.headers.has("set-cookie")).toBe(false);
    for (let i = 0; i < 6; i++) expect((await web(start)).status).toBe(200);
    expect((await web(start)).status).toBe(429);
    expect((await web(start, "", "192.0.2.2")).status).toBe(200);
  });

  it("扫码仅原浏览器可领取，拒绝重放、过期、跨站和取消后的请求", async () => {
    const { POST } = await import("@/app/api/astra-scan/route");
    const { NextRequest } = await import("next/server");
    const origin = "https://auth.example.com";
    const web = (body: object, cookie = "", from = origin) => POST(new NextRequest(origin + "/api/astra-scan", {
      method: "POST", headers: { origin: from, "content-type": "application/json", cookie }, body: JSON.stringify(body),
    }));
    await ok(native("register"), true);
    const start = { action: "start", callback: "/account" };
    expect((await web(start, "", "https://evil.example")).status).toBe(403);
    const r = await web(start);
    const cookie = r.headers.get("set-cookie")!.split(";")[0];
    const { scene, match } = await r.json();
    expect(scene).toHaveLength(24);
    const poll = { action: "poll", scene };
    expect((await web(poll, cookie)).headers.has("set-cookie")).toBe(false);
    expect((await ok(native("scan", { scene, decision: "inspect" }), true)).match).toEqual(match);
    await ok(native("scan", { scene, decision: "approve" }), true);
    expect((await web(poll)).status).toBe(403);
    expect((await web(poll, cookie)).headers.get("set-cookie")).toContain("HttpOnly");
    expect(orm.db.select().from(orm.schema.authSessions).all()).toHaveLength(1);
    expect((await web(poll, cookie)).status).toBe(403);
    for (const cancel of [true, false]) {
      const next = (await (await web(start)).json()).scene;
      if (cancel) await ok(native("scan", { scene: next, decision: "deny" }), true);
      else orm.db.update(orm.schema.authVerifications).set({ expiresAt: new Date(0) }).run();
      expect((await send(native("scan", { scene: next, decision: "approve" }), true)).status).toBe(403);
    }
  });
});
