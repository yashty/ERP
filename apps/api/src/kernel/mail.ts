import nodemailer from 'nodemailer';
import { config } from './config.ts';

const transport = nodemailer.createTransport(config.SMTP_URL);

export async function sendMail(mail: { to: string; subject: string; text: string }): Promise<void> {
  await transport.sendMail({ from: config.MAIL_FROM, ...mail });
}
