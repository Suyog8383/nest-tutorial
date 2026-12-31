import type { INestApplication } from '@nestjs/common';
import { PushSender } from '../../src/push/push.sender.js';
import type {
  PushDevice,
  PushMessage,
  PushResult,
} from '../../src/push/push.sender.js';

/** Keeps pushes in memory. Test apps never send real ones. */
export class InMemoryPushSender extends PushSender {
  readonly sent: { token: string; message: PushMessage }[] = [];
  /** What the next try for a token does. After that, it works again. */
  private readonly next = new Map<string, Error | PushResult>();

  answerNext(token: string, answer: Error | PushResult): void {
    this.next.set(token, answer);
  }

  clear(): void {
    this.sent.length = 0;
    this.next.clear();
  }

  override async send(
    { token }: PushDevice,
    message: PushMessage,
  ): Promise<PushResult> {
    const answer = this.next.get(token) ?? 'sent';
    this.next.delete(token);
    if (answer instanceof Error) throw answer;
    if (answer === 'sent') this.sent.push({ token, message });
    return answer;
  }
}

/** The pushes this app sent. */
export function pushesOf(app: INestApplication): InMemoryPushSender {
  return app.get<InMemoryPushSender>(PushSender);
}
