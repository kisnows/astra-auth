"use client";

import { useEffect, useState } from "react";
import { normalizeThemePreference, type ThemePreference } from "@/lib/theme";

/** 中文注释：订阅全站 data-theme 偏好（含跨标签页与同页切换事件），供 Toaster 等组件同步外观。 */
export function useThemePreference(): ThemePreference {
  const [preference, setPreference] = useState<ThemePreference>("system");

  useEffect(() => {
    const read = () => setPreference(normalizeThemePreference(document.documentElement.dataset.theme));
    read();
    window.addEventListener("astra-theme-change", read);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("astra-theme-change", read);
      window.removeEventListener("storage", read);
    };
  }, []);

  return preference;
}
