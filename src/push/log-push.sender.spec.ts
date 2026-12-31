import { Logger } from '@nestjs/common';
import { LogPushSender } from './log-push.sender.js';

describe('LogPushSender', () => {
  it('logs the device and the title, never the token', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

    const result = await new LogPushSender().send(
      { id: 7, token: 'secret-token' },
      {
        title: 'Order #1 is accepted',
        body: 'Spice Route is cooking',
        data: { orderId: '1', status: 'accepted' },
      },
    );

    expect(result).toBe('sent');
    const text = log.mock.calls.flat().join();
    expect(text).toContain('device 7: Order #1 is accepted');
    expect(text).not.toContain('secret-token');
  });
});
