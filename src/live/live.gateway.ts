import { WsAuthenticator } from '@nestjs/authentication';
import type { JwtClaims } from '@nestjs/authentication';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { OnGatewayConnection, OnGatewayInit } from '@nestjs/websockets';
import type { DefaultEventsMap, Server, Socket } from 'socket.io';
import { ORDER_CHANGED } from '../orders/order-events.js';
import type { OrderChanged } from '../orders/order-events.js';
import type { User } from '../users/user.js';

type ServerEvents = {
  [ORDER_CHANGED]: (update: OrderChanged) => void;
};
type ConnectionData = { userId: number; expiresAt: number };
type LiveServer = Server<
  DefaultEventsMap,
  ServerEvents,
  DefaultEventsMap,
  ConnectionData
>;
type LiveSocket = Socket<
  DefaultEventsMap,
  ServerEvents,
  DefaultEventsMap,
  ConnectionData
>;

/** Every open connection of one user. */
const userRoom = (userId: number) => `user:${userId}`;

/**
 * Open connections, to tell people about changes at once. Clients only listen:
 * everything that changes data stays a normal request, with all its checks.
 */
@WebSocketGateway({
  // Long-polling would need every request of a client to reach one instance.
  transports: ['websocket'],
  // Room for the access token, and clients send nothing else.
  maxHttpBufferSize: 1024,
})
export class LiveGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer()
  private readonly server!: LiveServer;

  constructor(private readonly authenticator: WsAuthenticator) {}

  /**
   * Guards don't run for a new connection, so check it here. Before the client
   * hears `connect`, not after: it could miss an update in between.
   */
  afterInit(server: LiveServer): void {
    server.use((socket, next) => {
      void this.authenticate(socket).then((isAllowed) =>
        next(isAllowed ? undefined : new Error('Unauthorized')),
      );
    });
  }

  /** No `await` before `join`: the client may already count on updates. */
  handleConnection(socket: LiveSocket): void {
    const { userId, expiresAt } = socket.data;
    void socket.join(userRoom(userId));
    // The token was checked only once, so the connection ends with it. The
    // client connects again with a new token.
    const timer = setTimeout(
      () => socket.disconnect(true),
      expiresAt - Date.now(),
    );
    socket.on('disconnect', () => clearTimeout(timer));
  }

  /** Reaches every open connection of these users, each only once. */
  send(userIds: number[], update: OrderChanged): void {
    // Without any room, socket.io would send it to everybody.
    if (userIds.length === 0) return;
    this.server.to(userIds.map(userRoom)).emit(ORDER_CHANGED, update);
  }

  /** Never throws. */
  private async authenticate(socket: LiveSocket): Promise<boolean> {
    const result = await this.authenticator.authenticateConnection(socket);
    if (!result) return false;
    const { exp } = result.session as JwtClaims;
    // Every token of ours expires. One that doesn't isn't from us.
    if (!exp) return false;
    const { id } = result.user as User;
    socket.data = { userId: id, expiresAt: exp * 1000 };
    return true;
  }
}
