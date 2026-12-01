import { NextResponse } from "next/server";
import { resolveAdminUserFromRequest } from "@/server/admin/guard";
import { getOidcConfig } from "@/server/oidc/config";
import { rotateOAuthClientSecret } from "@/server/oidc/service";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ clientId: string }> },
) {
  // 中文注释：与保存客户端一致，浏览器写请求必须同源，防止跨站触发轮换让接入应用掉线。
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(getOidcConfig().issuer).origin) {
    return NextResponse.json({ error: "forbidden_origin" }, { status: 403 });
  }
  const admin = await resolveAdminUserFromRequest(request);
  if (!admin) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const { clientId } = await context.params;
  const rotated = await rotateOAuthClientSecret({
    actorUserId: admin.id,
    clientId,
  });

  if (!rotated) {
    return NextResponse.json({ error: "client_not_found" }, { status: 404 });
  }

  return NextResponse.json({
    item: rotated.client,
    clientSecret: rotated.clientSecret,
  });
}
