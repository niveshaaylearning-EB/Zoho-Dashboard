import nodemailer from "nodemailer";
import { env } from "../config/env.js";

/**
 * Delivery for sign-in codes and access-request notices: plain-text email via Outlook SMTP,
 * falling back to Zoho CPaaS's email API if SMTP fails or isn't configured; WhatsApp via
 * DoubleTick's template send using the already-approved "otp_login_pf_dashboard" Authentication
 * template (same as the PF performance dashboard's backend/auth.py).
 */

const SENDER_NAME = "Niveshaay Communication Control Center";

async function sendViaSmtp(to: string, subject: string, text: string): Promise<void> {
  const transport = nodemailer.createTransport({
    host: "smtp.office365.com",
    port: 587,
    secure: false,
    requireTLS: true,
    auth: { user: env.SMTP_FROM, pass: env.SMTP_PASSWORD },
    connectionTimeout: 15_000,
  });
  await transport.sendMail({ from: `"${SENDER_NAME}" <${env.SMTP_FROM}>`, to, subject, text });
}

// Zoho CPaaS email API (ZeptoMail-style v1.1 body) — confirmed live 2026-11-05: 201 "EM_104
// Email request received" from cpaas.zoho.in with communication@niveshaay.com as the sender.
async function sendViaZohoCpaas(to: string, subject: string, text: string): Promise<void> {
  const res = await fetch(`https://${env.ZOHO_CPAAS_HOST}/v1.1/email`, {
    method: "POST",
    headers: { Authorization: env.ZOHO_CPAAS_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      from: { address: env.SMTP_FROM, name: SENDER_NAME },
      to: [{ email_address: { address: to } }],
      subject,
      textbody: text,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Zoho CPaaS ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  const errors: string[] = [];
  if (env.SMTP_FROM && env.SMTP_PASSWORD) {
    try {
      return await sendViaSmtp(to, subject, text);
    } catch (err) {
      errors.push(`SMTP: ${(err as Error).message}`);
    }
  }
  if (env.SMTP_FROM && env.ZOHO_CPAAS_API_KEY) {
    try {
      return await sendViaZohoCpaas(to, subject, text);
    } catch (err) {
      errors.push(`Zoho CPaaS: ${(err as Error).message}`);
    }
  }
  throw new Error(errors.length ? errors.join("; ") : "No email delivery (SMTP or Zoho CPaaS) is configured");
}

export async function sendLoginCodeEmail(to: string, code: string): Promise<void> {
  await sendEmail(
    to,
    `Niveshaay Login Code: ${code}`,
    `Hello,\n\nYour Niveshaay dashboard login code is:\n\n    ${code}\n\n` +
      `This code expires in 10 minutes.\nIf you didn't request this, ignore this email.\n\n— NIA Tech Team`,
  );
}

export async function sendEmailVerifyCode(to: string, code: string): Promise<void> {
  await sendEmail(
    to,
    `Niveshaay: confirm your email (${code})`,
    `Hello,\n\nUse this code to confirm your email for your Niveshaay dashboard access request:\n\n    ${code}\n\n` +
      `This code expires in 10 minutes.\nIf you didn't request access, ignore this email.\n\n— NIA Tech Team`,
  );
}

export async function sendWhatsappCode(toPhone: string, code: string): Promise<void> {
  if (!env.DOUBLETICK_API_KEY) throw new Error("DOUBLETICK_API_KEY is not configured");
  const res = await fetch("https://public.doubletick.io/whatsapp/message/template", {
    method: "POST",
    headers: { Authorization: env.DOUBLETICK_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      messages: [
        {
          from: env.DOUBLETICK_WABA_NUMBER,
          to: toPhone,
          content: {
            templateName: env.WHATSAPP_OTP_TEMPLATE,
            language: "en",
            templateData: { body: { placeholders: [code] }, buttons: [{ type: "URL" }] },
          },
        },
      ],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as { messages?: { status?: string }[] };
  const status = data.messages?.[0]?.status;
  if (!res.ok || !status || !["ENQUEUED", "SENT", "DELIVERED"].includes(status)) {
    throw new Error(`DoubleTick ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
  }
}
