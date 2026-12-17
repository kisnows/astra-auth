import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, like, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import sharp from "sharp";
import db from "@/server/db";
import { adminAuditLogs, authAccounts, authVerifications as tickets, oauthClients, users } from "@/server/db/schema";
import { clientAllowsUser } from "@/server/oidc/client-access";
import { clientSupportsScopes, verifyOAuthClientSecret } from "@/server/oidc/service";
import { verifyEmailPassword } from "@/server/services/auth/session";
import { linkIdentity } from "./identity";

const application = z.object({
  appId: z.string().regex(/^wx[a-f0-9]{16}$/),
  clientId: z.string().min(1).max(256),
  name: z.string().trim().min(1).max(60),
  profileSync: z.boolean().optional(),
}).strict();
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const identity = z.string().regex(/^[a-f0-9]{64}$/);
const credentials = z.object({
  challenge: token, email: z.string().trim().email().max(254), password: z.string().min(1).max(1024),
}).strict();
const clientFields = {
  client_id: application.shape.clientId, client_secret: z.string().min(1).max(8192), appid: application.shape.appId,
};
const requestSchema = z.discriminatedUnion("action", [
  z.object({ ...clientFields, action: z.literal("update-profile"), identity, binding: z.string().uuid(),
    nickname: z.string().trim().max(32).regex(/^[^\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]*$/u).optional(),
    avatar: z.string().max(196608).optional() }).strict(),
  z.object({ ...clientFields, action: z.literal("lookup"), identity }).strict(),
  z.object({ ...clientFields, action: z.literal("redeem"), identity, proof: token }).strict(),
  z.object({ ...clientFields, action: z.literal("confirm"), identity, grant: token }).strict(),
  z.object({ ...clientFields, action: z.literal("check"), binding: z.string().uuid() }).strict(),
]);

export class MiniDenied extends Error {}
export class MiniLimited extends Error {}
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const miniNamespace = (id: string) => "external:wechat-mini:" + id;

export function miniApps() {
  const apps = application.array().parse(JSON.parse(process.env.AUTH_WECHAT_MINIS || "[]"));
  if (new Set(apps.map(a => a.appId)).size !== apps.length) throw new MiniDenied();
  return apps;
}

export function allowed(appId: string, clientId: string, userId?: string) {
  if (appId === process.env.AUTH_ASTRA_APP_ID) throw new MiniDenied();
  if (!miniApps().some(a => a.appId === appId && a.clientId === clientId)) throw new MiniDenied();
  const client = db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).get();
  if (!client || client.status !== "active" || !clientSupportsScopes(client, "openid")) throw new MiniDenied();
  if (userId) {
    const user = db.select().from(users).where(eq(users.id, userId)).get();
    if (!user || user.isDisabled || user.mustChangePassword || !clientAllowsUser(client, userId)) throw new MiniDenied();
  }
  return client;
}

type Pending = { appId: string; clientId: string; identity: string; userId?: string; credentialVersion?: string; sourceBinding?: string };
type Purpose = "challenge" | "proof" | "grant" | "voice";

// 仅保存票据摘要，按用途隔离。真实 OpenID 和密码均不写入临时记录。
export function issue(kind: Purpose, pending: Pending) {
  const value = randomBytes(32).toString("base64url");
  const now = new Date();
  db.delete(tickets).where(and(like(tickets.identifier, "mini:%"), lte(tickets.expiresAt, now))).run();
  db.insert(tickets).values({ id: digest(value), identifier: "mini:" + kind, value: JSON.stringify(pending),
    expiresAt: new Date(now.getTime() + (kind === "challenge" ? 300000 : 60000)) }).run();
  return value;
}

export function consume(kind: Purpose, value: string): Pending {
  const row = db.delete(tickets).where(and(eq(tickets.id, digest(value)), eq(tickets.identifier, "mini:" + kind),
    gt(tickets.expiresAt, new Date()))).returning().get();
  if (!row) throw new MiniDenied();
  return JSON.parse(row.value);
}

// 每次校验都必须有微信验证产生的新挑战。限制同一微信和同一账号的尝试次数。
export function limit(identityHash: string, email: string) {
  const key = "mini:attempt:" + digest(email.toLowerCase());
  db.transaction(tx => {
    tx.delete(tickets).where(and(like(tickets.identifier, "mini:attempt:%"), lte(tickets.expiresAt, new Date()))).run();
    const count = tx.select({ n: sql<number>`count(*)` }).from(tickets).where(and(
      like(tickets.identifier, "mini:attempt:%"), gt(tickets.expiresAt, new Date()),
      or(eq(tickets.identifier, key), eq(tickets.value, identityHash)))).get();
    if ((count?.n ?? 0) >= 8) throw new MiniLimited();
    tx.insert(tickets).values({ identifier: key, value: identityHash, expiresAt: new Date(Date.now() + 300000) }).run();
  }, { behavior: "immediate" });
}

// 口令变更后，旧密码签发的短期凭据不能再用于绑定。
export function credentialVersion(userId: string) {
  const user = db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId)).get();
  const legacy = db.select({ hash: authAccounts.password }).from(authAccounts)
    .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, "credential"))).get();
  const hash = user?.hash || legacy?.hash;
  if (!hash) throw new MiniDenied();
  return digest(hash);
}

export async function verifyMiniPassword(body: unknown) {
  const input = credentials.parse(body);
  const pending = consume("challenge", input.challenge);
  allowed(pending.appId, pending.clientId);
  limit(pending.identity, input.email);
  const row = db.select({ id: users.id }).from(users).where(eq(users.email, input.email.toLowerCase())).get();
  if (!row) throw new MiniDenied();
  const version = credentialVersion(row.id);
  const user = await verifyEmailPassword(input);
  if (!user || user.id !== row.id || credentialVersion(user.id) !== version) throw new MiniDenied();
  allowed(pending.appId, pending.clientId, user.id);
  return { proof: issue("proof", { ...pending, userId: user.id, credentialVersion: version }) };
}

const jpeg = /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/;

/** 只下发已规范化的头像，不转发用户设置的外部 URL。 */
export function accountAvatar(value?: string | null) {
  return value && value.length <= 65536 && jpeg.test(value) ? value : "";
}

function miniProfile(userId: string) {
  const user = db.select({ name: users.name, image: users.image }).from(users).where(eq(users.id, userId)).get();
  if (!user) throw new MiniDenied();
  return { nickname: user.name, avatar: accountAvatar(user.image) };
}

/** 仅接受有限大小的静态图片。解码后缩放、清除元数据并统一编码。 */
async function normalizeAvatar(value: string) {
  if (!value) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new MiniDenied();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value ||
      !(bytes.subarray(0, 3).toString("hex") === "ffd8ff" ||
        bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ||
        (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP")))
    throw new MiniDenied();
  try {
    const image = sharp(bytes, { limitInputPixels: 4096 * 4096, failOn: "error" });
    const meta = await image.metadata();
    if ((meta.pages ?? 1) > 1 || !["jpeg", "png", "webp"].includes(meta.format ?? "")) throw new MiniDenied();
    const encoded = await image.rotate().resize(192, 192).flatten({ background: "white" })
      .jpeg({ quality: 82 }).toBuffer();
    if (encoded.length > 48000) throw new MiniDenied();
    return "data:image/jpeg;base64," + encoded.toString("base64");
  } catch { throw new MiniDenied(); }
}

function canSync(appId: string, clientId: string) {
  return miniApps().some(a => a.appId === appId && a.clientId === clientId && a.profileSync);
}

function linkedResult(appId: string, clientId: string, sub: string, binding: string) {
  return { sub, binding, ...(canSync(appId, clientId) ? { profile: miniProfile(sub) } : {}) };
}

/** 只有登记的机密客户端可以提交已核验的微信摘要，且不能指定用户 ID。 */
export async function miniClientRequest(body: unknown) {
  const input = requestSchema.parse(body);
  const { appid: appId, client_id: clientId } = input;
  const client = await verifyOAuthClientSecret(clientId, input.client_secret);
  if (!client || client.clientSecret !== allowed(appId, clientId).clientSecret) throw new MiniDenied();
  const namespace = miniNamespace(appId);
  if (input.action === "update-profile") {
    if (!canSync(appId, clientId) || (input.avatar === undefined && input.nickname === undefined)) throw new MiniDenied();
    const match = and(eq(authAccounts.providerId, namespace), eq(authAccounts.id, input.binding),
      eq(authAccounts.accountId, input.identity));
    const binding = db.select({ userId: authAccounts.userId }).from(authAccounts).where(match).get();
    if (!binding) throw new MiniDenied();
    const sub = binding.userId;
    allowed(appId, clientId, sub);
    const image = input.avatar === undefined ? undefined : await normalizeAvatar(input.avatar);
    // 图片处理期间可能已解绑或撤权，在写事务内重新确认。
    return db.transaction(tx => {
      if (!tx.select({ id: authAccounts.id }).from(authAccounts).where(and(match, eq(authAccounts.userId, sub))).get()
          || allowed(appId, clientId, sub).clientSecret !== client.clientSecret) throw new MiniDenied();
      tx.update(users).set({ name: input.nickname, image }).where(eq(users.id, sub)).run();
      tx.insert(adminAuditLogs).values({ actorUserId: sub, action: "mini_profile_update",
        targetType: "user", targetId: sub }).run();
      return { sub, binding: input.binding, profile: miniProfile(sub) };
    }, { behavior: "immediate" });
  }
  if (input.action === "check" || input.action === "lookup") {
    const account = db.select().from(authAccounts).where(and(eq(authAccounts.providerId, namespace),
      input.action === "check" ? eq(authAccounts.id, input.binding) : eq(authAccounts.accountId, input.identity))).get();
    if (account) {
      allowed(appId, clientId, account.userId);
      return input.action === "check" ? { sub: account.userId, binding: account.id }
        : linkedResult(appId, clientId, account.userId, account.id);
    }
    if (input.action === "check") throw new MiniDenied();
    return { challenge: issue("challenge", { appId, clientId, identity: input.identity }) };
  }
  const pending = input.action === "redeem" ? consume("proof", input.proof) : consume("grant", input.grant);
  if (pending.appId !== appId || pending.clientId !== clientId || pending.identity !== input.identity || !pending.userId)
    throw new MiniDenied();
  const sub = pending.userId;
  allowed(appId, clientId, sub);
  if (pending.sourceBinding) {
    requireAstraBinding(sub, pending.sourceBinding);
  } else if (credentialVersion(sub) !== pending.credentialVersion) throw new MiniDenied();
  if (input.action === "redeem") return { sub, grant: issue("grant", pending) };
  // 业务服务已确认该 subject 的成员资格，绑定与审计复用账号中心事务。
  try { linkIdentity(sub, namespace, pending.identity); }
  catch (error) {
    if (error instanceof Error && ["identity_already_linked", "provider_already_linked", "account_unavailable"].includes(error.message))
      throw new MiniDenied();
    throw error;
  }
  const account = db.select().from(authAccounts).where(and(eq(authAccounts.providerId, namespace),
    eq(authAccounts.accountId, pending.identity), eq(authAccounts.userId, sub))).get();
  if (!account) throw new MiniDenied();
  return linkedResult(appId, clientId, sub, account.id);
}

/** 签发后的任何阶段解绑或停用，均须拒绝原凭据。 */
export function requireAstraBinding(userId: string, binding: string) {
  const id = process.env.AUTH_ASTRA_APP_ID;
  if (!id || !process.env.AUTH_ASTRA_APP_SECRET || miniApps().some(a => a.appId === id)) throw new MiniDenied();
  const row = db.select().from(authAccounts).innerJoin(users, eq(users.id, authAccounts.userId))
    .where(and(eq(authAccounts.id, binding), eq(authAccounts.providerId, miniNamespace(id)),
      eq(users.id, userId), eq(users.isDisabled, false), eq(users.mustChangePassword, false))).get();
  if (!row) throw new MiniDenied();
}
