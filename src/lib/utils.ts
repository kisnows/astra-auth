import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** 中文注释：合并条件类名并消解 Tailwind 冲突，供 shadcn/ui 组件统一使用。 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
