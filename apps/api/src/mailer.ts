import nodemailer from 'nodemailer';
export interface Mail { to: string; subject: string; text: string }
export interface Mailer { send(m: Mail): Promise<void> }
/** Dev/test mailer: keeps messages in memory and logs them. */
export class ConsoleMailer implements Mailer {
  outbox: Mail[] = [];
  async send(m: Mail) { this.outbox.push(m); if (process.env.NODE_ENV !== 'test') console.log(`[mail] to=${m.to} subject=${m.subject}\n${m.text}`); }
}
export class SmtpMailer implements Mailer {
  private t; constructor(url: string, private from: string) { this.t = nodemailer.createTransport(url); }
  async send(m: Mail) { await this.t.sendMail({ from: this.from, ...m }); }
}
export function mailerFromEnv(): Mailer { return process.env.SMTP_URL ? new SmtpMailer(process.env.SMTP_URL, process.env.MAIL_FROM ?? 'Bloom <noreply@localhost>') : new ConsoleMailer(); }
