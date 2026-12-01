import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";

export type OutgoingMail = { to: string; subject: string; text: string; html: string };

type MailConfig =
  | { kind: "smtp"; host: string; port: number; secure: boolean; user: string; password: string; from: string }
  | { kind: "outbox"; dir: string; from: string }
  | { kind: "disabled" };

/** 中文注释：发信配置只来自服务端环境变量；本地与测试用 AUTH_MAIL_OUTBOX_DIR 把邮件写成文件，不真实发送。 */
export function resolveMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig {
  const from = env.AUTH_SMTP_FROM?.trim() || "";
  const outbox = env.AUTH_MAIL_OUTBOX_DIR?.trim();
  if (outbox) return { kind: "outbox", dir: outbox, from: from || "Astra Auth <no-reply@localhost>" };
  const host = env.AUTH_SMTP_HOST?.trim();
  const user = env.AUTH_SMTP_USER?.trim();
  const password = env.AUTH_SMTP_PASSWORD ?? "";
  if (!host || !user || !password || !from) return { kind: "disabled" };
  const port = Number.parseInt(env.AUTH_SMTP_PORT?.trim() || "465", 10);
  const secure = (env.AUTH_SMTP_SECURE?.trim() || (port === 465 ? "true" : "false")) === "true";
  return { kind: "smtp", host, port: Number.isFinite(port) ? port : 465, secure, user, password, from };
}

export function mailEnabled() {
  return resolveMailConfig().kind !== "disabled";
}

let transport: { key: string; send: (mail: OutgoingMail) => Promise<void> } | null = null;

/** 中文注释：发送一封邮件。失败时只抛出不含收件人、链接和凭据的错误，调用方据此记录日志。 */
export async function sendMail(mail: OutgoingMail) {
  const config = resolveMailConfig();
  if (config.kind === "disabled") throw new Error("mail_disabled");
  if (config.kind === "outbox") {
    mkdirSync(config.dir, { recursive: true });
    writeFileSync(path.join(config.dir, `${Date.now()}-${randomUUID()}.json`), JSON.stringify({ from: config.from, ...mail }));
    return;
  }
  const key = `${config.host}:${config.port}:${config.secure}:${config.user}`;
  if (!transport || transport.key !== key) {
    const smtp = nodemailer.createTransport({
      host: config.host, port: config.port, secure: config.secure,
      auth: { user: config.user, pass: config.password },
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    });
    transport = { key, send: async (message) => { await smtp.sendMail({ from: config.from, ...message }); } };
  }
  try {
    await transport.send(mail);
  } catch (error) {
    const code = (error as { code?: string; responseCode?: number })?.code ?? (error as { responseCode?: number })?.responseCode ?? "unknown";
    throw new Error(`mail_send_failed:${code}`);
  }
}
