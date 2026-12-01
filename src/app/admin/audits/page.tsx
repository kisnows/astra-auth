"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileSearch, RefreshCw, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { auditActionMeta, auditTargetLabel } from "../_components/audit-labels";
import { CodeValue, ErrorState, PageHeader, formatDateTime, formatRelative } from "../_components/page-kit";

type AuditLog = {
  id: string;
  actorUserId: string;
  actorEmail?: string | null;
  actorName?: string | null;
  action: string;
  targetType: string;
  targetId: string;
  detail: string | null;
  createdAt: string;
};

const AUDIT_LIMIT = 500;

/** 中文注释：详情若为 JSON 则格式化缩进展示，否则原样显示。 */
function prettyDetail(detail: string) {
  try { return JSON.stringify(JSON.parse(detail), null, 2); } catch { return detail; }
}

export default function AdminAuditsPage() {
  const [items, setItems] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState("");
  const [action, setAction] = useState("all");
  const [selected, setSelected] = useState<AuditLog | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const response = await fetch(`/api/admin/audits?limit=${AUDIT_LIMIT}`, { cache: "no-store" });
      if (!response.ok) throw new Error("audits_unavailable");
      const payload = (await response.json()) as { items: AuditLog[]; total?: number };
      setItems(payload.items);
      setTotal(payload.total ?? payload.items.length);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const actions = useMemo(() => [...new Set(items.map((item) => item.action))].sort(), [items]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => {
      if (action !== "all" && item.action !== action) return false;
      if (!keyword) return true;
      return [item.action, auditActionMeta(item.action).label, item.targetType, item.targetId, item.actorUserId, item.actorEmail ?? "", item.actorName ?? "", item.detail ?? ""]
        .some((value) => value.toLowerCase().includes(keyword));
    });
  }, [items, search, action]);

  const filtering = search.trim() !== "" || action !== "all";

  return (
    <main>
      <PageHeader
        title="审计日志"
        description="管理操作与身份事件的落库记录，用于排障与安全审计。"
        actions={
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn(loading && "animate-spin")} />刷新
          </Button>
        }
      />

      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索操作、操作者、目标或详情" aria-label="搜索审计日志" className="h-9 pl-8" />
          </div>
          <Select value={action} onValueChange={setAction}>
            <SelectTrigger className="h-9 w-full sm:w-48" aria-label="按操作类型筛选"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部操作</SelectItem>
              {actions.map((value) => <SelectItem key={value} value={value}>{auditActionMeta(value).label}</SelectItem>)}
            </SelectContent>
          </Select>
          {filtering ? (
            <Button variant="ghost" size="sm" className="h-9" onClick={() => { setSearch(""); setAction("all"); }}>
              <X />清除
            </Button>
          ) : null}
        </div>

        {error && !items.length ? (
          <ErrorState className="m-4 border-0" title="审计日志未加载" description="请检查管理员会话后重试。" onRetry={() => void load()} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="w-40 pl-4">时间</TableHead>
                <TableHead>操作</TableHead>
                <TableHead>操作者</TableHead>
                <TableHead>目标</TableHead>
                <TableHead className="pr-4 text-right">详情</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && !items.length ? Array.from({ length: 8 }, (_, index) => (
                <TableRow key={index}>
                  {Array.from({ length: 5 }, (__, cell) => <TableCell key={cell} className="first:pl-4 last:pr-4"><Skeleton className="h-4 w-full max-w-32" /></TableCell>)}
                </TableRow>
              )) : filtered.map((item) => {
                const meta = auditActionMeta(item.action);
                return (
                  <TableRow key={item.id}>
                    <TableCell className="pl-4">
                      <time dateTime={item.createdAt} className="grid leading-tight">
                        <span className="text-sm">{formatRelative(item.createdAt)}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">{formatDateTime(item.createdAt)}</span>
                      </time>
                    </TableCell>
                    <TableCell><Badge variant={meta.tone}>{meta.label}</Badge></TableCell>
                    <TableCell className="max-w-56">
                      <div className="grid leading-tight">
                        <span className="truncate text-sm">{item.actorName || item.actorEmail || "未知用户"}</span>
                        <span className="truncate text-xs text-muted-foreground" title={item.actorUserId}>{item.actorEmail && item.actorName ? item.actorEmail : item.actorUserId}</span>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-64">
                      <div className="grid leading-tight">
                        <span className="text-sm">{auditTargetLabel(item.targetType)}</span>
                        <code className="truncate text-xs text-muted-foreground" title={item.targetId}>{item.targetId}</code>
                      </div>
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <Button variant="ghost" size="sm" className="h-7 text-muted-foreground" onClick={() => setSelected(item)}>
                        <FileSearch />查看
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!loading && !filtered.length ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="py-16 text-center">
                    <p className="font-medium">{items.length ? "没有匹配的事件" : "暂无审计事件"}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{items.length ? "尝试其他关键词或清除筛选条件。" : "管理操作发生后会记录在这里。"}</p>
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        )}

        <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground">
          <span>{loading && !items.length ? "正在加载…" : `显示 ${filtered.length} / ${items.length} 条`}</span>
          {total !== null && total > items.length ? <span>共 {total.toLocaleString("zh-CN")} 条，仅加载最近 {items.length} 条</span> : null}
        </div>
      </Card>

      <Dialog open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <DialogContent className="sm:max-w-lg">
          {selected ? <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Badge variant={auditActionMeta(selected.action).tone}>{auditActionMeta(selected.action).label}</Badge>
                <span className="font-mono text-xs font-normal text-muted-foreground">{selected.action}</span>
              </DialogTitle>
              <DialogDescription>{formatDateTime(selected.createdAt)}</DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5 text-sm">
              <dt className="text-muted-foreground">操作者</dt>
              <dd className="min-w-0">{selected.actorEmail || selected.actorName ? <span className="mb-1 block truncate">{[selected.actorName, selected.actorEmail].filter(Boolean).join(" · ")}</span> : null}<CodeValue value={selected.actorUserId} copyLabel="复制操作者 ID" /></dd>
              <dt className="text-muted-foreground">目标类型</dt>
              <dd>{auditTargetLabel(selected.targetType)} <span className="text-xs text-muted-foreground">({selected.targetType})</span></dd>
              <dt className="text-muted-foreground">目标 ID</dt>
              <dd className="min-w-0"><CodeValue value={selected.targetId} copyLabel="复制目标 ID" /></dd>
              <dt className="text-muted-foreground">事件 ID</dt>
              <dd className="min-w-0"><CodeValue value={selected.id} copyLabel="复制事件 ID" /></dd>
            </dl>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">详情</p>
              {selected.detail ? (
                <pre className="max-h-72 overflow-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">{prettyDetail(selected.detail)}</pre>
              ) : <p className="text-sm text-muted-foreground">此事件没有附加详情。</p>}
            </div>
          </> : null}
        </DialogContent>
      </Dialog>
    </main>
  );
}
