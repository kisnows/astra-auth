import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sameOrigin, noStore, requestSession } from "@/server/federation/http";
import { astraConfig } from "@/server/federation/astra";
import { beginScan, pollScan } from "@/server/federation/astra-scan";
import { resolveAuthCookieOptions } from "@/server/services/auth/config";
import { createSession } from "@/server/services/auth/session";
import { MiniDenied, MiniLimited } from "@/server/federation/wechat-mini";

export const runtime = "nodejs";
const schema = z.union([
  z.object({ action: z.literal("start"), callback: z.string().max(16000) }).strict(),
  z.object({ action: z.enum(["poll", "cancel"]), scene: z.string().regex(/^[A-Za-z0-9_-]{24}$/) }).strict(),
]);

// 同源页面持有独立 HttpOnly Cookie，知道 scene 不能兑换浏览器会话。
export async function POST(request: NextRequest) {
  try {
    if (!sameOrigin(request) || !request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 20000 || (await requestSession(request)).session) throw new MiniDenied();
    const input = schema.parse(await request.json());
    const agent = request.headers.get("user-agent") || "";
    const options = resolveAuthCookieOptions();
    const cookie = { httpOnly: true, secure: options.secure, sameSite: "strict" as const, path: "/api/astra-scan" };
    const key = "astra_scan";
    if (input.action === "start") {
      const { browser, ...visible } = await beginScan(astraConfig(), input.callback, agent, request.headers.get("x-real-ip")?.trim() || "unknown");
      const response = NextResponse.json(visible);
      response.cookies.set(key, browser, { ...cookie, maxAge: 120 });
      return noStore(response);
    }
    const id = pollScan(input.scene, request.cookies.get(key)?.value || "", input.action === "cancel");
    const response = NextResponse.json({ approved: Boolean(id) });
    // 取消只核销对应票据，避免延迟响应覆盖新扫码凭据。
    if (id) response.cookies.set(key, "", { ...cookie, maxAge: 0 });
    if (id) {
      const created = await createSession({ userId: id, userAgent: agent });
      response.cookies.set(options.name, created.token, options);
    }
    return noStore(response);
  } catch (error) {
    return noStore(NextResponse.json({ error: "scan_unavailable" }, { status: error instanceof MiniLimited ? 429 : 403 }));
  }
}
