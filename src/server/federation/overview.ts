import { and, eq, like } from "drizzle-orm";
import db from "@/server/db";
import { authAccounts, users } from "@/server/db/schema";
import { identityNamespace, readProviders } from "./config";
import { accountAvatar, miniApps, miniNamespace } from "./wechat-mini";
import { resolveCredentialPasswordHash, type PublicAuthUser } from "@/server/services/auth/session";

const supportedPlatforms = [
  { type: "github", name: "GitHub" },
  { type: "google", name: "Google" },
  { type: "wechat", name: "微信" },
  { type: "oidc", name: "OIDC" },
] as const;

/** 中文注释：账户首页和刷新接口复用同一投影，绝不向浏览器返回上游身份标识或凭据。 */
export async function getAccountOverview(user: PublicAuthUser) {
  const providers = readProviders();
  const [accounts, [credential]] = await Promise.all([
    db.select({ id: authAccounts.id, namespace: authAccounts.providerId, createdAt: authAccounts.createdAt })
      .from(authAccounts).where(and(eq(authAccounts.userId, user.id), like(authAccounts.providerId, "external:%"))),
    db.select({ image: users.image, passwordHash: users.passwordHash, emailVerified: users.emailVerified }).from(users).where(eq(users.id, user.id)).limit(1),
  ]);
  const byNamespace = new Map(providers.map((provider) => [identityNamespace(provider), provider]));
  const miniNames = new Map(miniApps().map(a => [miniNamespace(a.appId), a.name]));
  if (process.env.AUTH_ASTRA_APP_ID && process.env.AUTH_ASTRA_APP_SECRET)
    miniNames.set(miniNamespace(process.env.AUTH_ASTRA_APP_ID), "Astra");
  const connections = accounts.map((account) => {
    if (account.namespace.startsWith("external:wechat-mini:")) {
      const name = miniNames.get(account.namespace);
      return { id: account.id, name: name ? `微信小程序 · ${name}` : "微信小程序", providerId: null,
        mini: true, enabled: Boolean(name), linkedAt: account.createdAt?.toISOString() ?? null };
    }
    const provider = byNamespace.get(account.namespace);
    return { id: account.id, name: provider?.name ?? "已停用的身份源", providerId: provider?.id ?? null,
      enabled: provider?.enabled ?? false, linkedAt: account.createdAt?.toISOString() ?? null };
  });
  const platforms = [
    ...providers.map((provider) => ({ id: provider.id, name: provider.name, type: provider.type,
      enabled: provider.enabled, configured: true })),
    ...supportedPlatforms.filter((platform) => !providers.some((provider) => provider.type === platform.type))
      .map((platform) => ({ id: `unconfigured-${platform.type}`, ...platform, enabled: false, configured: false })),
  ];
  return { user, avatar: accountAvatar(credential?.image), emailVerified: Boolean(credential?.emailVerified), passwordEnabled: Boolean(await resolveCredentialPasswordHash({ userId: user.id, passwordHash: credential?.passwordHash })),
    providers: providers.filter((provider) => provider.enabled).map(({ id, name }) => ({ id, name })), platforms, connections };
}
