"use client";

import { useState, type ReactNode } from "react";
import { Check, Copy, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** 中文注释：统一页头——标题、说明与右侧主操作；窄屏下操作自动换到标题下方。 */
export function PageHeader({ title, description, actions, className }: {
  title: string; description?: ReactNode; actions?: ReactNode; className?: string;
}) {
  return (
    <header className={cn("mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between", className)}>
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
        {description ? <p className="max-w-2xl text-sm text-muted-foreground text-pretty">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

/** 中文注释：复制到剪贴板并给出短暂的勾选反馈；剪贴板不可用时用 Toast 明确告知。 */
export function CopyButton({ value, label = "复制", className }: { value: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("浏览器拒绝了剪贴板访问，请手动选择复制。");
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className={cn("size-7 shrink-0 text-muted-foreground", className)} onClick={() => void copy()} aria-label={label}>
          {copied ? <Check className="text-success" /> : <Copy />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? "已复制" : label}</TooltipContent>
    </Tooltip>
  );
}

/** 中文注释：等宽展示标识符（ID、回调地址等），默认单行截断（wrap 时完整换行），并附带复制按钮。 */
export function CodeValue({ value, className, copyLabel, wrap = false }: {
  value: string; className?: string; copyLabel?: string; wrap?: boolean;
}) {
  return (
    <span className={cn("inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2", className)}>
      <code className={cn("min-w-0 text-xs", wrap ? "py-1 break-all" : "truncate")} title={value}>{value}</code>
      <CopyButton value={value} label={copyLabel} className="size-6" />
    </span>
  );
}

/** 中文注释：区块级加载失败提示，提供就地重试，避免整页空白。 */
export function ErrorState({ title, description, onRetry, className }: {
  title: string; description?: string; onRetry?: () => void; className?: string;
}) {
  return (
    <div role="alert" className={cn("flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center", className)}>
      <span className="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <TriangleAlert className="size-5" />
      </span>
      <div className="space-y-1">
        <p className="font-medium">{title}</p>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {onRetry ? <Button variant="outline" size="sm" onClick={onRetry}><RefreshCw />重新加载</Button> : null}
    </div>
  );
}

/** 中文注释：统一的中文时间格式。 */
const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
export function formatDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知" : dateTimeFormatter.format(date);
}

/** 中文注释：相对时间（刚刚 / N 分钟前 …），超过一周回退到绝对日期。 */
export function formatRelative(value: string) {
  const date = new Date(value);
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return "未知";
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return formatDateTime(value).slice(0, 10);
}
