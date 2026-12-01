import { Activity, AppWindow, Globe, LayoutDashboard, Users, type LucideIcon } from "lucide-react";

export type AdminNavItem = { href: string; label: string; icon: LucideIcon; description: string };

/** 中文注释：导航分组即信息架构；面包屑与页面标题都从这里取名，保持一处维护。 */
export const adminNavGroups: { label: string; items: AdminNavItem[] }[] = [
  {
    label: "概览",
    items: [{ href: "/admin", label: "控制台", icon: LayoutDashboard, description: "实例态势与近期活动" }],
  },
  {
    label: "身份与接入",
    items: [
      { href: "/admin/users", label: "用户管理", icon: Users, description: "账号状态、角色与登录安全" },
      { href: "/admin/clients", label: "应用接入", icon: AppWindow, description: "OIDC 客户端与回调配置" },
      { href: "/admin/providers", label: "第三方登录", icon: Globe, description: "上游身份源与回调地址" },
    ],
  },
  {
    label: "安全",
    items: [{ href: "/admin/audits", label: "审计日志", icon: Activity, description: "管理操作记录" }],
  },
];

export const adminNavItems = adminNavGroups.flatMap((group) => group.items);

/** 中文注释：按最精确路径匹配当前栏目，避免控制台首页在所有子路由上保持高亮。 */
export function isCurrentPath(pathname: string, href: string) {
  return href === "/admin" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
}
