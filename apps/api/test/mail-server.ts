import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { useSmtpPort } from '../src/kernel/mail.ts';

/** A real SMTP server on a free port, so test files can run side by side. */
export class MailServer {
  readonly inbox: string[] = [];
  down = false;
  private readonly server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onMailFrom: (_address, _session, callback) =>
      callback(this.down ? new Error('mail server is down') : null),
    onData: (stream, session, callback) => {
      let raw = '';
      stream.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      stream.on('end', () => {
        // Undo quoted-printable line wrapping so links can be compared.
        const text = raw.replaceAll(/=\r?\n/g, '').replaceAll('=3D', '=');
        this.inbox.push(`${session.envelope.rcptTo.map((to) => to.address).join()}\n${text}`);
        callback();
      });
    },
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    useSmtpPort((this.server.server.address() as AddressInfo).port);
  }

  stop = () => new Promise<void>((resolve) => this.server.close(() => resolve()));
}
