import { Injectable, Logger } from '@nestjs/common';
import { PushSender } from './push.sender.js';
import type { PushDevice, PushMessage, PushResult } from './push.sender.js';

/** Writes a line in the log instead of sending. Needs no Firebase. */
@Injectable()
export class LogPushSender extends PushSender {
  private readonly logger = new Logger(LogPushSender.name);

  override send(
    { id }: PushDevice,
    { title }: PushMessage,
  ): Promise<PushResult> {
    this.logger.log(`Push to device ${id}: ${title}`);
    return Promise.resolve('sent');
  }
}
