import type { BadgeProps } from "./badge-types";

/** 中文注释：审计动作的中文名与语气色；未知动作原样显示，避免新增动作后界面空白。 */
const actionMeta: Record<string, { label: string; tone: BadgeProps["variant"] }> = {
  admin_role_grant: { label: "授予管理员", tone: "warning" },
  admin_role_revoke: { label: "撤销管理员", tone: "warning" },
  bootstrap_claim_first_admin: { label: "认领首位管理员", tone: "warning" },
  federation_link: { label: "绑定第三方账号", tone: "brand" },
  federation_register: { label: "第三方注册", tone: "brand" },
  federation_unlink: { label: "解绑第三方账号", tone: "muted" },
  oauth_client_create: { label: "创建应用接入", tone: "success" },
  oauth_client_update: { label: "更新应用接入", tone: "brand" },
  oauth_client_rotate_secret: { label: "轮换客户端密钥", tone: "warning" },
  password_set: { label: "设置密码", tone: "muted" },
  user_password_reset: { label: "重置临时密码", tone: "warning" },
  user_update: { label: "更新用户", tone: "brand" },
};

const targetLabels: Record<string, string> = {
  user: "用户", auth_account: "第三方账号", oauth_client: "应用",
};

export function auditActionMeta(action: string) {
  return actionMeta[action] ?? { label: action, tone: "outline" as const };
}

export function auditTargetLabel(targetType: string) {
  return targetLabels[targetType] ?? targetType;
}
