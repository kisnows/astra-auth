"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

/** 中文注释：邮箱验证页。需要用户点击确认才提交，避免邮件安全扫描预取链接时误消费令牌。 */
export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmailContent />
    </Suspense>
  );
}

function VerifyEmailContent() {
  const token = useSearchParams().get("token")?.trim() || "";
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");

  async function confirm() {
    setState("busy");
    try {
      const response = await fetch("/api/auth/email/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      setState(response.ok ? "done" : "failed");
    } catch {
      setState("failed");
    }
  }

  return (
    <main className="auth-main">
      <section className="auth-shell">
        <div className="auth-card">
          <h1 className="auth-title">验证邮箱</h1>
          {state === "done" ? (
            <>
              <p className="auth-subtitle" role="status">邮箱已验证。忘记密码时，可以通过这个邮箱找回。</p>
              <a className="auth-button" href="/account">前往账户中心</a>
            </>
          ) : (
            <>
              <p className="auth-subtitle">确认这个邮箱属于你。验证后，忘记密码时可以通过它找回。</p>
              <button className="auth-button" type="button" disabled={!token || state === "busy"} onClick={confirm}>
                {state === "busy" ? "正在验证…" : "确认验证"}
              </button>
              {!token ? <div className="auth-alert">链接不完整，请从邮件中重新打开。</div> : null}
              {state === "failed" ? <div className="auth-alert" role="alert">验证链接已过期或已经用过。请登录账户中心重新发送验证邮件。</div> : null}
            </>
          )}
        </div>
      </section>
    </main>
  );
}
