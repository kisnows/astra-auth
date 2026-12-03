"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AppWindow, Check, Copy, EllipsisVertical, KeyRound, Pencil, Plus, RefreshCw, Search, TriangleAlert, Users,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { CodeValue, ErrorState, PageHeader } from "../_components/page-kit";

type OAuthClientItem = {
  id: string;
  clientId: string;
  appName: string;
  loginDescription: string | null;
  redirectUris: string;
  scopes: string;
  trusted: boolean;
  status: string;
  allowedUserIds: string | null;
  createdAt?: string;
};

type UserOption = { id: string; name: string; email: string; isDisabled: boolean };
type SecretReveal = { clientId: string; secret: string; appName: string; kind: "create" | "rotate" };
type AccessMode = "all_active_users" | "selected_users";

const emptyForm = { appName: "", loginDescription: "", redirectUris: "", scopes: "openid profile email" };

function splitScopes(value: string) {
  return value.split(/\s+/).map((item) => item.trim()).filter(Boolean);
}

function splitUris(value: string) {
  return value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
}

/** 中文注释：前端仅做提示性校验（HTTPS 或本地回环 HTTP），最终以服务端校验为准。 */
function isLikelyValidRedirect(uri: string) {
  try {
    const url = new URL(uri);
    if (url.hash) return false;
    return url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  } catch {
    return false;
  }
}

function parseAllowed(value: string | null): string[] {
  if (!value) return [];
  try { return JSON.parse(value) as string[]; } catch { return []; }
}

export default function AdminClientsPage() {
  const [users, setUsers] = useState<UserOption[]>([]);
  const [issuer, setIssuer] = useState("");
  const [items, setItems] = useState<OAuthClientItem[]>([]);
  const [scopeOptions, setScopeOptions] = useState<string[]>(["openid", "profile", "email"]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  // 中文注释：编辑表单状态；editingClientId 为空表示新建。
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [accessMode, setAccessMode] = useState<AccessMode>("all_active_users");
  const [allowedUserIds, setAllowedUserIds] = useState<string[]>([]);
  const [status, setStatus] = useState("active");
  const [userFilter, setUserFilter] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [rotateTarget, setRotateTarget] = useState<OAuthClientItem | null>(null);
  const [rotating, setRotating] = useState(false);
  const [secret, setSecret] = useState<SecretReveal | null>(null);

  const loadClients = useCallback(async () => {
    const response = await fetch("/api/admin/clients", { cache: "no-store" });
    if (!response.ok) throw new Error("clients_unavailable");
    const payload = (await response.json()) as { items: OAuthClientItem[]; issuer: string };
    setItems(payload.items);
    setIssuer(payload.issuer);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      await Promise.all([
        loadClients(),
        fetch("/api/admin/scopes", { cache: "no-store" }).then(async (response) => {
          if (!response.ok) return;
          const payload = (await response.json()) as { items: string[] };
          if (payload.items.length > 0) setScopeOptions(payload.items);
        }),
        fetch("/api/admin/users", { cache: "no-store" }).then(async (response) => {
          if (!response.ok) throw new Error("users_unavailable");
          const payload = (await response.json()) as { items: UserOption[] };
          setUsers(payload.items);
        }),
      ]);
    } catch {
      setLoadError("加载应用接入配置失败，请确认管理员权限后重试。");
    } finally {
      setLoading(false);
    }
  }, [loadClients]);

  useEffect(() => {
    void loadAll();
    // 中文注释：控制台「新建应用接入」通过 ?new=1 直达新建表单，打开后清理参数避免刷新重复弹出。
    if (new URLSearchParams(window.location.search).get("new") === "1") {
      openCreate();
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [loadAll]);

  const sortedItems = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return [...items]
      .filter((item) => !keyword || [item.appName, item.clientId, item.redirectUris].some((value) => value.toLowerCase().includes(keyword)))
      .sort((a, b) => a.appName.localeCompare(b.appName));
  }, [items, search]);

  const userById = useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
  const selectedScopes = useMemo(() => splitScopes(form.scopes), [form.scopes]);
  const redirectList = useMemo(() => splitUris(form.redirectUris), [form.redirectUris]);
  const invalidRedirects = redirectList.filter((uri) => !isLikelyValidRedirect(uri));
  const visibleUsers = useMemo(() => {
    const keyword = userFilter.trim().toLowerCase();
    return users.filter((user) => !keyword || `${user.name} ${user.email}`.toLowerCase().includes(keyword));
  }, [users, userFilter]);

  function openCreate() {
    setEditingClientId(null);
    setForm(emptyForm);
    setAccessMode("all_active_users");
    setAllowedUserIds([]);
    setStatus("active");
    setUserFilter("");
    setFormError(null);
    setSheetOpen(true);
  }

  /** 中文注释：将已有授权显式载入编辑表单，保存时才修改服务端配置。 */
  function openEdit(item: OAuthClientItem) {
    setEditingClientId(item.clientId);
    setForm({ appName: item.appName, loginDescription: item.loginDescription ?? "", redirectUris: splitUris(item.redirectUris).join("\n"), scopes: item.scopes });
    setAccessMode(item.allowedUserIds === null ? "all_active_users" : "selected_users");
    setAllowedUserIds(parseAllowed(item.allowedUserIds));
    setStatus(item.status);
    setUserFilter("");
    setFormError(null);
    setSheetOpen(true);
  }

  function toggleScope(scope: string) {
    setForm((prev) => {
      const current = splitScopes(prev.scopes);
      const next = current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope];
      return { ...prev, scopes: next.join(" ") };
    });
  }

  async function saveClient() {
    setFormError(null);
    if (!form.appName.trim()) return setFormError("请填写应用名称。");
    if (selectedScopes.length === 0) return setFormError("至少选择一个 scope。");
    if (redirectList.length === 0) return setFormError("至少填写一个回调地址。");
    setSaving(true);
    try {
      const response = await fetch("/api/admin/clients", {
        method: editingClientId ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appName: form.appName,
          loginDescription: form.loginDescription,
          redirectUris: form.redirectUris,
          scopes: form.scopes,
          trusted: true,
          clientId: editingClientId,
          allowedUserIds: accessMode === "all_active_users" ? null : allowedUserIds,
          status,
        }),
      });
      if (!response.ok) {
        setFormError("保存失败，请检查回调地址、账号和权限；每行填写一个完整 HTTPS 回调地址。");
        return;
      }
      const payload = (await response.json()) as { clientSecret?: string; item: OAuthClientItem };
      setSheetOpen(false);
      if (payload.clientSecret) {
        setSecret({ clientId: payload.item.clientId, secret: payload.clientSecret, appName: payload.item.appName, kind: "create" });
      } else {
        toast.success(`已保存「${payload.item.appName}」的接入配置`);
      }
      await loadClients().catch(() => toast.error("列表刷新失败，请手动刷新核对。"));
    } catch {
      setFormError("网络异常，配置未确认保存，请刷新列表核对后重试。");
    } finally {
      setSaving(false);
    }
  }

  async function rotateSecret() {
    if (!rotateTarget) return;
    const target = rotateTarget;
    setRotating(true);
    try {
      const response = await fetch(`/api/admin/clients/${encodeURIComponent(target.clientId)}/rotate-secret`, { method: "POST" });
      if (!response.ok) {
        toast.error("轮换 Secret 失败，请检查权限后重试。");
        return;
      }
      const payload = (await response.json()) as { clientSecret: string };
      setRotateTarget(null);
      setSecret({ clientId: target.clientId, secret: payload.clientSecret, appName: target.appName, kind: "rotate" });
      await loadClients().catch(() => undefined);
    } catch {
      toast.error("请求中断，轮换结果未确认。请刷新后核对。");
    } finally {
      setRotating(false);
    }
  }

  async function copyText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`已复制${label}`);
    } catch {
      toast.error("浏览器拒绝了剪贴板访问。");
    }
  }

  return (
    <main>
      <PageHeader
        title="应用接入"
        description="为各业务系统配置统一登录：回调地址、授权范围与允许访问的账号。"
        actions={<>
          <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={cn(loading && "animate-spin")} />刷新
          </Button>
          <Button size="sm" onClick={openCreate}><Plus />新建应用</Button>
        </>}
      />

      {issuer ? (
        <div className="mb-4 flex flex-col gap-2 rounded-xl border bg-card px-4 py-3 sm:flex-row sm:items-center">
          <span className="shrink-0 text-sm text-muted-foreground">OIDC Issuer</span>
          <CodeValue value={issuer} copyLabel="复制 Issuer" className="sm:max-w-md" />
          <span className="text-xs text-muted-foreground sm:ml-auto">Client Secret 仅在创建或轮换时展示一次</span>
        </div>
      ) : null}

      {/* 中文注释：部分请求失败（如账号列表）时列表仍可用，但必须明确提示，避免账号选择器静默为空。 */}
      {loadError && items.length ? (
        <Alert variant="destructive" className="mb-4">
          <TriangleAlert />
          <AlertDescription className="flex flex-wrap items-center gap-x-3">
            {loadError}
            <Button variant="link" size="sm" className="h-auto p-0 text-destructive underline" onClick={() => void loadAll()}>重新加载</Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex items-center gap-2 border-b p-3">
          <div className="relative max-w-sm flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索应用名、Client ID 或回调地址" aria-label="搜索应用" className="h-9 pl-8" />
          </div>
          <span className="ml-auto text-xs text-muted-foreground">{loading ? "正在加载…" : `${sortedItems.length} 个应用`}</span>
        </div>

        {loadError && !items.length ? (
          <ErrorState className="m-4 border-0" title="应用列表未加载" description={loadError} onRetry={() => void loadAll()} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="pl-4">应用</TableHead>
                <TableHead>Client ID</TableHead>
                <TableHead>回调地址</TableHead>
                <TableHead>Scopes</TableHead>
                <TableHead>访问范围</TableHead>
                <TableHead className="w-12 pr-4"><span className="sr-only">操作</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && !items.length ? Array.from({ length: 4 }, (_, index) => (
                <TableRow key={index}>
                  {Array.from({ length: 6 }, (__, cell) => <TableCell key={cell} className="first:pl-4 last:pr-4"><Skeleton className="h-4 w-full max-w-36" /></TableCell>)}
                </TableRow>
              )) : sortedItems.map((item) => {
                const uris = splitUris(item.redirectUris);
                const allowed = parseAllowed(item.allowedUserIds);
                const disabled = item.status !== "active";
                return (
                  <TableRow key={item.id} className={cn(disabled && "text-muted-foreground")}>
                    <TableCell className="max-w-64 pl-4">
                      <div className="flex items-center gap-3">
                        <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg text-sm font-semibold", disabled ? "bg-muted" : "bg-primary/10 text-primary")}>
                          {item.appName.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="grid min-w-0 leading-tight">
                          <button type="button" className="truncate text-left font-medium text-foreground hover:underline" onClick={() => openEdit(item)}>{item.appName}</button>
                          <span className="truncate text-xs text-muted-foreground">
                            {disabled ? "已停用" : item.loginDescription || "默认登录介绍"}
                          </span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell><CodeValue value={item.clientId} copyLabel="复制 Client ID" className="max-w-48" /></TableCell>
                    <TableCell className="max-w-72">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <code className="truncate text-xs" title={uris.join("\n")}>{uris[0] ?? "—"}</code>
                        {uris.length > 1 ? (
                          <Tooltip>
                            <TooltipTrigger asChild><Badge variant="muted" className="cursor-default">+{uris.length - 1}</Badge></TooltipTrigger>
                            <TooltipContent className="max-w-md"><div className="grid gap-1 font-mono">{uris.slice(1).map((uri) => <span key={uri} className="break-all">{uri}</span>)}</div></TooltipContent>
                          </Tooltip>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex max-w-56 flex-wrap gap-1">
                        {splitScopes(item.scopes).map((scope) => <Badge key={scope} variant="outline" className="font-mono font-normal">{scope}</Badge>)}
                      </div>
                    </TableCell>
                    <TableCell>
                      {disabled ? <Badge variant="muted">已停用</Badge>
                        : item.allowedUserIds === null ? <Badge variant="brand">全部账号</Badge>
                          : (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Badge variant={allowed.length ? "outline" : "warning"} className="cursor-default"><Users />{allowed.length ? `${allowed.length} 个账号` : "无人可登录"}</Badge>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs">
                                {allowed.length ? allowed.map((id) => userById.get(id)?.email ?? id).join("、") : "未授权任何账号，没有人能登录此应用。"}
                              </TooltipContent>
                            </Tooltip>
                          )}
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="size-8" aria-label={`管理 ${item.appName}`}><EllipsisVertical /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-44">
                          <DropdownMenuItem onSelect={() => openEdit(item)}><Pencil />编辑配置</DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void copyText(item.clientId, " Client ID")}><Copy />复制 Client ID</DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onSelect={() => setRotateTarget(item)}><KeyRound />轮换 Secret</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
              {!loading && !sortedItems.length ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="py-16 text-center">
                    <AppWindow className="mx-auto mb-2 size-6 text-muted-foreground" />
                    <p className="font-medium">{items.length ? "没有匹配的应用" : "还没有接入应用"}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{items.length ? "尝试其他关键词。" : "创建第一个 OIDC 客户端，让业务系统接入统一登录。"}</p>
                    {!items.length ? <Button size="sm" className="mt-4" onClick={openCreate}><Plus />新建应用</Button> : null}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        )}
      </Card>

      {/* 中文注释：新建/编辑表单放入侧边抽屉，列表上下文始终可见。 */}
      <Sheet open={sheetOpen} onOpenChange={(open) => { if (!saving) setSheetOpen(open); }}>
        <SheetContent className="flex w-full flex-col gap-0 sm:max-w-xl">
          <SheetHeader className="border-b">
            <SheetTitle>{editingClientId ? "编辑接入应用" : "新建接入应用"}</SheetTitle>
            <SheetDescription>
              {editingClientId ? <>Client ID <code className="text-xs">{editingClientId}</code></> : "创建后会生成 Client ID 与一次性展示的 Client Secret。"}
            </SheetDescription>
          </SheetHeader>

          <form id="client-form" className="flex-1 space-y-6 overflow-y-auto px-4 py-5" onSubmit={(event) => { event.preventDefault(); void saveClient(); }}>
            <div className="grid gap-2">
              <Label htmlFor="client-name">应用名称</Label>
              <Input id="client-name" value={form.appName} onChange={(event) => setForm((prev) => ({ ...prev, appName: event.target.value }))} placeholder="例如 StockMo、Promise Ledger" autoFocus />
            </div>

            <div className="grid gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="client-redirects">回调地址</Label>
                <span className="text-xs text-muted-foreground">每行一个 · {redirectList.length} 个</span>
              </div>
              <Textarea id="client-redirects" rows={4} value={form.redirectUris} aria-invalid={invalidRedirects.length > 0}
                onChange={(event) => setForm((prev) => ({ ...prev, redirectUris: event.target.value }))}
                placeholder="https://app.example.com/auth/callback" className="font-mono text-xs" />
              {invalidRedirects.length ? (
                <p className="text-xs text-destructive">以下地址看起来无效（需 HTTPS，且不含 #）：{invalidRedirects.join("、")}</p>
              ) : <p className="text-xs text-muted-foreground">必须与业务系统发起登录时的 redirect_uri 完全一致。</p>}
            </div>

            <div className="grid gap-2">
              <Label>授权范围（Scopes）</Label>
              <div className="flex flex-wrap gap-2">
                {scopeOptions.map((scope) => {
                  const active = selectedScopes.includes(scope);
                  return (
                    <button key={scope} type="button" aria-pressed={active} onClick={() => toggleScope(scope)}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                        active ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}>
                      <span aria-hidden className={cn("flex size-3.5 items-center justify-center rounded-[4px] border", active ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background")}>
                        {active ? <Check className="size-2.5" strokeWidth={3} /> : null}
                      </span>
                      {scope}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="client-description">登录介绍 <span className="font-normal text-muted-foreground">（可选）</span></Label>
                <span className="text-xs text-muted-foreground tabular-nums">{form.loginDescription.length} / 500</span>
              </div>
              <Textarea id="client-description" rows={3} maxLength={500} value={form.loginDescription}
                onChange={(event) => setForm((prev) => ({ ...prev, loginDescription: event.target.value }))}
                placeholder="例如：浏览、整理与播放你的授权媒体。" />
              <p className="text-xs text-muted-foreground">显示在统一登录和注册页，支持换行；留空使用默认介绍。</p>
            </div>

            <fieldset className="grid gap-3">
              <legend className="mb-2 text-sm font-medium">允许访问的账号</legend>
              <Select value={accessMode} onValueChange={(value) => setAccessMode(value as AccessMode)}>
                <SelectTrigger aria-label="登录范围"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all_active_users">所有有效账号</SelectItem>
                  <SelectItem value="selected_users">指定账号</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {accessMode === "all_active_users" ? "所有未停用且通过统一登录验证的账号都可以进入应用，业务权限由应用自身管理。" : "只有下方明确选择的账号可以进入应用。适用于单用户或高敏感应用。"}
              </p>
              {accessMode === "selected_users" ? (
                <div className="overflow-hidden rounded-lg border">
                  <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2">
                    <Search className="size-3.5 text-muted-foreground" />
                    <input value={userFilter} onChange={(event) => setUserFilter(event.target.value)} placeholder="筛选账号" aria-label="筛选账号"
                      className="h-6 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
                    <span className="text-xs text-muted-foreground tabular-nums">已选 {allowedUserIds.length}</span>
                  </div>
                  <ScrollArea className="h-56">
                    <ul className="p-1">
                      {visibleUsers.map((user) => {
                        const checked = allowedUserIds.includes(user.id);
                        return (
                          <li key={user.id}>
                            <label className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-muted/60">
                              <Checkbox checked={checked} onCheckedChange={(value) => setAllowedUserIds((ids) => value === true ? [...ids, user.id] : ids.filter((id) => id !== user.id))} />
                              <span className="grid min-w-0 flex-1 leading-tight">
                                <span className="truncate text-sm">{user.name || user.email}</span>
                                <span className="truncate text-xs text-muted-foreground">{user.email}</span>
                              </span>
                              {user.isDisabled ? <Badge variant="muted">已停用</Badge> : null}
                            </label>
                          </li>
                        );
                      })}
                      {!visibleUsers.length ? <li className="px-3 py-6 text-center text-sm text-muted-foreground">没有匹配的账号</li> : null}
                    </ul>
                  </ScrollArea>
                </div>
              ) : null}
              {accessMode === "selected_users" && allowedUserIds.length === 0 ? (
                <p className="flex items-center gap-1.5 text-xs text-warning"><TriangleAlert className="size-3.5" />未选择账号时，任何人都无法登录此应用。</p>
              ) : null}
              <p className="text-xs text-muted-foreground">撤销授权会阻止重新登录；业务系统须复核会话才能及时终止已有访问。</p>
            </fieldset>

            {editingClientId ? (
              <div className="grid gap-2">
                <Label>应用状态</Label>
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">启用</SelectItem>
                    <SelectItem value="disabled">停用</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            {formError ? (
              <Alert variant="destructive"><TriangleAlert /><AlertDescription>{formError}</AlertDescription></Alert>
            ) : null}
          </form>

          <SheetFooter className="flex-row justify-end border-t">
            <Button variant="outline" onClick={() => setSheetOpen(false)} disabled={saving}>取消</Button>
            <Button type="submit" form="client-form" disabled={saving}>
              {saving ? "保存中…" : editingClientId ? "保存修改" : "创建应用"}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!rotateTarget} onOpenChange={(open) => { if (!open && !rotating) setRotateTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>轮换「{rotateTarget?.appName}」的 Client Secret？</AlertDialogTitle>
            <AlertDialogDescription>
              将生成新的 Secret 并只展示一次。业务系统需要更新为新 Secret，否则可能无法完成登录。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={rotating}>取消</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" disabled={rotating}
              onClick={(event) => { event.preventDefault(); void rotateSecret(); }}>
              {rotating ? "轮换中…" : "确认轮换"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 中文注释：Secret 只展示一次——必须显式确认已保存才能关闭，避免误点遮罩丢失。 */}
      <Dialog open={!!secret} onOpenChange={() => undefined}>
        <DialogContent className="sm:max-w-lg [&>*]:min-w-0" showCloseButton={false}
          onEscapeKeyDown={(event) => event.preventDefault()} onPointerDownOutside={(event) => event.preventDefault()}>
          {secret ? <>
            <DialogHeader>
              <DialogTitle>{secret.kind === "create" ? `「${secret.appName}」已创建` : `「${secret.appName}」的 Secret 已轮换`}</DialogTitle>
              <DialogDescription>将以下接入参数配置到业务系统。</DialogDescription>
            </DialogHeader>
            <Alert className="border-warning/30 bg-warning/8 text-foreground">
              <TriangleAlert className="text-warning" />
              <AlertTitle>Client Secret 只展示这一次</AlertTitle>
              <AlertDescription>关闭后无法再次查看，请立即复制并妥善保存。</AlertDescription>
            </Alert>
            <dl className="grid gap-3 text-sm">
              {[["Issuer", issuer], ["Client ID", secret.clientId], ["Client Secret", secret.secret]].map(([label, value]) => (
                <div key={label} className="grid gap-1.5">
                  <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                  <dd className="min-w-0"><CodeValue value={value} copyLabel={`复制 ${label}`} wrap className="w-full justify-between" /></dd>
                </div>
              ))}
            </dl>
            <DialogFooter>
              <Button variant="outline" onClick={() => void copyText(`issuer=${issuer}\nclient_id=${secret.clientId}\nclient_secret=${secret.secret}`, "全部参数")}>
                <Copy />复制全部
              </Button>
              <Button onClick={() => setSecret(null)}>我已保存</Button>
            </DialogFooter>
          </> : null}
        </DialogContent>
      </Dialog>
    </main>
  );
}
