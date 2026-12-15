import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import db from "@/server/db";
import { users, authAccounts, authVerifications as tickets, adminAuditLogs } from "@/server/db/schema";
import { verifyEmailPassword } from "@/server/services/auth/session";
import { linkIdentity } from "./identity";
import { allowed, consume, credentialVersion, issue, limit, miniApps, miniNamespace, MiniDenied, requireAstraBinding } from "./wechat-mini";
import { scanDecision } from "./astra-scan";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const code = z.string().min(1).max(512);
const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["profile", "register", "voice"]), code }).strict(),
  z.object({ action: z.literal("bind"), code, email: z.string().trim().email().max(254), password: z.string().min(1).max(1024) }).strict(),
  z.object({ action: z.enum(["describe", "approve"]), code, challenge: token, source: z.string().regex(/^wx[a-f0-9]{16}$/) }).strict(),
  z.object({ action: z.literal("voice-check"), ticket: token, secret: z.string().min(32).max(256) }).strict(),
  z.object({ action: z.literal("scan"), code, scene: z.string().regex(/^[A-Za-z0-9_-]{24}$/), decision: z.enum(["inspect","approve","deny"]) }).strict(),
]);

export function astraConfig() {
  const appid = process.env.AUTH_ASTRA_APP_ID;
  const secret = process.env.AUTH_ASTRA_APP_SECRET;
  if (!appid || !/^wx[a-f0-9]{16}$/.test(appid) || !secret || miniApps().some(a => a.appId === appid)) throw new MiniDenied();
  return { appid, secret };
}

// 不使用客户端提供的身份或不同小程序的 OpenID，微信凭据仅在服务端交换。
async function exchange(js_code: string) {
  const config = astraConfig();
  const query = new URLSearchParams({ ...config, js_code, grant_type: "authorization_code" });
  const response = await fetch("https://api.weixin.qq.com/sns/jscode2session?" + query, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new MiniDenied();
  const result = await response.json();
  if (result.errcode || typeof result.openid !== "string" || !result.openid) throw new MiniDenied();
  return { namespace: miniNamespace(config.appid), identity: hash(config.appid + ":" + result.openid) };
}

function find(namespace: string, identity: string) {
  const row = db.select({ user: users, binding: authAccounts.id }).from(authAccounts)
    .innerJoin(users, eq(users.id, authAccounts.userId))
    .where(and(eq(authAccounts.providerId, namespace), eq(authAccounts.accountId, identity))).get();
  if (row && (row.user.isDisabled || row.user.mustChangePassword)) throw new MiniDenied();
  return row;
}

// 新用户显式选择后才建号，事务中再次检查并发提交，绝不修改已有身份归属。
function register(namespace: string, identity: string) {
  return db.transaction(tx => {
    const existing = find(namespace, identity);
    if (existing) return existing;
    const id = randomUUID();
    tx.insert(users).values({ id, email: "wx:" + id, name: "微信用户", emailVerified: false }).run();
    tx.insert(authAccounts).values({ userId: id, providerId: namespace, accountId: identity }).run();
    tx.insert(adminAuditLogs).values({ actorUserId: id, action: "federation_register", targetType: "user", targetId: id }).run();
    return find(namespace, identity);
  }, { behavior: "immediate" });
}

async function bind(namespace: string, identity: string, input: { email: string; password: string }) {
  limit(identity, input.email);
  const row = db.select({ id: users.id }).from(users).where(eq(users.email, input.email.toLowerCase())).get();
  if (!row) throw new MiniDenied();
  const version = credentialVersion(row.id);
  const user = await verifyEmailPassword(input);
  if (!user || user.id !== row.id || credentialVersion(user.id) !== version) throw new MiniDenied();
  try { linkIdentity(user.id, namespace, identity); }
  catch { throw new MiniDenied(); }
  return find(namespace, identity);
}

/** 专用入口不发通用会话，语音和跨应用授权各自只能核销一次。 */
export async function astraRequest(body: unknown) {
  const input = inputSchema.parse(body);
  const voiceKey = process.env.AUTH_ASTRA_VOICE_SECRET;
  if (input.action === "voice-check") {
    if (!voiceKey || !timingSafeEqual(Buffer.from(hash(voiceKey)), Buffer.from(hash(input.secret)))) throw new MiniDenied();
    const row = consume("voice", input.ticket);
    if (!row.userId || !row.sourceBinding) throw new MiniDenied();
    requireAstraBinding(row.userId, row.sourceBinding);
    return { valid: true };
  }
  const { namespace, identity } = await exchange(input.code);
  const row = input.action === "register" ? register(namespace, identity) :
    input.action === "bind" ? await bind(namespace, identity, input) : find(namespace, identity);
  if (!row) {
    if (input.action === "profile") return { linked: false };
    throw new MiniDenied();
  }
  const userId = row.user.id;
  const sourceBinding = row.binding;
  if (input.action === "voice") {
    if (!voiceKey || voiceKey.length < 32) throw new MiniDenied();
    limit("voice:" + identity, "voice:" + userId);
    return { ticket: issue("voice", { userId, sourceBinding, appId: astraConfig().appid, clientId: "voice", identity }) };
  }
  if (input.action === "scan") return scanDecision(input.scene, input.decision, userId, sourceBinding);
  if (input.action === "describe" || input.action === "approve") {
    const challenge = db.select().from(tickets).where(and(eq(tickets.id, hash(input.challenge)),
      eq(tickets.identifier, "mini:challenge"), gt(tickets.expiresAt, new Date()))).get();
    if (!challenge) throw new MiniDenied();
    const pending = JSON.parse(challenge.value);
    if (pending.appId !== input.source) throw new MiniDenied();
    allowed(pending.appId, pending.clientId, userId);
    if (input.action === "describe") return { name: miniApps().find(a => a.appId === input.source)!.name };
    const grant = consume("challenge", input.challenge);
    return { proof: issue("proof", { ...grant, userId, sourceBinding }) };
  }
  return { linked: true, name: row.user.name || "我的账号", space: hash("notes:" + userId) };
}
