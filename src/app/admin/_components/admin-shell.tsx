"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUpRight, ShieldCheck, UserRound } from "lucide-react";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel,
  SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider,
  SidebarRail, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import {
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { adminNavGroups, adminNavItems, isCurrentPath } from "./nav";
import { ThemeMenu } from "./theme-menu";

/** 中文注释：品牌标识；折叠为图标栏时只保留徽标。 */
function Brand() {
  return (
    <Link href="/admin" className="flex items-center gap-2.5 rounded-md px-1.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring" aria-label="返回认证控制台">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground shadow-sm">
        <ShieldCheck className="size-4.5" strokeWidth={2.25} />
      </span>
      <span className="grid min-w-0 leading-tight group-data-[collapsible=icon]:hidden">
        <span className="truncate text-sm font-semibold tracking-tight text-sidebar-accent-foreground">AstraOS Identity</span>
        <span className="truncate text-xs text-sidebar-foreground/60">认证管理控制台</span>
      </span>
    </Link>
  );
}

/** 中文注释：移动端点击导航后自动收起抽屉，桌面端保持当前折叠状态。 */
function NavMenu() {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();

  return (
    <>
      {adminNavGroups.map((group) => (
        <SidebarGroup key={group.label}>
          <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => (
                <SidebarMenuItem key={item.href}>
                  <SidebarMenuButton asChild isActive={isCurrentPath(pathname, item.href)} tooltip={item.label}>
                    <Link href={item.href} onClick={() => { if (isMobile) setOpenMobile(false); }}>
                      <item.icon />
                      <span>{item.label}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </>
  );
}

function AppSidebar() {
  return (
    <Sidebar collapsible="icon" variant="sidebar">
      <SidebarHeader className="h-14 justify-center border-b border-sidebar-border">
        <Brand />
      </SidebarHeader>
      <SidebarContent className="pt-1">
        <NavMenu />
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <SidebarMenu>
          <SidebarMenuItem>
            {/* 中文注释：账户中心为公开页面，使用整页跳转，避免后台 Tailwind 重置样式带入公开页。 */}
            <SidebarMenuButton asChild tooltip="账户中心">
              <a href="/account">
                <UserRound />
                <span>账户中心</span>
                <ArrowUpRight className="ml-auto opacity-50" />
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/** 中文注释：顶栏面包屑由当前路由推导，二级页显示「认证控制台 / 栏目」。 */
function TopBar() {
  const pathname = usePathname();
  const current = adminNavItems.find((item) => isCurrentPath(pathname, item.href));
  const isHome = !current || current.href === "/admin";

  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/65 md:px-6">
      <SidebarTrigger className="-ml-1.5" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      <Breadcrumb>
        <BreadcrumbList>
          {isHome ? (
            <BreadcrumbItem><BreadcrumbPage>认证控制台</BreadcrumbPage></BreadcrumbItem>
          ) : (
            <>
              <BreadcrumbItem className="hidden sm:inline-flex">
                <BreadcrumbLink asChild><Link href="/admin">认证控制台</Link></BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator className="hidden sm:inline-flex" />
              <BreadcrumbItem><BreadcrumbPage>{current.label}</BreadcrumbPage></BreadcrumbItem>
            </>
          )}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex items-center gap-1.5">
        <ThemeMenu />
        <Button variant="ghost" size="sm" asChild className="h-8 text-muted-foreground">
          <a href="/account"><UserRound />账户</a>
        </Button>
      </div>
    </header>
  );
}

/** 中文注释：后台外壳——可折叠侧栏（⌘/Ctrl+B）、粘性顶栏与统一的内容宽度；Toast 与 Tooltip 在此统一提供。 */
export function AdminShell({ children, defaultOpen }: { children: ReactNode; defaultOpen: boolean }) {
  return (
    <TooltipProvider delayDuration={200}>
      <SidebarProvider defaultOpen={defaultOpen} data-admin-root="">
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <TopBar />
          <div className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 md:px-6 md:py-8 lg:px-8">{children}</div>
        </SidebarInset>
      </SidebarProvider>
      <Toaster position="top-center" richColors={false} closeButton />
    </TooltipProvider>
  );
}
