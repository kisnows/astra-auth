import { and, eq, gt, isNull, like, lt } from "drizzle-orm";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import db from "@/server/db";
import {
  adminAuditLogs, authAccounts, authSessions, authVerifications, oauthAccessTokens, oauthAuthorizationCodes, oauthRefreshGrants, users,
} from "@/server/db/schema";
import { sendMail } from "@/server/services/mail/mailer";
import { hashPassword } from "@/server/services/identity/password";
import { resolveCredentialPasswordHash, upsertCredentialPassword } from "./session";

/**
 * 中文注释：邮件找回密码与邮箱验证。
 * 令牌只在邮件里出现一次，库里只存 SHA-256；一次性消费，消费时同时作废同一用户同类的其他令牌。
 * 对外接口不区分邮箱是否存在，避免被用来探测注册邮箱。
 */

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_PER_HOUR = 5;
const IP_MAX_PER_HOUR = 10;
// 中文注释：所有来源合计每小时最多发起的匿名发信次数，保护共用的 SMTP 额度。
const GLOBAL_MAX_PER_HOUR = 60;
const IP_TRACK_LIMIT = 10_000;

type TokenKind = "password_reset" | "email_verification";

export class RateLimitedError extends Error {
  constructor() { super("rate_limited"); }
}

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function publicBaseUrl() {
  return (process.env.AUTH_PUBLIC_URL || process.env.AUTH_ISSUER || "http://localhost:4300").trim().replace(/\/+$/, "");
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

/**
 * 中文注释：同一用户同类令牌 60 秒内最多一封、每小时最多 5 封；超出时抛出 RateLimitedError。
 * 检查与写入放在同一个 IMMEDIATE 事务里，并发请求按顺序执行，不会同时通过频率检查。
 */
export async function issueToken(kind: TokenKind, userId: string, ttlMs: number, now = new Date()) {
  const identifier = `${kind}:${userId}`;
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const token = randomBytes(32).toString("base64url");
  const issued = db.transaction((tx) => {
    tx.delete(authVerifications).where(and(eq(authVerifications.identifier, identifier), lt(authVerifications.expiresAt, hourAgo))).run();
    const recent = tx.select({ createdAt: authVerifications.createdAt }).from(authVerifications)
      .where(and(eq(authVerifications.identifier, identifier), gt(authVerifications.createdAt, hourAgo))).all();
    const latest = Math.max(0, ...recent.map((row) => row.createdAt?.getTime() ?? 0));
    if (recent.length >= MAX_PER_HOUR || now.getTime() - latest < MIN_INTERVAL_MS) return false;
    tx.insert(authVerifications).values({
      id: randomUUID(), identifier, value: digest(token),
      expiresAt: new Date(now.getTime() + ttlMs), createdAt: now, updatedAt: now,
    }).run();
    return true;
  }, { behavior: "immediate" });
  if (!issued) throw new RateLimitedError();
  return token;
}

/** 中文注释：校验并消费令牌，返回用户 ID；无效、过期或已用时返回 null。 */
export async function consumeToken(kind: TokenKind, token: string, now = new Date()) {
  if (!token || token.length > 200) return null;
  const [row] = await db.select({ identifier: authVerifications.identifier }).from(authVerifications)
    .where(and(like(authVerifications.identifier, `${kind}:%`), eq(authVerifications.value, digest(token)), gt(authVerifications.expiresAt, now)))
    .limit(1);
  if (!row) return null;
  // 中文注释：按 identifier 整组删除，删除成功的那次请求才算消费成功，防止并发重复使用。
  const removed = await db.delete(authVerifications).where(eq(authVerifications.identifier, row.identifier)).returning({ id: authVerifications.id });
  if (!removed.length) return null;
  return row.identifier.slice(kind.length + 1);
}

/**
 * 中文注释：匿名发信（找回密码、注册验证）按用途和来源 IP 限流，另有全站每小时总量上限。
 * 单实例部署，内存计数即可，重启后清零。记录的来源过多时只清理过期项；仍然过多时拒绝新的来源，
 * 不会因为清空计数而放行所有人。
 */
type IpBucket = "forgot" | "signup";
const ipHits = new Map<string, number[]>();
const globalHits: number[] = [];
const HOUR_MS = 60 * 60 * 1000;
function recentHits(hits: number[], now: number) {
  return hits.filter((time) => now - time < HOUR_MS);
}
export function allowIpRequest(ip: string | null | undefined, now = Date.now(), bucket: IpBucket = "forgot") {
  const key = `${bucket}:${ip || "unknown"}`;
  const fresh = recentHits(globalHits, now);
  globalHits.splice(0, globalHits.length, ...fresh);
  if (globalHits.length >= GLOBAL_MAX_PER_HOUR) return false;
  if (!ipHits.has(key) && ipHits.size >= IP_TRACK_LIMIT) {
    for (const [k, v] of ipHits) if (!recentHits(v, now).length) ipHits.delete(k);
    if (ipHits.size >= IP_TRACK_LIMIT) return false;
  }
  const hits = recentHits(ipHits.get(key) ?? [], now);
  if (hits.length >= IP_MAX_PER_HOUR) { ipHits.set(key, hits); return false; }
  hits.push(now);
  ipHits.set(key, hits);
  globalHits.push(now);
  return true;
}
export function resetIpLimiter() { ipHits.clear(); globalHits.length = 0; }

/**
 * 中文注释：重置密码后让账号在所有地方退出：删除 Auth 会话、未用的授权码和 access token，
 * 并撤销全部 OIDC 续期授权，接入应用必须重新登录。
 */
export function signOutEverywhere(userId: string) {
  db.transaction((tx) => {
    tx.delete(authSessions).where(eq(authSessions.userId, userId)).run();
    tx.delete(oauthAuthorizationCodes).where(eq(oauthAuthorizationCodes.userId, userId)).run();
    tx.delete(oauthAccessTokens).where(eq(oauthAccessTokens.userId, userId)).run();
    tx.update(oauthRefreshGrants).set({ revokedAt: new Date() })
      .where(and(eq(oauthRefreshGrants.userId, userId), isNull(oauthRefreshGrants.revokedAt))).run();
  }, { behavior: "immediate" });
}

function layout(title: string, lines: string[], action?: { label: string; url: string }) {
  const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const html = `<div style="font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#111">
<h2 style="font-size:18px;margin:0 0 16px">${escape(title)}</h2>
${lines.map((line) => `<p style="font-size:14px;line-height:1.7;margin:0 0 12px">${escape(line)}</p>`).join("\n")}
${action ? `<p style="margin:20px 0"><a href="${escape(action.url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px">${escape(action.label)}</a></p>
<p style="font-size:12px;color:#666;word-break:break-all">如果按钮无法打开，请复制下面的地址到浏览器：<br>${escape(action.url)}</p>` : ""}
<p style="font-size:12px;color:#666;margin-top:24px">这封邮件由 Astra Auth 自动发送，请勿直接回复。</p></div>`;
  const text = [title, "", ...lines, ...(action ? ["", `${action.label}：${action.url}`] : []), "", "这封邮件由 Astra Auth 自动发送，请勿直接回复。"].join("\n");
  return { html, text };
}

async function audit(userId: string, action: string, detail: Record<string, unknown> = {}) {
  await db.insert(adminAuditLogs).values({ actorUserId: userId, action, targetType: "user", targetId: userId, detail: JSON.stringify(detail) });
}

/** 中文注释：只允许本站相对路径作为重置完成后的去向，其余一律回到登录页。 */
function safeReturnPath(raw?: string | null) {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.length > 2000) return "";
  return raw;
}

/**
 * 中文注释：申请找回密码。无论邮箱是否存在都按成功返回；只有真实、未停用的账号才会收到邮件。
 * 没有密码、只用第三方登录的账号收到提示邮件，不能借邮件给账号加上密码。
 */
export async function requestPasswordReset(input: { email: string; returnTo?: string | null }) {
  const email = normalizeEmail(input.email);
  if (email.startsWith("wx:")) return;
  const [user] = await db.select({ id: users.id, email: users.email, isDisabled: users.isDisabled, passwordHash: users.passwordHash })
    .from(users).where(eq(users.email, email)).limit(1);
  if (!user || user.isDisabled) return;
  const hasPassword = Boolean(await resolveCredentialPasswordHash({ userId: user.id, passwordHash: user.passwordHash }));
  try {
    if (!hasPassword) {
      const [external] = await db.select({ id: authAccounts.id }).from(authAccounts)
        .where(and(eq(authAccounts.userId, user.id), like(authAccounts.providerId, "external:%"))).limit(1);
      if (!external) return;
      // 中文注释：登记一条立即过期的令牌，只为让提示邮件同样受频率限制，它不能用来重置。
      await issueToken("password_reset", user.id, 0);
      const mail = layout("找回 Astra Auth 账号", [
        "我们收到了这个邮箱的找回密码申请。",
        "你的账号没有设置密码，一直通过 GitHub、Google 等第三方账号登录。请回到登录页，用原来的第三方账号登录即可。",
        "如果不是你本人操作，可以忽略这封邮件。",
      ], { label: "前往登录", url: `${publicBaseUrl()}/sign-in` });
      await sendMail({ to: user.email, subject: "找回 Astra Auth 账号", ...mail });
      return;
    }
    const token = await issueToken("password_reset", user.id, PASSWORD_RESET_TTL_MS);
    const url = new URL("/account/password-reset/by-token", publicBaseUrl());
    url.searchParams.set("token", token);
    const back = safeReturnPath(input.returnTo);
    if (back) url.searchParams.set("callbackUrl", `/sign-in?callbackUrl=${encodeURIComponent(back)}`);
    const mail = layout("重置 Astra Auth 密码", [
      "我们收到了这个邮箱的找回密码申请。点击下面的按钮设置新密码，链接 30 分钟内有效，只能使用一次。",
      "重置后，这个账号在所有设备上的登录都会退出。",
      "如果不是你本人操作，请忽略这封邮件，你的密码不会改变。",
    ], { label: "设置新密码", url: url.toString() });
    await sendMail({ to: user.email, subject: "重置 Astra Auth 密码", ...mail });
    await audit(user.id, "password_reset_requested");
  } catch (error) {
    if (error instanceof RateLimitedError) return;
    console.error("password reset mail failed", (error as Error).message);
  }
}

/** 中文注释：用邮件令牌设置新密码。成功后退出全部会话；能收到邮件说明邮箱属于本人，同时标记邮箱已验证。 */
export async function resetPasswordWithToken(token: string, newPassword: string) {
  const userId = await consumeToken("password_reset", token);
  if (!userId) return null;
  const passwordHash = await hashPassword(newPassword);
  await upsertCredentialPassword({ userId, passwordHash, mustChangePassword: false });
  await db.update(users).set({ emailVerified: true, updatedAt: new Date() }).where(eq(users.id, userId));
  signOutEverywhere(userId);
  await audit(userId, "password_reset_by_email");
  return userId;
}

/** 中文注释：给当前用户发送邮箱验证邮件。已验证返回 already_verified，频率超限返回 rate_limited。 */
export async function sendEmailVerification(userId: string): Promise<"sent" | "already_verified" | "rate_limited" | "unavailable"> {
  const [user] = await db.select({ email: users.email, emailVerified: users.emailVerified, isDisabled: users.isDisabled })
    .from(users).where(eq(users.id, userId)).limit(1);
  if (!user || user.isDisabled || user.email.startsWith("wx:")) return "unavailable";
  if (user.emailVerified) return "already_verified";
  let token: string;
  try { token = await issueToken("email_verification", userId, EMAIL_VERIFICATION_TTL_MS); }
  catch (error) { if (error instanceof RateLimitedError) return "rate_limited"; throw error; }
  const url = new URL("/verify-email", publicBaseUrl());
  url.searchParams.set("token", token);
  const mail = layout("验证你的 Astra Auth 邮箱", [
    `请确认 ${user.email} 是你的邮箱。验证后，忘记密码时可以通过这个邮箱找回。`,
    "链接 24 小时内有效，只能使用一次。如果不是你本人注册，请忽略这封邮件。",
  ], { label: "验证邮箱", url: url.toString() });
  try { await sendMail({ to: user.email, subject: "验证你的 Astra Auth 邮箱", ...mail }); }
  catch (error) { console.error("verification mail failed", (error as Error).message); return "unavailable"; }
  return "sent";
}

/** 中文注释：消费验证令牌并标记邮箱已验证。 */
export async function verifyEmailWithToken(token: string) {
  const userId = await consumeToken("email_verification", token);
  if (!userId) return null;
  await db.update(users).set({ emailVerified: true, updatedAt: new Date() }).where(eq(users.id, userId));
  await audit(userId, "email_verified");
  return userId;
}
