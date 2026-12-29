import { createHmac } from 'node:crypto';

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/** Makes a JWT by hand, the way an attacker would. */
export function makeJwt(payload: object, secret: string): string {
  const content = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}`;
  const signature = createHmac('sha256', secret)
    .update(content)
    .digest('base64url');
  return `${content}.${signature}`;
}

/** Reads a JWT's payload. It needs no secret: anyone can do this. */
export function readJwt(token: string): Record<string, unknown> {
  const payload = Buffer.from(token.split('.')[1], 'base64url').toString();
  return JSON.parse(payload) as Record<string, unknown>;
}
