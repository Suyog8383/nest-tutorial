import { cert, initializeApp } from 'firebase-admin/app';
import type { Credential } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import type { Message, Messaging } from 'firebase-admin/messaging';
import { PushError, PushSender } from './push.sender.js';
import type { PushDevice, PushMessage, PushResult } from './push.sender.js';

/** After this, Firebase drops a message for a phone that is still offline. */
const LIFETIME_S = 10 * 60;
const TIMEOUT_MS = 30_000;

const UNKNOWN_DEVICE = [
  'messaging/installation-id-not-registered',
  'messaging/registration-token-not-registered',
];
/** Firebase is busy or broken. Its other answers stay the same next time. */
const TEMPORARY = [
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
  'messaging/internal-error',
  'messaging/server-unavailable',
  'messaging/unknown-error',
];

/** Sends through Firebase Cloud Messaging, which knows Google, Apple and web. */
export class FcmPushSender extends PushSender {
  constructor(private readonly messaging: Pick<Messaging, 'send'>) {
    super();
  }

  override async send(
    { token }: PushDevice,
    message: PushMessage,
  ): Promise<PushResult> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new PushError('no answer', false)),
        TIMEOUT_MS,
      );
    });
    try {
      const sending = this.messaging.send(toFcm(token, message));
      await Promise.race([sending, timeout]);
      return 'sent';
    } catch (error) {
      if (error instanceof PushError) throw error;
      const { code } = error as { code?: string };
      if (code && UNKNOWN_DEVICE.includes(code)) return 'unknown-device';
      // Only the code: Firebase's text can contain the token.
      throw new PushError(code ?? 'unknown problem', isPermanent(error));
    } finally {
      clearTimeout(timer);
    }
  }
}

function isPermanent(error: unknown): boolean {
  const { code, cause } = error as {
    code?: string;
    cause?: { status?: unknown };
  };
  if (code === 'app/invalid-credential') {
    // The same code for a refused key and for no network. Only a refusal has
    // an answer of Google's login server.
    const status = Number(cause?.status);
    return status >= 400 && status < 500 && status !== 429;
  }
  if (!code?.startsWith('messaging/')) return false;
  return !TEMPORARY.includes(code);
}

/** The newest message about an order replaces the one before it. */
function toFcm(fid: string, { title, body, data }: PushMessage): Message {
  const tag = `order-${data.orderId}`;
  // tz-safe: an instant in epoch seconds, which Apple asks for
  const expiresAt = Math.floor(Date.now() / 1000) + LIFETIME_S;
  return {
    fid,
    notification: { title, body },
    data,
    android: {
      priority: 'high',
      ttl: LIFETIME_S * 1000,
      notification: { tag },
    },
    apns: {
      headers: {
        'apns-expiration': String(expiresAt),
        'apns-collapse-id': tag,
      },
    },
    webpush: {
      headers: { TTL: String(LIFETIME_S), Urgency: 'high' },
      notification: { tag, renotify: true },
    },
  };
}

/** Throws when the file isn't a key, so the app doesn't start without one. */
export function createFcmSender(keyFile: string): FcmPushSender {
  return new FcmPushSender(
    getMessaging(initializeApp({ credential: readKey(keyFile) })),
  );
}

function readKey(path: string): Credential {
  try {
    return cert(path);
  } catch {
    // The original error can quote the file, and the file is a secret.
    throw new Error(
      `GOOGLE_APPLICATION_CREDENTIALS isn't a Firebase service account key: ${path}`,
    );
  }
}
