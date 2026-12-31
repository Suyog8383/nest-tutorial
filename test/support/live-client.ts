import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type { OrderChanged } from '../../src/orders/order-events.js';

export type LiveClient = {
  socket: Socket;
  /** Every update so far, oldest first. */
  received: OrderChanged[];
  /** Why the connection ended, or null while it is open. */
  ended: () => string | null;
};

/**
 * What a customer's app does: one live connection. Rejects when the server
 * refuses it. The app must listen on a port. Close the socket after the test.
 */
export async function connectLive(
  app: INestApplication,
  token?: string,
): Promise<LiveClient> {
  const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
  const socket = io(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    auth: token === undefined ? {} : { token },
    reconnection: false,
    // Without this, two clients in one process share a connection.
    forceNew: true,
  });
  const received: OrderChanged[] = [];
  let reason: string | null = null;
  socket.on('order.changed', (update: OrderChanged) => received.push(update));
  socket.on('disconnect', (why) => (reason = why));
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
  } catch (error) {
    socket.close();
    throw error;
  }
  return { socket, received, ended: () => reason };
}
