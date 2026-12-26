import nodemailer from 'nodemailer';
import { config } from './config.ts';

let transport = nodemailer.createTransport(config.SMTP_URL);

/** For tests: send to a local server on this port instead. */
export function useSmtpPort(port: number): void {
  transport = nodemailer.createTransport(`smtp://127.0.0.1:${port}`);
}

export async function sendMail(mail: { to: string; subject: string; text: string; replyTo?: string }): Promise<void> {
  await transport.sendMail({ from: config.MAIL_FROM, ...mail });
}
