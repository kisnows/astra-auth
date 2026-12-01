"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Ban, CircleCheck, EllipsisVertical, ExternalLink, KeyRound, Lock, Monitor, Pencil, RefreshCw,
  Search, ShieldCheck, ShieldMinus, TriangleAlert, UserRound, X,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { CodeValue, ErrorState, PageHeader, formatDateTime } from "../_components/page-kit";

type AdminUser = {
  id: string;
  email: string;
  name: string;
  isDisabled: boolean;
  isAdmin?: boolean;
  mustChangePassword?: boolean;
};
type UserDetail = AdminUser & {
  createdAt: string;
  updatedAt: string;
  accounts: {
    id: string; providerId: string; accountId: string; scope: string | null;
    createdAt: string; updatedAt: string;
  }[];
  sessions: {
    id: string; expiresAt: string; createdAt: string;
    ipAddress: string | null; userAgent: string | null;
  }[];
};
type Operation =
  | { kind: "name" | "password"; user: AdminUser }
  | { kind: "role"; user: AdminUser; action: "grant" | "revoke" }
  | { kind: "status"; user: AdminUser; action: "enable" | "disable" };

const MAX_USER_NAME_LENGTH = 64;
const operationTitles = {
  name: "修改名称", password: "重置临时密码", role: "调整管理员角色", status: "调整账号状态",
};

function initials(user: AdminUser) {
  return Array.from(user.name.trim() || user.email).slice(0, 2).join("").toUpperCase();
}

/** 中文注释：URL 参数只接受已知取值，便于控制台指标卡直达筛选视图。 */
function readInitialFilter(key: "role" | "status", allowed: string[]) {
  if (typeof window === "undefined") return "all";
  const value = new URLSearchParams(window.location.search).get(key);
  return value && allowed.includes(value) ? value : "all";
}

export default function AdminUsersPage() {
  const searchRef = useRef<HTMLInputElement>(null);
  const operationInputRef = useRef<HTMLInputElement>(null);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);
  const detailTarget = useRef<string | null>(null);
  const operationPending = useRef(false);
  const [items, setItems] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [error, setError] = useState<string | null>(null);
  const [pendingUserId, setPendingUserId] = useState<string | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detail, setDetail] = useState<UserDetail | null>(null);

  // 中文注释：只采用最新的列表响应，刷新失败时明确提示，保留已加载的数据。
  const loadUsers = useCallback(async () => {
    const request = ++listRequest.current;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/users", { cache: "no-store" });
      if (!response.ok) throw new Error("加载用户失败，请重试。");
      const payload = (await response.json()) as { items: AdminUser[] };
      if (request !== listRequest.current) return false;
      setItems(payload.items);
      setLoaded(true);
      return true;
    } catch {
      if (request === listRequest.current) setError("加载用户失败，请重试。若刚完成操作，可刷新核实最新状态。");
      return false;
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setRoleFilter(readInitialFilter("role", ["admin", "member"]));
    setStatusFilter(readInitialFilter("status", ["active", "disabled"]));
    void loadUsers();
    return () => { listRequest.current++; detailRequest.current++; };
  }, [loadUsers]);

  // 中文注释：「/」快速聚焦搜索框（输入框内与弹层打开时不拦截）。
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (target?.closest("input, textarea, select, [contenteditable=true]")) return;
      // 中文注释：对话框、抽屉、菜单或下拉打开时不抢焦点，避免焦点逃出模态层。
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filteredItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return items.filter((item) => {
      const matchesSearch = !keyword || [item.email, item.name, item.id]
        .some((value) => value.toLowerCase().includes(keyword));
      const matchesRole = roleFilter === "all" || (roleFilter === "admin" ? item.isAdmin : !item.isAdmin);
      const matchesStatus = statusFilter === "all" || (statusFilter === "disabled" ? item.isDisabled : !item.isDisabled);
      return matchesSearch && matchesRole && matchesStatus;
    });
  }, [items, search, roleFilter, statusFilter]);
  const adminCount = items.filter((item) => item.isAdmin).length;
  const disabledCount = items.filter((item) => item.isDisabled).length;
  const filtering = search.trim() !== "" || roleFilter !== "all" || statusFilter !== "all";

  // 中文注释：详情响应同时校验请求序号和目标，防止关闭或切换用户后显示旧数据。
  async function loadDetail(userId: string) {
    const request = ++detailRequest.current;
    setDetailLoading(true);
    setDetailError(null);
    setDetail(null);
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/detail`, { cache: "no-store" });
      if (!response.ok) throw new Error("detail");
      const payload = (await response.json()) as { item: UserDetail };
      if (request === detailRequest.current && detailTarget.current === userId) setDetail(payload.item);
    } catch {
      if (request === detailRequest.current && detailTarget.current === userId) setDetailError("加载用户详情失败，请重试。");
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  }

  function openDetail(userId: string) {
    detailTarget.current = userId;
    setDetailOpen(true);
    void loadDetail(userId);
  }

  function closeDetail() {
    detailTarget.current = null;
    detailRequest.current++;
    setDetailOpen(false);
    setDetail(null);
    setDetailError(null);
  }

  function beginOperation(next: Operation) {
    setOperationError(null);
    setEditName(next.kind === "name" ? next.user.name : "");
    setNewPassword("");
    setOperation(next);
  }

  function closeOperation() {
    if (operationPending.current) return;
    setOperation(null);
    setEditName("");
    setNewPassword("");
    setOperationError(null);
  }

  // 中文注释：请求方法来自确认的动作；所有写操作成功后刷新列表和已打开的详情。
  async function submitOperation() {
    if (!operation || operationPending.current) return;
    const current = operation;
    const normalizedName = editName.trim();
    if (current.kind === "name" && normalizedName.length > MAX_USER_NAME_LENGTH) {
      setOperationError(`名称长度不能超过 ${MAX_USER_NAME_LENGTH} 个字符。`);
      return;
    }
    const normalizedPassword = newPassword.trim();
    if (current.kind === "password" && normalizedPassword.length < 8) {
      setOperationError("临时密码至少需要 8 位。请设置一个新的密码。");
      return;
    }
    operationPending.current = true;
    setPendingUserId(current.user.id);
    setOperationError(null);
    let path = `/api/admin/users/${encodeURIComponent(current.user.id)}`;
    let method = "PATCH";
    let body: string | undefined;
    if (current.kind === "name") body = JSON.stringify({ name: normalizedName });
    if (current.kind === "status") body = JSON.stringify({ isDisabled: current.action === "disable" });
    if (current.kind === "role") {
      path += "/admin-role";
      method = current.action === "grant" ? "POST" : "DELETE";
    }
    if (current.kind === "password") {
      path += "/reset-password";
      method = "POST";
      body = JSON.stringify({ newPassword: normalizedPassword });
    }
    try {
      const response = await fetch(path, {
        method, ...(body ? { headers: { "content-type": "application/json" }, body } : {}),
      });
      if (!response.ok) {
        setOperationError("操作失败，未确认更改。请检查权限后重试。");
        return;
      }
      operationPending.current = false;
      setOperation(null);
      setEditName("");
      setNewPassword("");
      toast.success(current.kind === "password"
        ? "临时密码已重置，用户需在下次登录时修改密码，原有会话已撤销。"
        : `已更新 ${current.user.email}`);
      await loadUsers();
      if (detailTarget.current === current.user.id) await loadDetail(current.user.id);
    } catch {
      setOperationError("请求中断，结果尚未确认。请先刷新核实用户状态，再重试。");
    } finally {
      operationPending.current = false;
      setPendingUserId(null);
    }
  }

  function clearFilters() { setSearch(""); setRoleFilter("all"); setStatusFilter("all"); }
  const operationBusy = !!operation && pendingUserId === operation.user.id;
  const operationLabel = operation?.kind === "role"
    ? (operation.action === "grant" ? "授予管理员" : "撤销管理员")
    : operation?.kind === "status"
      ? (operation.action === "enable" ? "启用账号" : "停用账号")
      : operation?.kind === "password" ? "确认重置" : "保存名称";
  const operationDanger = operation?.kind === "status" && operation.action === "disable";

  /** 中文注释：行操作菜单在列表与详情抽屉中复用。 */
  function renderUserActions(user: AdminUser) {
    return (
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onSelect={() => beginOperation({ kind: "name", user })}><Pencil />修改名称</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => beginOperation({ kind: "password", user })}><KeyRound />重置临时密码</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => beginOperation({ kind: "role", user, action: user.isAdmin ? "revoke" : "grant" })}>
          {user.isAdmin ? <ShieldMinus /> : <ShieldCheck />}{user.isAdmin ? "撤销管理员" : "授予管理员"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {user.isDisabled
          ? <DropdownMenuItem onSelect={() => beginOperation({ kind: "status", user, action: "enable" })}><CircleCheck />启用账号</DropdownMenuItem>
          : <DropdownMenuItem variant="destructive" onSelect={() => beginOperation({ kind: "status", user, action: "disable" })}><Ban />停用账号</DropdownMenuItem>}
      </DropdownMenuContent>
    );
  }

  const summary: [string, number, string][] = [
    ["全部", items.length, "all"], ["管理员", adminCount, "admin"], ["已停用", disabledCount, "disabled"],
  ];

  return (
    <main>
      <PageHeader
        title="用户管理"
        description="管理账号状态、管理员角色与登录安全。"
        actions={
          <Button variant="outline" size="sm" asChild>
            <a href="https://ops.gaodi.app/catalog/index.html#access" target="_blank" rel="noreferrer">
              <Lock />服务目录权限<ExternalLink className="opacity-60" />
            </a>
          </Button>
        }
      />

      {error && loaded ? (
        <Alert variant="destructive" className="mb-4"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>
      ) : null}

      <Card className="gap-0 overflow-hidden py-0" aria-busy={loading}>
        {/* 中文注释：分段统计兼作快捷筛选。 */}
        <div className="flex flex-wrap items-center gap-1 border-b px-3 pt-3">
          {summary.map(([label, count, key]) => {
            const active = key === "all" ? roleFilter === "all" && statusFilter === "all"
              : key === "admin" ? roleFilter === "admin" && statusFilter === "all"
                : statusFilter === "disabled" && roleFilter === "all";
            return (
              <button key={key} type="button" aria-pressed={active}
                onClick={() => { setRoleFilter(key === "admin" ? "admin" : "all"); setStatusFilter(key === "disabled" ? "disabled" : "all"); }}
                className={cn(
                  "-mb-px inline-flex items-center gap-2 border-b-2 px-3 pb-2.5 text-sm transition-colors outline-none focus-visible:text-foreground",
                  active ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}>
                {label}
                <span className={cn("rounded-full px-1.5 text-xs tabular-nums", active ? "bg-primary/10 text-primary" : "bg-muted")}>
                  {loaded ? count : "–"}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 border-b p-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input ref={searchRef} value={search} onChange={(event) => setSearch(event.target.value)}
              aria-label="搜索用户" placeholder="搜索名称、邮箱或用户 ID" className="h-9 pr-9 pl-8" />
            {search ? (
              <button type="button" aria-label="清除搜索" onClick={() => setSearch("")} className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground">
                <X className="size-3.5" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute top-1/2 right-2 hidden h-5 -translate-y-1/2 items-center rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground sm:inline-flex">/</kbd>
            )}
          </div>
          <div className="flex gap-2">
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger className="h-9 flex-1 md:w-32" aria-label="筛选角色"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部角色</SelectItem>
                <SelectItem value="admin">管理员</SelectItem>
                <SelectItem value="member">普通用户</SelectItem>
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="h-9 flex-1 md:w-32" aria-label="筛选状态"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                <SelectItem value="active">已启用</SelectItem>
                <SelectItem value="disabled">已停用</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="icon" className="size-9 shrink-0" aria-label="刷新" disabled={loading || !!pendingUserId} onClick={() => void loadUsers()}>
              <RefreshCw className={cn(loading && "animate-spin")} />
            </Button>
          </div>
        </div>

        {error && !loaded && !loading ? (
          <ErrorState className="m-4 border-0" title="暂时无法加载用户" description="请检查连接后重新加载。" onRetry={() => void loadUsers()} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="pl-4">用户</TableHead>
                <TableHead className="hidden sm:table-cell">角色</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="hidden md:table-cell">密码策略</TableHead>
                <TableHead className="w-12 pr-4 sm:w-28"><span className="sr-only">操作</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && !loaded ? Array.from({ length: 6 }, (_, index) => (
                <TableRow key={index}>
                  <TableCell className="pl-4"><div className="flex items-center gap-3"><Skeleton className="size-8 rounded-full" /><div className="space-y-1.5"><Skeleton className="h-3.5 w-28" /><Skeleton className="h-3 w-40" /></div></div></TableCell>
                  <TableCell className="hidden sm:table-cell"><Skeleton className="h-5 w-16 rounded-full" /></TableCell>
                  <TableCell><Skeleton className="h-5 w-14 rounded-full" /></TableCell>
                  <TableCell className="hidden md:table-cell"><Skeleton className="h-4 w-10" /></TableCell>
                  <TableCell />
                </TableRow>
              )) : filteredItems.map((item) => (
                <TableRow key={item.id} className="group">
                  <TableCell className="max-w-72 pl-4">
                    <button type="button" onClick={() => openDetail(item.id)} disabled={!!pendingUserId}
                      className="flex w-full min-w-0 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      aria-label={`查看 ${item.email} 的详情`}>
                      <Avatar className="size-8">
                        <AvatarFallback className={cn("text-xs font-medium", item.isAdmin ? "bg-primary/12 text-primary" : "bg-muted")}>{initials(item)}</AvatarFallback>
                      </Avatar>
                      <span className="grid min-w-0 leading-tight">
                        <span className={cn("truncate font-medium group-hover:underline", !item.name && "text-muted-foreground")}>{item.name || "未设置名称"}</span>
                        <span className="truncate text-xs text-muted-foreground">{item.email}</span>
                      </span>
                    </button>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    {item.isAdmin ? <Badge variant="brand"><ShieldCheck />管理员</Badge> : <Badge variant="outline" className="text-muted-foreground">普通用户</Badge>}
                  </TableCell>
                  <TableCell>
                    <Badge variant={item.isDisabled ? "danger" : "success"}>
                      <span className={cn("size-1.5 rounded-full", item.isDisabled ? "bg-destructive" : "bg-success")} />
                      {item.isDisabled ? "已停用" : "已启用"}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {item.mustChangePassword ? <Badge variant="warning">下次登录改密</Badge> : <span className="text-sm text-muted-foreground">常规</span>}
                  </TableCell>
                  <TableCell className="pr-4">
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="ghost" size="sm" className="hidden h-8 text-muted-foreground sm:inline-flex md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                        disabled={!!pendingUserId} onClick={() => openDetail(item.id)}>详情</Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="size-8" aria-label={`管理 ${item.email}`} disabled={!!pendingUserId}>
                            <EllipsisVertical />
                          </Button>
                        </DropdownMenuTrigger>
                        {renderUserActions(item)}
                      </DropdownMenu>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {loaded && !filteredItems.length ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="py-16 text-center">
                    <UserRound className="mx-auto mb-2 size-6 text-muted-foreground" />
                    <p className="font-medium">{items.length ? "没有匹配的用户" : "暂无用户"}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{items.length ? "尝试其他关键词，或清除筛选条件。" : "用户登录并注册后会出现在这里。"}</p>
                    {items.length && filtering ? <Button variant="outline" size="sm" className="mt-4" onClick={clearFilters}>清除筛选</Button> : null}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        )}

        <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground">
          <span>{loaded ? `显示 ${filteredItems.length} / ${items.length} 位用户` : loading ? "正在获取用户列表" : "尚未获取用户列表"}</span>
          <span className="hidden sm:inline">管理员操作请谨慎确认</span>
        </div>
      </Card>

      {/* 中文注释：用户详情抽屉——身份信息、账号绑定与会话记录。 */}
      <Sheet open={detailOpen} onOpenChange={(open) => { if (!open) closeDetail(); }}>
        <SheetContent className="flex w-full flex-col gap-0 sm:max-w-lg">
          <SheetHeader className="border-b">
            <SheetTitle>用户详情</SheetTitle>
            <SheetDescription>身份信息、账号绑定与会话记录。</SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto px-4 py-5">
            {detailLoading ? (
              <div className="space-y-4" role="status" aria-label="正在加载详情">
                <div className="flex items-center gap-3"><Skeleton className="size-12 rounded-full" /><div className="space-y-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-3 w-48" /></div></div>
                <Skeleton className="h-40 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
              </div>
            ) : null}
            {detailError ? (
              <ErrorState title="详情未加载" description={detailError} onRetry={() => { if (detailTarget.current) void loadDetail(detailTarget.current); }} />
            ) : null}
            {detail ? (
              <div className="space-y-6">
                <div className="flex items-center gap-3">
                  <Avatar className="size-12">
                    <AvatarFallback className={cn("font-medium", detail.isAdmin ? "bg-primary/12 text-primary" : "bg-muted")}>{initials(detail)}</AvatarFallback>
                  </Avatar>
                  <div className="grid min-w-0 flex-1 leading-tight">
                    <span className="truncate font-semibold">{detail.name || "未设置名称"}</span>
                    <span className="truncate text-sm text-muted-foreground">{detail.email}</span>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" disabled={!!pendingUserId}>操作<EllipsisVertical /></Button>
                    </DropdownMenuTrigger>
                    {renderUserActions(detail)}
                  </DropdownMenu>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {detail.isAdmin ? <Badge variant="brand"><ShieldCheck />管理员</Badge> : <Badge variant="outline">普通用户</Badge>}
                  <Badge variant={detail.isDisabled ? "danger" : "success"}>{detail.isDisabled ? "已停用" : "已启用"}</Badge>
                  {detail.mustChangePassword ? <Badge variant="warning">下次登录需修改密码</Badge> : null}
                </div>

                <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-3 rounded-lg border p-4 text-sm">
                  <dt className="text-muted-foreground">用户 ID</dt>
                  <dd className="min-w-0"><CodeValue value={detail.id} copyLabel="复制用户 ID" /></dd>
                  <dt className="text-muted-foreground">创建时间</dt>
                  <dd className="tabular-nums">{formatDateTime(detail.createdAt)}</dd>
                  <dt className="text-muted-foreground">更新时间</dt>
                  <dd className="tabular-nums">{formatDateTime(detail.updatedAt)}</dd>
                </dl>

                <section className="space-y-3">
                  <h3 className="flex items-center gap-2 text-sm font-medium">账号绑定<Badge variant="muted">{detail.accounts.length}</Badge></h3>
                  {detail.accounts.length ? (
                    <ul className="divide-y rounded-lg border">
                      {detail.accounts.map((account) => (
                        <li key={account.id} className="space-y-1.5 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium capitalize">{account.providerId}</span>
                            <span className="text-xs text-muted-foreground tabular-nums">{formatDateTime(account.updatedAt)}</span>
                          </div>
                          <code className="block truncate text-xs text-muted-foreground" title={account.accountId}>{account.accountId}</code>
                          {account.scope ? <p className="truncate text-xs text-muted-foreground" title={account.scope}>范围：{account.scope}</p> : null}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">暂无账号绑定</p>}
                </section>

                <section className="space-y-3">
                  <h3 className="flex items-center gap-2 text-sm font-medium">会话记录<Badge variant="muted">{detail.sessions.length}</Badge></h3>
                  {detail.sessions.length ? (
                    <ul className="divide-y rounded-lg border">
                      {detail.sessions.map((session) => (
                        <li key={session.id} className="flex gap-3 p-3">
                          <Monitor className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="truncate text-sm" title={session.userAgent ?? undefined}>{session.userAgent || "未知设备"}</p>
                            <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                              <span>IP {session.ipAddress || "未提供"}</span>
                              <span className="tabular-nums">过期 {formatDateTime(session.expiresAt)}</span>
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">暂无会话记录</p>}
                </section>
              </div>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>

      {/* 中文注释：所有写操作都经过此确认对话框，处理中禁止关闭，避免结果未确认就离开。 */}
      <Dialog open={!!operation} onOpenChange={(open) => { if (!open) closeOperation(); }}>
        <DialogContent className="sm:max-w-md" showCloseButton={!operationBusy}
          onOpenAutoFocus={(event) => {
            if (operation?.kind === "name" || operation?.kind === "password") {
              event.preventDefault();
              operationInputRef.current?.focus();
            }
          }}
          onPointerDownOutside={(event) => { if (operationBusy) event.preventDefault(); }}
          onEscapeKeyDown={(event) => { if (operationBusy) event.preventDefault(); }}>
          {operation ? (
            <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void submitOperation(); }}>
              <DialogHeader>
                <DialogTitle>{operationTitles[operation.kind]}</DialogTitle>
                <DialogDescription>目标用户：<span className="font-medium text-foreground">{operation.user.email}</span></DialogDescription>
              </DialogHeader>

              {operation.kind === "name" ? (
                <div className="grid gap-2">
                  <Label htmlFor="op-name">名称</Label>
                  <Input id="op-name" ref={operationInputRef} value={editName} onChange={(event) => setEditName(event.target.value)} disabled={operationBusy} maxLength={MAX_USER_NAME_LENGTH} />
                  <p className="text-xs text-muted-foreground">最多 64 个字符，保存时移除首尾空格。</p>
                </div>
              ) : null}

              {operation.kind === "password" ? (
                <div className="grid gap-2">
                  <Label htmlFor="op-password">临时密码</Label>
                  <Input id="op-password" ref={operationInputRef} type="password" autoComplete="new-password" value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)} disabled={operationBusy} placeholder="至少 8 位" />
                  <p className="text-xs text-muted-foreground">重置后原有会话将撤销，用户需在下次登录时修改密码。请每次设置不同的临时密码。</p>
                </div>
              ) : null}

              {operation.kind === "role" ? (
                <p className="text-sm text-muted-foreground">
                  {operation.action === "grant"
                    ? "授予后，此用户将能管理认证控制台中的用户、应用接入与授权配置。请确认目标账号。"
                    : "将撤销此用户的管理员角色。请确认目标账号。"}
                </p>
              ) : null}

              {operation.kind === "status" ? (
                <p className="text-sm text-muted-foreground">
                  {operation.action === "disable" ? "停用后，此用户将无法登录，现有会话也将失效。" : "启用后，此用户可重新登录账号。"}
                </p>
              ) : null}

              {operationError ? <Alert variant="destructive"><TriangleAlert /><AlertDescription>{operationError}</AlertDescription></Alert> : null}

              <Separator />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeOperation} disabled={operationBusy}>取消</Button>
                <Button type="submit" variant={operationDanger ? "destructive" : "default"} disabled={operationBusy}>
                  {operationBusy ? "处理中…" : operationLabel}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </main>
  );
}
