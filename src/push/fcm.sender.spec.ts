import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message, Messaging } from 'firebase-admin/messaging';
import { createFcmSender, FcmPushSender } from './fcm.sender.js';
import { PushError } from './push.sender.js';

const device = { id: 7, token: 'secret-token' };
const message = {
  title: 'Order #12 is accepted',
  body: 'Spice Route is preparing your food.',
  data: { orderId: '12', status: 'accepted' },
};

const failWith = (code: string, more: object = {}) =>
  Object.assign(new Error(`secret-token: ${code}`), { code, ...more });

describe('FcmPushSender', () => {
  const send = vi.fn<(message: Message) => Promise<string>>();
  const sender = new FcmPushSender({ send } as unknown as Messaging);
  const errorOf = async (failure: Error) => {
    send.mockRejectedValueOnce(failure);
    const error: unknown = await sender.send(device, message).catch((e) => e);
    expect(error).toBeInstanceOf(PushError);
    return error as PushError;
  };

  beforeEach(() => send.mockReset());
  afterEach(() => vi.useRealTimers());

  it('sends the message to one device', async () => {
    send.mockResolvedValueOnce('projects/example/messages/1');

    expect(await sender.send(device, message)).toBe('sent');

    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        fid: 'secret-token',
        notification: { title: message.title, body: message.body },
        data: message.data,
      }),
    );
  });

  it('lets the message live for 10 minutes, on every kind of device', async () => {
    vi.useFakeTimers({ now: 1_000_000_000_000 });
    send.mockResolvedValueOnce('id');

    await sender.send(device, message);

    const [[sent]] = send.mock.calls;
    expect(sent.android?.ttl).toBe(600_000);
    expect(sent.webpush?.headers?.TTL).toBe('600');
    expect(sent.apns?.headers?.['apns-expiration']).toBe('1000000600');
  });

  it('replaces an older message about the same order', async () => {
    send.mockResolvedValueOnce('id');

    await sender.send(device, message);

    const [[sent]] = send.mock.calls;
    expect(sent.android?.notification?.tag).toBe('order-12');
    expect(sent.webpush?.notification?.tag).toBe('order-12');
    expect(sent.apns?.headers?.['apns-collapse-id']).toBe('order-12');
  });

  it.each([
    'messaging/installation-id-not-registered',
    'messaging/registration-token-not-registered',
  ])('says unknown-device when FCM answers UNREGISTERED (%s)', async (code) => {
    send.mockRejectedValueOnce(failWith(code));

    expect(await sender.send(device, message)).toBe('unknown-device');
  });

  it.each([
    failWith('messaging/message-rate-exceeded'),
    failWith('messaging/device-message-rate-exceeded'),
    failWith('messaging/internal-error'),
    failWith('messaging/server-unavailable'),
    failWith('messaging/unknown-error'),
    failWith('app/network-timeout'),
    failWith('app/network-error'),
    // Google's login server didn't answer.
    failWith('app/invalid-credential', { cause: new Error('ECONNREFUSED') }),
    failWith('app/invalid-credential', { cause: { status: 503 } }),
    new Error('secret-token'),
  ])('may be tried again after %s', async (failure) => {
    expect((await errorOf(failure)).isPermanent).toBe(false);
  });

  it.each([
    // Google's login server refused our key.
    failWith('app/invalid-credential', { cause: { status: 400 } }),
    failWith('messaging/authentication-error'),
    failWith('messaging/mismatched-credential'),
    failWith('messaging/third-party-auth-error'),
    failWith('messaging/invalid-argument'),
  ])('gives up at once after %s', async (failure) => {
    expect((await errorOf(failure)).isPermanent).toBe(true);
  });

  it("keeps the token out of the error's text", async () => {
    const error = await errorOf(failWith('messaging/internal-error'));

    expect(error.message).toContain('messaging/internal-error');
    expect(error.message + error.stack).not.toContain('secret-token');
    expect(error.cause).toBeUndefined();
  });

  it('stops waiting when Firebase never answers', async () => {
    vi.useFakeTimers();
    send.mockReturnValueOnce(new Promise(() => {}));

    const result = sender.send(device, message).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(await result).toMatchObject({ isPermanent: false });
  });
});

describe('createFcmSender', () => {
  it('refuses a file that is missing', () => {
    expect(() => createFcmSender('/nowhere/key.json')).toThrow(
      'GOOGLE_APPLICATION_CREDENTIALS',
    );
  });

  it('never shows the text of a broken key file', () => {
    const folder = mkdtempSync(join(tmpdir(), 'key-'));
    const path = join(folder, 'key.json');
    writeFileSync(path, 'very-secret-text');

    let error: unknown;
    try {
      createFcmSender(path);
    } catch (e) {
      error = e;
    } finally {
      rmSync(folder, { recursive: true });
    }

    expect((error as Error).message).toContain(
      'GOOGLE_APPLICATION_CREDENTIALS',
    );
    expect((error as Error).cause).toBeUndefined();
    expect(String((error as Error).stack)).not.toContain('very-secret');
  });
});
