import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type DbGlobal = typeof globalThis & { sqlite?: { close?: () => void }; db?: unknown };

let tempDir = "";
let outbox = "";

function resetDbGlobals() {
  const globalForDb = globalThis as DbGlobal;
  globalForDb.sqlite?.close?.();
  delete globalForDb.sqlite;
  delete globalForDb.db;
}

async function load() {
  const [{ default: db }, schema, session, recovery, password] = await Promise.all([
    import("@/server/db"),
    import("@/server/db/schema"),
    import("@/server/services/auth/session"),
    import("@/server/services/auth/recovery"),
    import("@/server/services/identity/password"),
  ]);
  recovery.resetIpLimiter();
  return { db, schema, session, recovery, password };
}

function mails(): { to: string; subject: string; text: string }[] {
  try {
    return readdirSync(outbox).sort().map((name) => JSON.parse(readFileSync(path.join(outbox, name), "utf8")));
  } catch { return []; }
}

function linkToken(text: string) {
  const match = text.match(/https?:\/\/\S+[?&]token=([A-Za-z0-9_-]+)/);
  return match?.[1] ?? "";
}

async function waitForMails(count: number) {
  for (let i = 0; i < 50 && mails().length < count; i++) await new Promise((r) => setTimeout(r, 20));
  return mails();
}

describe("邮件找回密码与邮箱验证", () => {
  beforeEach(() => {
    vi.resetModules();
    resetDbGlobals();
    tempDir = mkdtempSync(path.join(tmpdir(), "astra-recovery-"));
    outbox = path.join(tempDir, "outbox");
    vi.stubEnv("AUTH_SQLITE_PATH", path.join(tempDir, "auth.sqlite"));
    vi.stubEnv("AUTH_MAIL_OUTBOX_DIR", outbox);
    vi.stubEnv("AUTH_PUBLIC_URL", "https://auth.example.test");
  });

  afterEach(() => {
    resetDbGlobals();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = "";
  });

  it("找回密码：邮件链接只能用一次，重置后旧会话失效、邮箱标记为已验证，库里不存明文令牌", async () => {
    const { db, schema, session, recovery, password } = await load();
    const user = await session.createUserWithPassword({ email: "member@example.com", password: "old-password" });
    await session.createSession({ userId: user.id });

    await recovery.requestPasswordReset({ email: "MEMBER@example.com", returnTo: "/oauth2/authorize?client_id=fam" });
    const [mail] = mails();
    expect(mail.to).toBe("member@example.com");
    expect(mail.text).toContain("https://auth.example.test/account/password-reset/by-token?token=");
    expect(mail.text).toContain(encodeURIComponent(`/sign-in?callbackUrl=${encodeURIComponent("/oauth2/authorize?client_id=fam")}`));
    const token = linkToken(mail.text);
    const stored = await db.select().from(schema.authVerifications);
    expect(stored).toHaveLength(1);
    expect(stored[0].value).not.toBe(token);

    expect(await recovery.resetPasswordWithToken(token, "brand-new-password")).toBe(user.id);
    expect(await recovery.resetPasswordWithToken(token, "another-password")).toBeNull();

    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(row.emailVerified).toBe(true);
    await expect(password.verifyPassword("brand-new-password", row.passwordHash ?? "")).resolves.toBe(true);
    expect(await db.select().from(schema.authSessions).where(eq(schema.authSessions.userId, user.id))).toHaveLength(0);
    expect(await session.verifyEmailPassword({ email: "member@example.com", password: "brand-new-password" })).not.toBeNull();
  });

  it("找回密码：不存在、已停用的邮箱不发信；同一账号 60 秒内只发一封", async () => {
    const { db, schema, session, recovery } = await load();
    await recovery.requestPasswordReset({ email: "nobody@example.com" });
    const disabled = await session.createUserWithPassword({ email: "off@example.com", password: "old-password" });
    await db.update(schema.users).set({ isDisabled: true }).where(eq(schema.users.id, disabled.id));
    await recovery.requestPasswordReset({ email: "off@example.com" });
    expect(mails()).toHaveLength(0);

    await session.createUserWithPassword({ email: "busy@example.com", password: "old-password" });
    await recovery.requestPasswordReset({ email: "busy@example.com" });
    await recovery.requestPasswordReset({ email: "busy@example.com" });
    expect(mails()).toHaveLength(1);
  });

  it("过期令牌不能重置密码", async () => {
    const { session, recovery } = await load();
    const user = await session.createUserWithPassword({ email: "late@example.com", password: "old-password" });
    const past = new Date(Date.now() - recovery.PASSWORD_RESET_TTL_MS - 60_000);
    const token = await recovery.issueToken("password_reset", user.id, recovery.PASSWORD_RESET_TTL_MS, past);
    expect(await recovery.resetPasswordWithToken(token, "brand-new-password")).toBeNull();
  });

  it("只用第三方登录的账号收到提示邮件，不能借邮件设置密码", async () => {
    const { db, schema, recovery } = await load();
    const now = new Date();
    await db.insert(schema.users).values({ id: "social-1", email: "social@example.com", name: "", emailVerified: true, createdAt: now, updatedAt: now });
    await db.insert(schema.authAccounts).values({ id: "acc-1", providerId: "external:github:abc", accountId: "42", userId: "social-1", createdAt: now, updatedAt: now });
    await recovery.requestPasswordReset({ email: "social@example.com" });
    const [mail] = mails();
    expect(mail.text).toContain("第三方账号登录");
    expect(mail.text).not.toContain("token=");
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, "social-1"));
    expect(row.passwordHash).toBeNull();
  });

  it("邮箱验证：发送、确认一次有效，已验证后不再发信", async () => {
    const { db, schema, session, recovery } = await load();
    const user = await session.createUserWithPassword({ email: "verify@example.com", password: "old-password" });
    expect(await recovery.sendEmailVerification(user.id)).toBe("sent");
    expect(await recovery.sendEmailVerification(user.id)).toBe("rate_limited");
    const token = linkToken(mails()[0].text);
    expect(mails()[0].text).toContain("https://auth.example.test/verify-email?token=");
    expect(await recovery.verifyEmailWithToken(token)).toBe(user.id);
    expect(await recovery.verifyEmailWithToken(token)).toBeNull();
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect(row.emailVerified).toBe(true);
    expect(await recovery.sendEmailVerification(user.id)).toBe("already_verified");
  });

  it("接口：找回密码对存在与不存在的邮箱返回相同结果，按 IP 限流；注册后自动发送验证邮件", async () => {
    const { session } = await load();
    await session.createUserWithPassword({ email: "known@example.com", password: "old-password" });
    const route = await import("@/app/api/auth/[...path]/route");
    const call = (pathParts: string[], body: unknown, ip = "203.0.113.9") => route.POST(
      new NextRequest(`https://auth.example.test/api/auth/${pathParts.join("/")}`, {
        method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ path: pathParts }) },
    );

    const known = await call(["password", "forgot"], { email: "known@example.com" });
    const unknown = await call(["password", "forgot"], { email: "unknown@example.com" });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
    expect((await waitForMails(1)).map((mail) => mail.to)).toEqual(["known@example.com"]);

    for (let i = 0; i < 8; i++) await call(["password", "forgot"], { email: `x${i}@example.com` });
    expect((await call(["password", "forgot"], { email: "known@example.com" })).status).toBe(429);
    expect((await call(["password", "forgot"], { email: "known@example.com" }, "198.51.100.7")).status).toBe(200);

    const signUp = await call(["sign-up", "email"], { email: "fresh@example.com", password: "fresh-password" });
    expect(signUp.status).toBe(201);
    const sent = await waitForMails(2);
    expect(sent.some((mail) => mail.to === "fresh@example.com" && mail.text.includes("/verify-email?token="))).toBe(true);
  });

  it("接口：凭令牌重置同时接受邮件令牌", async () => {
    const { session, recovery } = await load();
    const user = await session.createUserWithPassword({ email: "route@example.com", password: "old-password" });
    const token = await recovery.issueToken("password_reset", user.id, recovery.PASSWORD_RESET_TTL_MS);
    const route = await import("@/app/api/account/password/reset-by-token/route");
    const post = (value: string) => route.POST(new Request("https://auth.example.test/api/account/password/reset-by-token", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: value, newPassword: "route-password" }),
    }));
    expect((await post(token)).status).toBe(200);
    expect((await post(token)).status).toBe(400);
  });

  it("邮件重置会撤销 OIDC 续期授权、access token 和未用授权码", async () => {
    const { db, schema, session, recovery } = await load();
    const user = await session.createUserWithPassword({ email: "grant@example.com", password: "old-password" });
    const future = new Date(Date.now() + 3600_000);
    await db.insert(schema.oauthRefreshGrants).values({ id: "g1", clientId: "c1", userId: user.id, scope: "openid", clientSecretHash: "h", expiresAt: future });
    await db.insert(schema.oauthAccessTokens).values({ token: "at1", grantId: "g1", clientId: "c1", userId: user.id, scope: "openid", expiresAt: future });
    await db.insert(schema.oauthAuthorizationCodes).values({ code: "code1", clientId: "c1", userId: user.id, redirectUri: "https://app.example/cb", scope: "openid", expiresAt: future });
    const token = await recovery.issueToken("password_reset", user.id, recovery.PASSWORD_RESET_TTL_MS);
    expect(await recovery.resetPasswordWithToken(token, "brand-new-password")).toBe(user.id);
    const [grant] = await db.select().from(schema.oauthRefreshGrants);
    expect(grant.revokedAt).toBeInstanceOf(Date);
    expect(await db.select().from(schema.oauthAccessTokens)).toHaveLength(0);
    expect(await db.select().from(schema.oauthAuthorizationCodes)).toHaveLength(0);
  });

  it("并发申请同一账号只签发一个令牌", async () => {
    const { session, recovery } = await load();
    const user = await session.createUserWithPassword({ email: "race@example.com", password: "old-password" });
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => recovery.issueToken("password_reset", user.id, recovery.PASSWORD_RESET_TTL_MS)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("来源 IP 限流：记录满时不会清空放行；全站有每小时总量上限；注册与找回分开计数", async () => {
    const { recovery } = await load();
    const now = Date.now();
    for (let i = 0; i < 10; i++) expect(recovery.allowIpRequest("198.51.100.1", now)).toBe(true);
    expect(recovery.allowIpRequest("198.51.100.1", now)).toBe(false);
    expect(recovery.allowIpRequest("198.51.100.1", now, "signup")).toBe(true);
    for (let i = 0; i < 49; i++) recovery.allowIpRequest(`203.0.113.${i}`, now);
    expect(recovery.allowIpRequest("192.0.2.200", now)).toBe(false);
    expect(recovery.allowIpRequest("198.51.100.1", now)).toBe(false);
    expect(recovery.allowIpRequest("192.0.2.200", now + 60 * 60 * 1000 + 1)).toBe(true);
  });

  it("未配置发信时，找回接口明确返回不可用", async () => {
    vi.stubEnv("AUTH_MAIL_OUTBOX_DIR", "");
    await load();
    const route = await import("@/app/api/auth/[...path]/route");
    const response = await route.POST(
      new NextRequest("https://auth.example.test/api/auth/password/forgot", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@example.com" }),
      }),
      { params: Promise.resolve({ path: ["password", "forgot"] }) },
    );
    expect(response.status).toBe(503);
  });
});
