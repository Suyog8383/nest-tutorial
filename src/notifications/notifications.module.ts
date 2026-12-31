import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { FileTemplateEngine, MailModule, SmtpTransport } from '@nestjs/mail';
import type { Env } from '../config/env.js';
import { QueuesModule } from '../redis/queues.module.js';
import { AdminMail } from './admin.mail.js';
import { EMAILS_QUEUE } from './email-job.js';
import { EmailsHandler } from './emails.handler.js';
import { EmailsProcessor } from './emails.processor.js';
import { NotificationsRepository } from './notifications.repository.js';
import { NotificationsService } from './notifications.service.js';
import { OrderMail } from './order.mail.js';

@Module({
  imports: [
    QueuesModule,
    BullModule.registerQueue({ name: EMAILS_QUEUE }),
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        transport: new SmtpTransport({
          url: config.get('SMTP_URL', { infer: true }),
          pool: true,
        }),
        templates: new FileTemplateEngine({
          dir: join(import.meta.dirname, 'templates'),
          layout: 'layout',
        }),
        from: config.get('MAIL_FROM', { infer: true }),
      }),
    }),
  ],
  providers: [
    NotificationsService,
    NotificationsRepository,
    EmailsHandler,
    EmailsProcessor,
    OrderMail,
    AdminMail,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
