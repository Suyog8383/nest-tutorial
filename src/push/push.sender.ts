export type PushDevice = { id: number; token: string };

export type PushMessage = {
  title: string;
  body: string;
  /** For the app: which order to open. Firebase allows only text here. */
  data: { orderId: string; status: string };
};

/** `unknown-device`: the app was removed, or its token replaced. */
export type PushResult = 'sent' | 'unknown-device';

/** Its text ends up in Redis and the logs, so it never has a token. */
export class PushError extends Error {
  constructor(
    reason: string,
    /** Our mistake, such as a refused key. Trying again doesn't help. */
    readonly isPermanent: boolean,
  ) {
    super(`The push wasn't sent: ${reason}`);
  }
}

/** Hands one message to the push service. Any other problem throws. */
export abstract class PushSender {
  abstract send(device: PushDevice, message: PushMessage): Promise<PushResult>;
}
