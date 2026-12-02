import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { CircleAlert, Globe, KeyRound } from "lucide-react";
import { resolveAdminUserFromRequest } from "@/server/admin/guard";
import { providerCallback, publicOrigin, readProviders, type UpstreamProvider } from "@/server/federation/config";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CodeValue, PageHeader } from "../_components/page-kit";

export const dynamic = "force-dynamic";

const typeLabels: Record<UpstreamProvider["type"], string> = {
  github: "GitHub OAuth", google: "Google OIDC", wechat: "微信网站扫码", oidc: "通用 OIDC",
};

/** 中文注释：品牌首字母徽标，避免为每个身份源引入外部图标资源。 */
function ProviderMark({ provider }: { provider: Pick<UpstreamProvider, "type" | "name"> }) {
  const tone: Record<UpstreamProvider["type"], string> = {
    github: "bg-foreground text-background",
    google: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
    wechat: "bg-success/12 text-success",
    oidc: "bg-primary/12 text-primary",
  };
  return (
    <span className={`flex size-10 shrink-0 items-center justify-center rounded-lg text-sm font-semibold ${tone[provider.type]}`} aria-hidden="true">
      {provider.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

const steps = [
  "在第三方平台创建应用，获取 Client ID 和 Client Secret；微信使用 AppID 和 AppSecret。",
  "参考仓库 docs/upstream-providers.example.json，在服务器创建权限为 0600 的配置文件。",
  "将 AUTH_UPSTREAM_PROVIDERS_FILE 指向容器内文件路径，填写 enabled、id、类型与应用凭据；通用 OIDC 还需 issuer。",
  "在平台登记本页列出的完整回调地址，并使用普通测试账号验证绑定、登录和解绑。",
];

/** 管理员查看已部署身份源与回调；服务端密钥始终不进入页面属性。 */
export default async function ProvidersPage() {
  const user = await resolveAdminUserFromRequest(new Request(`${publicOrigin()}/admin/providers`, { headers: await headers() }));
  if (!user) redirect("/sign-in?callbackUrl=%2Fadmin%2Fproviders");

  let providers: UpstreamProvider[] | null = null;
  try { providers = readProviders(); } catch { providers = null; }

  // 中文注释：只挑出展示字段，clientSecret 等凭据不会序列化到客户端组件。
  const rows = (providers ?? []).map((p) => ({
    id: p.id, name: p.name, type: p.type, enabled: p.enabled, issuer: p.issuer ?? null, callback: providerCallback(p),
  }));
  const enabledCount = rows.filter((row) => row.enabled).length;

  return (
    <main className="space-y-6">
      <PageHeader
        title="第三方登录"
        description="GitHub、Google、微信网站扫码或通用 OIDC 身份源，供用户绑定并登录统一账号。配置由服务器文件管理，本页只读。"
        actions={rows.length ? <Badge variant="muted">{enabledCount} / {rows.length} 已启用</Badge> : null}
      />

      {providers === null ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>身份源配置有误</AlertTitle>
          <AlertDescription>服务端无法解析身份源配置文件，请检查 JSON 格式、字段与 id 唯一性。</AlertDescription>
        </Alert>
      ) : rows.length ? (
        <section className="grid gap-4 md:grid-cols-2" aria-label="已配置身份源">
          {rows.map((p) => (
            <Card key={p.id} className="min-w-0 gap-4 py-5">
              <CardHeader className="flex flex-row items-center gap-3 px-5">
                <ProviderMark provider={p} />
                <div className="min-w-0 flex-1 space-y-1">
                  <CardTitle className="truncate text-base">{p.name}</CardTitle>
                  <CardDescription className="truncate">{typeLabels[p.type]} · <code className="text-xs">{p.id}</code></CardDescription>
                </div>
                <Badge variant={p.enabled ? "success" : "muted"}>
                  <span className={`size-1.5 rounded-full ${p.enabled ? "bg-success" : "bg-muted-foreground"}`} />
                  {p.enabled ? "已启用" : "已停用"}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-3 px-5">
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-muted-foreground">回调地址</p>
                  <CodeValue value={p.callback} copyLabel="复制回调地址" className="w-full justify-between" />
                </div>
                {p.issuer ? (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted-foreground">Issuer</p>
                    <CodeValue value={p.issuer} copyLabel="复制 Issuer" className="w-full justify-between" />
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </section>
      ) : (
        <Card className="items-center gap-2 border-dashed py-14 text-center">
          <Globe className="size-6 text-muted-foreground" />
          <p className="font-medium">尚未配置身份源</p>
          <p className="max-w-md text-sm text-balance text-muted-foreground">按照下方步骤在服务器上添加配置文件后，身份源会出现在这里。</p>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="min-w-0 gap-4 py-5 lg:col-span-3">
          <CardHeader className="px-5">
            <CardTitle className="text-base">配置步骤</CardTitle>
            <CardDescription>新增或调整身份源时按顺序完成。</CardDescription>
          </CardHeader>
          <CardContent className="px-5">
            <ol className="space-y-3">
              {steps.map((step, index) => (
                <li key={step} className="flex gap-3 text-sm">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full border bg-muted text-xs font-medium tabular-nums">{index + 1}</span>
                  <span className="pt-0.5 leading-relaxed text-pretty">{step}</span>
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
        <Card className="min-w-0 gap-3 py-5 lg:col-span-2">
          <CardHeader className="px-5">
            <CardTitle className="flex items-center gap-2 text-base"><KeyRound className="size-4 text-muted-foreground" />账号绑定规则</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 px-5 text-sm leading-relaxed text-muted-foreground">
            <p>GitHub、Google 首次授权可用已验证邮箱自动注册；邮箱冲突需登录原账号后绑定。</p>
            <p>微信、通用 OIDC 仍需先绑定已有账号。</p>
            <p>第三方登录不授予管理员角色或应用访问权限。</p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
