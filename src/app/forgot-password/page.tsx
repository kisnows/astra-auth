"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

/** 中文注释：找回密码页。提交后只给出统一提示，不透露邮箱是否注册。 */
export default function ForgotPasswordPage() {
  return (
    <Suspense>
      <ForgotPasswordContent />
    </Suspense>
  );
}

function ForgotPasswordContent() {
  const searchParams = useSearchParams();
  const [returnTo, setReturnTo] = useState("");
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
    const raw = searchParams.get("callbackUrl") || "";
    setReturnTo(raw.startsWith("/") && !raw.startsWith("//") ? raw : "");
  }, [searchParams]);

  const signInHref = returnTo ? `/sign-in?callbackUrl=${encodeURIComponent(returnTo)}` : "/sign-in";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/password/forgot", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim().toLowerCase(), returnTo: returnTo || null }),
      });
      if (response.ok) { setSent(true); return; }
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(payload?.error === "rate_limited" ? "申请太频繁，请稍后再试。"
        : payload?.error === "mail_unavailable" ? "邮件服务暂时不可用，请联系管理员重置密码。"
        : payload?.error === "validation_failed" ? "请输入有效的邮箱地址。" : "提交失败，请稍后重试。");
    } catch {
      setError("提交失败，请稍后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-main">
      <section className="auth-shell">
        <div className="auth-card">
          <h1 className="auth-title">找回密码</h1>
          {sent ? (
            <>
              <p className="auth-subtitle" role="status" data-testid="forgot-password-sent">
                如果 {email.trim()} 已注册，我们已经发送了一封重置邮件。请在 30 分钟内打开邮件里的链接设置新密码；没有收到的话，请检查垃圾邮件文件夹。
              </p>
              <a className="auth-button" href={signInHref}>返回登录</a>
            </>
          ) : (
            <>
              <p className="auth-subtitle">输入注册时用的邮箱，我们会发送一封重置密码的邮件。</p>
              <form className="auth-form" method="post" onSubmit={submit}>
                <label className="auth-label" htmlFor="email">邮箱</label>
                <input
                  className="auth-input"
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
                <button className="auth-button" type="submit" disabled={submitting || !hydrated}>
                  {submitting ? "正在发送…" : "发送重置邮件"}
                </button>
              </form>
              {error ? <div className="auth-alert" role="alert">{error}</div> : null}
            </>
          )}
          {sent ? null : (
            <div className="auth-footer">
              <span>想起密码了？</span>
              <a className="auth-link" href={signInHref}>返回登录</a>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
