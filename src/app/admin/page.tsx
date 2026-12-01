"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity, AppWindow, ArrowRight, Ban, Globe, Plus, RefreshCw, ShieldAlert, ShieldCheck, Users,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { auditActionMeta, auditTargetLabel } from "./_components/audit-labels";
import { ErrorState, PageHeader, formatDateTime, formatRelative } from "./_components/page-kit";

type DashboardState = {
  users: number;
  activeClients: number;
  clients: number;
  audits: number;
  disabledUsers: number;
  adminUsers: number;
  pendingPasswordUsers: number;
};

type AuditItem = {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  createdAt: string;
  actorUserId: string;
  actorEmail?: string | null;
  actorName?: string | null;
};

export const dynamic = "force-dynamic";

/** 中文注释：指标卡——整卡可点击，直达对应的筛选视图，减少一次导航。 */
function StatCard({ label, value, hint, icon: Icon, href, tone = "default" }: {
  label: string; value: number; hint: string; icon: LucideIcon; href: string; tone?: "default" | "warning";
}) {
  return (
    <Link href={href} className="group rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <Card className="h-full gap-3 py-4 transition-colors group-hover:border-primary/40 sm:py-5">
        <CardHeader className="px-4 sm:px-5">
          <CardDescription className="font-medium">{label}</CardDescription>
          <CardAction>
            <span className={cn(
              "flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary",
              tone === "warning" && value > 0 && "bg-warning/12 text-warning",
            )}>
              <Icon className="size-4" />
            </span>
          </CardAction>
        </CardHeader>
        <CardContent className="space-y-1 px-4 sm:px-5">
          <p className="text-2xl sm:text-3xl font-semibold tabular-nums tracking-tight">{value.toLocaleString("zh-CN")}</p>
          <p className="truncate text-xs text-muted-foreground">{hint}</p>
        </CardContent>
      </Card>
    </Link>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-label="正在加载控制台数据" aria-busy>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-[132px] rounded-xl" />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-[420px] rounded-xl lg:col-span-2" />
        <Skeleton className="h-[420px] rounded-xl" />
      </div>
    </div>
  );
}

export default function AdminHomePage() {
  const [state, setState] = useState<DashboardState | null>(null);
  const [recentAudits, setRecentAudits] = useState<AuditItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  /** 中文注释：聚合首页只读数据，重试与首屏加载复用同一条请求链路。 */
  const loadDashboard = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const [usersRes, clientsRes, auditsRes] = await Promise.all([
        fetch("/api/admin/users", { cache: "no-store", signal }),
        fetch("/api/admin/clients", { cache: "no-store", signal }),
        fetch("/api/admin/audits?limit=8", { cache: "no-store", signal }),
      ]);
      if (!usersRes.ok || !clientsRes.ok || !auditsRes.ok) throw new Error("dashboard_unavailable");

      const usersPayload = (await usersRes.json()) as {
        items: Array<{ isDisabled: boolean; isAdmin?: boolean; mustChangePassword?: boolean }>;
      };
      const clientsPayload = (await clientsRes.json()) as { items: Array<{ status: string }> };
      const auditsPayload = (await auditsRes.json()) as { items: AuditItem[]; total?: number };

      setState({
        users: usersPayload.items.length,
        clients: clientsPayload.items.length,
        activeClients: clientsPayload.items.filter((item) => item.status === "active").length,
        audits: auditsPayload.total ?? auditsPayload.items.length,
        disabledUsers: usersPayload.items.filter((item) => item.isDisabled).length,
        adminUsers: usersPayload.items.filter((item) => item.isAdmin).length,
        pendingPasswordUsers: usersPayload.items.filter((item) => item.mustChangePassword).length,
      });
      setRecentAudits(auditsPayload.items.slice(0, 8));
    } catch {
      if (!signal?.aborted) setError("暂时无法读取管理数据。请检查管理员会话后重试。");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadDashboard(controller.signal);
    return () => controller.abort();
  }, [loadDashboard]);

  const header = (
    <PageHeader
      title="认证控制台"
      description="身份、应用授权与管理操作的整体视图。所有指标均来自当前实例。"
      actions={<>
        <Button variant="outline" size="sm" onClick={() => void loadDashboard()} disabled={loading}>
          <RefreshCw className={cn(loading && "animate-spin")} />刷新
        </Button>
        <Button size="sm" asChild>
          <Link href="/admin/clients?new=1"><Plus />新建应用接入</Link>
        </Button>
      </>}
    />
  );

  if (loading && !state) return <main>{header}<DashboardSkeleton /></main>;
  if (error || !state) {
    return <main>{header}<ErrorState title="控制台数据未加载" description={error ?? undefined} onRetry={() => void loadDashboard()} /></main>;
  }

  const attention = state.disabledUsers + state.pendingPasswordUsers;
  const attentionText = [
    state.disabledUsers ? `${state.disabledUsers} 个已停用` : null,
    state.pendingPasswordUsers ? `${state.pendingPasswordUsers} 个待改密` : null,
  ].filter(Boolean).join("，");

  return (
    <main className="space-y-6">
      {header}

      <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4" aria-label="身份统计概览">
        <StatCard label="身份总数" value={state.users} hint="当前实例全部用户" icon={Users} href="/admin/users" />
        <StatCard label="接入应用" value={state.clients} hint={`${state.activeClients} 个启用中`} icon={AppWindow} href="/admin/clients" />
        <StatCard label="管理员" value={state.adminUsers} hint="拥有控制台权限的身份" icon={ShieldCheck} href="/admin/users?role=admin" />
        <StatCard label="已停用账号" value={state.disabledUsers} hint={state.disabledUsers ? "无法登录，需定期复核" : "当前无停用账号"} icon={Ban} href="/admin/users?status=disabled" tone="warning" />
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="min-w-0 gap-0 py-0 lg:col-span-2">
          <CardHeader className="border-b px-5 py-4 [.border-b]:pb-4">
            <CardTitle className="text-base">近期活动</CardTitle>
            <CardDescription>最新的管理与身份事件</CardDescription>
            <CardAction>
              <Button variant="ghost" size="sm" asChild className="text-muted-foreground">
                <Link href="/admin/audits">查看全部<ArrowRight /></Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="px-0">
            {recentAudits.length ? (
              <ol className="divide-y">
                {recentAudits.map((item) => {
                  const meta = auditActionMeta(item.action);
                  return (
                    <li key={item.id} className="flex items-center gap-3 px-5 py-3">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                        <Activity className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                          <Badge variant={meta.tone}>{meta.label}</Badge>
                          <span className="truncate text-sm text-muted-foreground">
                            {item.actorEmail ?? item.actorName ?? item.actorUserId}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-xs text-muted-foreground">
                          {auditTargetLabel(item.targetType)} · <code>{item.targetId}</code>
                        </p>
                      </div>
                      <time dateTime={item.createdAt} title={formatDateTime(item.createdAt)} className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {formatRelative(item.createdAt)}
                      </time>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
                <Activity className="size-6 text-muted-foreground" />
                <p className="font-medium">还没有审计事件</p>
                <p className="text-sm text-muted-foreground">管理操作发生后，事件会按时间顺序出现在这里。</p>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-4">
          <Card className="gap-4 py-5">
            <CardHeader className="px-5">
              <CardTitle className="text-base">实例态势</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 px-5">
              <div className={cn(
                "flex items-start gap-3 rounded-lg border p-3",
                attention ? "border-warning/30 bg-warning/8" : "border-success/25 bg-success/8",
              )}>
                {attention
                  ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                  : <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" />}
                <div className="space-y-0.5">
                  <p className="text-sm font-medium">{attention ? "有账号需要关注" : "访问状态正常"}</p>
                  <p className="text-xs text-muted-foreground">{attention ? attentionText : "未发现停用或待改密账号"}</p>
                </div>
              </div>
              <dl className="divide-y text-sm">
                {([
                  ["特权身份", state.adminUsers],
                  ["启用中的应用", `${state.activeClients} / ${state.clients}`],
                  ["待改密账号", state.pendingPasswordUsers],
                  ["审计事件总数", state.audits.toLocaleString("zh-CN")],
                ] as const).map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>

          <Card className="gap-0 py-2">
            {[
              { href: "/admin/clients", icon: AppWindow, title: "配置应用接入", desc: "回调地址、Scope 与访问账号" },
              { href: "/admin/users", icon: Users, title: "维护用户身份", desc: "状态、角色与临时密码" },
              { href: "/admin/providers", icon: Globe, title: "第三方登录", desc: "身份源状态与回调地址" },
            ].map((item) => (
              <Link key={item.href} href={item.href} className="group mx-2 flex items-center gap-3 rounded-lg px-3 py-2.5 outline-none transition-colors hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <item.icon className="size-4 text-muted-foreground transition-colors group-hover:text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{item.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{item.desc}</span>
                </span>
                <ArrowRight className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
              </Link>
            ))}
          </Card>
        </div>
      </div>
    </main>
  );
}
