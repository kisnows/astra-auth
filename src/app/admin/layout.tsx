import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { AdminShell } from "./_components/admin-shell";
import "./admin.css";

/** 中文注释：后台布局读取侧栏折叠偏好 Cookie，首屏即按上次状态渲染，避免展开/折叠闪动。 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const sidebarState = (await cookies()).get("sidebar_state")?.value;
  // 中文注释：字体族由 next/font 本地托管（构建期无需外网），通过 CSS 变量交给 admin.css 的字体栈。
  const fontVars = `:root{--ad-geist-sans:${GeistSans.style.fontFamily};--ad-geist-mono:${GeistMono.style.fontFamily};}`;

  return (
    <>
      <style>{fontVars}</style>
      <AdminShell defaultOpen={sidebarState !== "false"}>{children}</AdminShell>
    </>
  );
}
