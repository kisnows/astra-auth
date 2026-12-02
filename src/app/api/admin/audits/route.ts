import { count, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { resolveAdminUserFromRequest } from "@/server/admin/guard";
import db from "@/server/db";
import { adminAuditLogs, users } from "@/server/db/schema";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const admin = await resolveAdminUserFromRequest(request);
  if (!admin) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const rawLimit = new URL(request.url).searchParams.get("limit");
  const parsedLimit = rawLimit === null ? 100 : Number(rawLimit);
  const limit = Number.isInteger(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 100;

  // 中文注释：总数查询不受分页上限影响，供管理端展示完整审计日志数量。
  const [{ total }] = await db.select({ total: count() }).from(adminAuditLogs);
  const items = await db
    .select({
      id: adminAuditLogs.id,
      actorUserId: adminAuditLogs.actorUserId,
      action: adminAuditLogs.action,
      targetType: adminAuditLogs.targetType,
      targetId: adminAuditLogs.targetId,
      detail: adminAuditLogs.detail,
      createdAt: adminAuditLogs.createdAt,
      actorEmail: users.email,
      actorName: users.name,
    })
    .from(adminAuditLogs)
    .leftJoin(users, eq(adminAuditLogs.actorUserId, users.id))
    .orderBy(desc(adminAuditLogs.createdAt))
    .limit(limit);

  return NextResponse.json({ items, total });
}
