"use client";
import { useEffect, useState } from "react";

async function send(body: object) {
  const response = await fetch("/api/astra-scan", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), cache: "no-store",
  });
  if (!response.ok) throw new Error("unavailable");
  return response.json();
}

export function AstraScan({ callback, onSuccess }: { callback: string; onSuccess: () => void }) {
  const [scan, setScan] = useState<{ image: string; match: string; scene: string } | null>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!scan) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await send({ action: "poll", scene: scan?.scene });
        if (stopped) return;
        if (result.approved) onSuccess();
        else timer = setTimeout(poll, 2000);
      } catch {
        if (!stopped) { setScan(null); setStatus("登录已取消或过期，请重新获取小程序码。"); }
      }
    }
    timer = setTimeout(poll, 2000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [scan, onSuccess]);
  async function start() {
    setStatus("正在获取小程序码…");
    try { setScan(await send({ action: "start", callback })); setStatus(""); }
    catch { setStatus("暂时无法获取小程序码，请稍后再试。"); }
  }
  return <section style={{ textAlign: "center", marginTop: 18 }}>
    {scan ? <>
      <p>用微信扫一扫，在 Astra 核对数字 <strong>{scan.match}</strong></p>
      <img src={scan.image} alt="两分钟内有效的登录小程序码" width="200" height="200" />
      <div><button type="button" className="auth-link" onClick={() => {
        setScan(null);
        void send({ action: "cancel", scene: scan.scene }).catch(() => {});
      }}>取消扫码</button></div>
    </> : <button type="button" className="auth-link" onClick={start} disabled={status.endsWith("…")}>微信扫码登录</button>}
    {status && <p role="status">{status}</p>}
  </section>;
}
