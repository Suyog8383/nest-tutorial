import type { INestApplication } from '@nestjs/common';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';

/** The emails this app sent. Test apps never send real ones. */
export function mailboxOf(app: INestApplication): InMemoryMailTransport {
  return app.get<InMemoryMailTransport>(MailTransport);
}
