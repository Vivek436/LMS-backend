import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

/**
 * Sends email through SMTP when SMTP_HOST is configured.
 * Without SMTP (local development) the message is written to the server log instead,
 * so reset/verification links can still be used.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: nodemailer.Transporter | null;
  private readonly from: string;

  constructor(private readonly config: ConfigService) {
    const host = config.get<string>('SMTP_HOST');
    this.from = config.get<string>('MAIL_FROM') || 'LMS <no-reply@lms.local>';
    if (host) {
      const port = Number(config.get('SMTP_PORT') || 587);
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure: String(config.get('SMTP_SECURE') ?? (port === 465)) === 'true',
        auth: config.get('SMTP_USER')
          ? { user: config.get<string>('SMTP_USER'), pass: config.get<string>('SMTP_PASS') }
          : undefined,
      });
    } else {
      this.transporter = null;
    }
  }

  get frontendUrl(): string {
    return (this.config.get<string>('FRONTEND_URL') || 'http://localhost:3000').replace(/\/+$/, '');
  }

  /** Never throws: a mail failure must not break the request that triggered it. */
  async send(to: string, subject: string, text: string, html?: string): Promise<boolean> {
    if (!this.transporter) {
      if (this.config.get('NODE_ENV') !== 'production') {
        this.logger.log(`[dev mail] To: ${to} | ${subject}\n${text}`);
      } else {
        this.logger.warn(`SMTP not configured; email "${subject}" was not sent`);
      }
      return false;
    }
    try {
      await this.transporter.sendMail({ from: this.from, to, subject, text, html });
      return true;
    } catch (err: any) {
      this.logger.error(`Failed to send "${subject}": ${err?.message || err}`);
      return false;
    }
  }

  private layout(title: string, body: string, ctaLabel: string, ctaUrl: string) {
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    return `<!doctype html><html><body style="margin:0;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:32px">
<tr><td>
<h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>
<p style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 24px">${esc(body)}</p>
<a href="${esc(ctaUrl)}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">${esc(ctaLabel)}</a>
<p style="font-size:12px;color:#64748b;margin:24px 0 0;word-break:break-all">Or open this link: ${esc(ctaUrl)}</p>
</td></tr></table></td></tr></table></body></html>`;
  }

  sendPasswordReset(to: string, name: string, token: string) {
    const url = `${this.frontendUrl}/reset-password?token=${token}`;
    const body = `Hi ${name}, we received a request to reset your password. The link is valid for 1 hour. If you did not ask for this, you can ignore this email.`;
    return this.send(to, 'Reset your password', `${body}\n\n${url}`, this.layout('Reset your password', body, 'Reset password', url));
  }

  sendEmailVerification(to: string, name: string, token: string) {
    const url = `${this.frontendUrl}/verify-email?token=${token}`;
    const body = `Hi ${name}, please confirm your email address. The link is valid for 48 hours.`;
    return this.send(to, 'Verify your email', `${body}\n\n${url}`, this.layout('Verify your email', body, 'Verify email', url));
  }

  sendAccountInvite(to: string, name: string, token: string) {
    const url = `${this.frontendUrl}/reset-password?token=${token}`;
    const body = `Hi ${name}, an account has been created for you. Set your password to sign in. The link is valid for 48 hours.`;
    return this.send(to, 'Your account is ready', `${body}\n\n${url}`, this.layout('Your account is ready', body, 'Set password', url));
  }
}
