import type { ThrottlerOptions } from '@nestjs/throttler';
import { throttling } from './throttling.js';

describe('The account limit', () => {
  const account = (throttling as ThrottlerOptions[]).find(
    ({ name }) => name === 'account',
  );
  /** Requests with the same key share one count. */
  const keyOf = (email: string, ip: string) =>
    account?.getTracker?.({ body: { email }, ip }, undefined as never);

  it('counts two IP addresses apart', () => {
    const home = keyOf('asha@example.com', '203.0.113.7');

    expect(home).toBeTruthy();
    expect(keyOf('asha@example.com', '203.0.113.8')).not.toBe(home);
    expect(keyOf('asha@example.com', '203.0.113.7')).toBe(home);
  });

  it('counts two emails apart', () => {
    expect(keyOf('asha@example.com', '203.0.113.7')).not.toBe(
      keyOf('ravi@example.com', '203.0.113.7'),
    );
  });
});
