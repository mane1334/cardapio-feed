"use strict";
/* Envio leve de emails de recuperação via Resend API (HTTPS, zero dependências).
 * Quando RESEND_API_KEY não está definida, não falha: o painel /admin gera links de recuperação diretos.
 */
function escHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

class Mailer {
  constructor(cfg = {}) {
    this.apiKey = cfg.apiKey ?? process.env.RESEND_API_KEY ?? "";
    this.from = cfg.from || process.env.RESEND_FROM || "Cardápio em Feed <onboarding@resend.dev>";
    this.fetch = cfg.fetch || globalThis.fetch;
  }

  isConfigured() {
    return Boolean(this.apiKey && this.fetch);
  }

  async sendPasswordReset({ to, restaurantName, resetUrl }) {
    if (!this.isConfigured()) {
      return { sent: false, reason: "no_provider" };
    }
    const safeName = escHtml(restaurantName || "Cardápio em Feed");
    const safeUrl = escHtml(resetUrl);
    const html = `
      <div style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#faf7f0;color:#1b241d;border-radius:16px">
        <h2 style="margin:0 0 12px">Recuperar acesso — ${safeName}</h2>
        <p style="margin:0 0 16px;line-height:1.5">Recebemos um pedido para redefinir a senha da tua conta no painel do restaurante.</p>
        <p style="margin:0 0 20px">
          <a href="${safeUrl}" style="display:inline-block;padding:12px 22px;background:#1f5b3a;color:#ffffff;text-decoration:none;border-radius:999px;font-weight:700">
            Definir nova senha
          </a>
        </p>
        <p style="margin:0 0 8px;font-size:13px;color:#59635b">Este link expira em 30 minutos. Se não pediste isto, podes ignorar este email.</p>
        <p style="margin:0;font-size:12px;color:#7b857d;word-break:break-all">${safeUrl}</p>
      </div>
    `;
    const text = `Recuperar acesso — ${restaurantName || "Cardápio em Feed"}\n\nAbre este link (expira em 30 minutos):\n${resetUrl}\n`;

    const res = await this.fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: this.from,
        to: [to],
        subject: `Recuperar senha — ${restaurantName || "Cardápio em Feed"}`,
        html,
        text
      })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Resend HTTP ${res.status}: ${body.slice(0, 160)}`);
    }
    const json = await res.json().catch(() => ({}));
    return { sent: true, id: json.id || null };
  }
}

async function sendResetEmail(opts) {
  return new Mailer(opts).sendPasswordReset(opts);
}

module.exports = { Mailer, sendResetEmail };
