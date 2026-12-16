import { createHash, randomBytes, randomInt } from "node:crypto";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import db from "@/server/db";
import { authVerifications as tickets } from "@/server/db/schema";
import { limit, MiniDenied, MiniLimited, requireAstraBinding } from "./wechat-mini";
import { resolveLoginApplication } from "@/server/oidc/login-application";

const kind = "mini:browser";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
type Scan = { browser: string; name: string; device: string; match: string; userId?: string; binding?: string };
function enabled() {
  if (process.env.AUTH_ASTRA_WEB_LOGIN !== "1") throw new MiniDenied();
}

// 使用稳定版 access_token，不在浏览器或二维码中暴露应用密钥、会话凭据。
async function image(config: { appid: string; secret: string }, scene: string) {
  const post = (url: string, body: object) => fetch("https://api.weixin.qq.com/" + url, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
  });
  const token = await (await post("cgi-bin/stable_token", { ...config, grant_type: "client_credential" })).json();
  if (!token.access_token) throw new MiniDenied();
  const res = await post("wxa/getwxacodeunlimit?access_token=" + encodeURIComponent(token.access_token),
    { page: "pages/authorize/index", scene, width: 400, check_path: true, env_version: "release" });
  const type = res.headers.get("content-type")?.split(";")[0];
  if (!res.ok || (type !== "image/jpeg" && type !== "image/png")) throw new MiniDenied();
  return "data:" + type + ";base64," + Buffer.from(await res.arrayBuffer()).toString("base64");
}

export async function beginScan(config: { appid: string; secret: string }, callback: string, agent: string, source: string) {
  enabled();
  const bucket = "scan:" + digest(source);
  limit(bucket, bucket);
  const app = await resolveLoginApplication(callback);
  const scene = randomBytes(18).toString("base64url");
  const browser = randomBytes(32).toString("base64url");
  const match = String(randomInt(1000, 10000));
  const device = /Windows|Android|iPhone|iPad|Macintosh|Linux/i.exec(agent)?.[0] || "网页浏览器";
  const data: Scan = { browser: digest(browser), name: app ? app.appName + " · " + app.origin : "Astra Auth", device, match };
  db.transaction(tx => {
    tx.delete(tickets).where(and(eq(tickets.identifier, kind), lte(tickets.expiresAt, new Date()))).run();
    const total = tx.select({ n: sql<number>`count(*)` }).from(tickets).where(eq(tickets.identifier, kind)).get();
    if ((total?.n || 0) >= 60) throw new MiniLimited();
    tx.insert(tickets).values({ id: digest(scene), identifier: kind, value: JSON.stringify(data),
      expiresAt: new Date(Date.now() + 120000) }).run();
  }, { behavior: "immediate" });
  try {
    return { scene, browser, match, image: await image(config, scene) };
  } catch (error) {
    db.delete(tickets).where(and(eq(tickets.id, digest(scene)), eq(tickets.identifier, kind))).run();
    throw error;
  }
}

function read(scene: string) {
  enabled();
  const where = and(eq(tickets.id, digest(scene)), eq(tickets.identifier, kind), gt(tickets.expiresAt, new Date()));
  const row = db.select().from(tickets).where(where).get();
  if (!row) throw new MiniDenied();
  return { where, data: JSON.parse(row.value) as Scan };
}

// 只接受首次决策，之后不能更换扫码者。
export function scanDecision(scene: string, decision: "inspect" | "approve" | "deny", userId: string, binding: string) {
  return db.transaction(tx => {
    const { where, data } = read(scene);
    if (data.userId) throw new MiniDenied();
    if (decision === "inspect") return { name: data.name, device: data.device, match: data.match };
    if (decision === "deny") tx.delete(tickets).where(where).run();
    else tx.update(tickets).set({ value: JSON.stringify({ ...data, userId, binding }) }).where(where).run();
    return { done: true };
  }, { behavior: "immediate" });
}

export function pollScan(scene: string, browser: string, cancel: boolean) {
  return db.transaction(tx => {
    const { where, data } = read(scene);
    if (data.browser !== digest(browser)) throw new MiniDenied();
    if (cancel || data.userId) tx.delete(tickets).where(where).run();
    if (cancel || !data.userId || !data.binding) return null;
    requireAstraBinding(data.userId, data.binding);
    return data.userId;
  }, { behavior: "immediate" });
}
