import { SMTPServer } from 'smtp-server';

/** Receives the real emails the system sends, on Mailpit's port. */
export class Inbox {
  private readonly mails: { to: string; body: string }[] = [];
  private readonly server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onData: (stream, session, callback) => {
      let raw = '';
      stream.on('data', (chunk: Buffer) => (raw += chunk.toString()));
      stream.on('end', () => {
        const body = raw.replaceAll(/=\r?\n/g, '').replaceAll('=3D', '=').replaceAll('&amp;', '&');
        for (const { address } of session.envelope.rcptTo) this.mails.push({ to: address, body });
        callback();
      });
    },
  });

  start = () => new Promise<void>((resolve) => this.server.listen(1025, '0.0.0.0', () => resolve()));
  stop = () => new Promise<void>((resolve) => this.server.close(() => resolve()));

  async waitFor(to: string): Promise<string> {
    for (let i = 0; i < 150; i++) {
      const mail = this.mails.find((m) => m.to === to);
      if (mail) return mail.body;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`No email to ${to}`);
  }

  async waitForLink(to: string, containing: string, nth = 1): Promise<string> {
    for (let i = 0; i < 150; i++) {
      const links = this.mails
        .filter((mail) => mail.to === to)
        .flatMap((mail) => mail.body.match(/https?:\/\/[^\s"<>]+/g) ?? [])
        .filter((url) => url.includes(containing));
      const link = links[nth - 1];
      if (link) return link;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`No email to ${to} with a link containing ${containing}`);
  }
}
