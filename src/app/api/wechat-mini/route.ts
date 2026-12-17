import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { astraRequest } from "@/server/federation/astra";
import { noStore } from "@/server/federation/http";
import { MiniDenied, MiniLimited, miniClientRequest, verifyMiniPassword } from "@/server/federation/wechat-mini";

export const runtime = "nodejs";

// 微信原生请求不使用浏览器 Cookie。只接受固定用途的 JSON 或机密客户端表单。
async function readBody(request: Request) {
  const reader = request.body?.getReader();
  const limit = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
    "application/x-www-form-urlencoded" ? 640 * 1024 : 16384;
  if (!reader || Number(request.headers.get("content-length")) > limit) throw new MiniDenied();
  const parts: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); throw new MiniDenied(); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function POST(request: Request) {
  try {
    const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const body = await readBody(request);
    if (type === "application/json") {
      const data = JSON.parse(body);
      return noStore(NextResponse.json(data?.action ? await astraRequest(data) : await verifyMiniPassword(data)));
    }
    if (type !== "application/x-www-form-urlencoded") throw new MiniDenied();
    const form = new URLSearchParams(body);
    if (new Set(form.keys()).size !== form.size) throw new MiniDenied();
    return noStore(NextResponse.json(await miniClientRequest(Object.fromEntries(form))));
  } catch (error) {
    const status = error instanceof MiniLimited ? 429 :
      error instanceof MiniDenied || error instanceof ZodError || error instanceof SyntaxError ? 403 : 503;
    return noStore(NextResponse.json({ error: status === 429 ? "rate_limited" :
      status === 403 ? "verification_failed" : "unavailable" }, { status }));
  }
}
