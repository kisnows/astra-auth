"use client";

import { useEffect, useState } from "react";
import { normalizeThemePreference, THEME_STORAGE_KEY, type ThemePreference } from "@/lib/theme";

/** 中文注释：先更新当前页面并广播，再尝试持久化，浏览器禁用存储时仍可手动切换。后台主题菜单复用此函数。 */
export function applyThemePreference(value: string): ThemePreference {
  const next = normalizeThemePreference(value);
  document.documentElement.dataset.theme = next;
  window.dispatchEvent(new CustomEvent("astra-theme-change", { detail: next }));
  try {
    if (next === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch { /* 中文注释：隐私模式限制存储时保留当前页面的选择。 */ }
  return next;
}

/** 中文注释：外观偏好只在当前浏览器保存；系统主题变化由 CSS 响应，不覆盖用户显式选择。 */
export function ThemeSwitcher() {
  const [preference, setPreference] = useState<ThemePreference>("system");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setPreference(normalizeThemePreference(document.documentElement.dataset.theme));
    setReady(true);
    // 中文注释：同源标签页修改或清空偏好后同步外观，监听器随组件卸载移除。
    function sync(event: StorageEvent) {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      const next = normalizeThemePreference(event.newValue);
      document.documentElement.dataset.theme = next;
      setPreference(next);
    }
    // 中文注释：同页的管理端与全局控件通过自定义事件同步，避免客户端导航后显示旧值。
    function syncCurrentPage(event: Event) {
      const next = normalizeThemePreference(
        event instanceof CustomEvent
          ? event.detail
          : document.documentElement.dataset.theme,
      );
      setPreference(next);
    }
    window.addEventListener("storage", sync);
    window.addEventListener("astra-theme-change", syncCurrentPage);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("astra-theme-change", syncCurrentPage);
    };
  }, []);

  function change(value: string) {
    setPreference(applyThemePreference(value));
  }

  return (
    <div className="theme-toolbar">
      <label className="theme-control" htmlFor="auth-theme">
        外观
        <select
          id="auth-theme"
          value={preference}
          disabled={!ready}
          onChange={(event) => change(event.target.value)}
        >
          <option value="system">跟随系统</option>
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
      </label>
    </div>
  );
}
