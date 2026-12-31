export type PushDevice = { id: number; token: string };

export type PushMessage = {
  title: string;
  body: string;
  /** For the app: which order to open. Firebase allows only text here. */
  data: { orderId: string; status: string };
};

/** `unknown-device`: the app was removed, or its token replaced. */
export type PushResult = 'sent' | 'unknown-device';

/** Hands one message to the push service. Any other problem throws. */
export abstract class PushSender {
  abstract send(device: PushDevice, message: PushMessage): Promise<PushResult>;
}
