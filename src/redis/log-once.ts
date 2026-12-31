import type { Logger } from '@nestjs/common';

/**
 * An `error` listener for a Redis connection. Without one, a lost connection
 * could stop the app. It retries every few seconds, so the same message is
 * logged only once.
 */
export function logOnce(logger: Logger): (error: Error) => void {
  let last = '';
  return (error: NodeJS.ErrnoException) => {
    // A refused connection has a code, but no message.
    const message = error.message || String(error.code);
    if (message !== last) logger.warn(message);
    last = message;
  };
}
