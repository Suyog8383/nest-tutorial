import { connect, createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';

/**
 * Stands between an app and the tests' Redis, so a test can take Redis away
 * from one app without stopping the real one.
 */
export class RedisProxy {
  private readonly sockets = new Set<Socket>();
  private readonly server = createServer((socket) => {
    const real = connect(6380, '127.0.0.1');
    for (const [end, other] of [
      [socket, real],
      [real, socket],
    ]) {
      this.sockets.add(end);
      end.on('error', () => {});
      end.on('close', () => {
        this.sockets.delete(end);
        other.destroy();
      });
    }
    socket.pipe(real).pipe(socket);
  });
  private port = 0;

  /** Redis database 1, through this proxy. */
  get url(): string {
    return `redis://127.0.0.1:${this.port}/1`;
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.server.listen(this.port, '127.0.0.1', resolve),
    );
    // Later starts use the same port.
    ({ port: this.port } = this.server.address() as AddressInfo);
  }

  /** Refuses new connections and drops the open ones. */
  async stop(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }

  /** Stays connected, but no answer comes back any more. */
  silence(): void {
    for (const socket of this.sockets) socket.unpipe();
  }
}
