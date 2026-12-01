import { Optional, UseFilters } from '@nestjs/common';
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket, type DefaultEventsMap } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import type { TournamentWatchPayload } from '@mangala/shared';
import { TournamentService } from './tournament.service';
import { WsExceptionFilter } from '../common/filters/ws-exception.filter';
import { SlidingWindowLimiter } from '../common/guards/sliding-window-limiter';
import { SchoolIpCacheService } from '../common/guards/school-ip-cache.service';
import { AppLoggerService } from '../common/logger/app-logger.service';

interface TournamentSocketData {
  userId?: string;
  username?: string;
}

export type AuthenticatedTournamentSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  TournamentSocketData
>;

@UseFilters(WsExceptionFilter)
@WebSocketGateway({ namespace: '/tournament' })
export class TournamentGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit
{
  @WebSocketServer()
  server!: Server;

  private readonly connectionLimiter = new SlidingWindowLimiter(120, 60_000);
  private readonly schoolConnectionLimiter = new SlidingWindowLimiter(
    1200,
    60_000,
  );

  constructor(
    private readonly tournamentService: TournamentService,
    private readonly jwtService: JwtService,
    @Optional() private readonly appLogger?: AppLoggerService,
    @Optional() private readonly schoolIpCache?: SchoolIpCacheService,
  ) {}

  afterInit(server: Server): void {
    this.tournamentService.setServer(server);
  }

  private extractToken(client: Socket): string | null {
    const authToken = (client.handshake.auth as { token?: unknown } | undefined)
      ?.token;
    if (typeof authToken === 'string' && authToken.length > 0) {
      return authToken.startsWith('Bearer ')
        ? authToken.substring(7)
        : authToken;
    }
    return null;
  }

  private extractClientIp(client: Socket): string {
    const forwardedFor = client.handshake.headers?.['x-forwarded-for'];
    const realIp = client.handshake.headers?.['x-real-ip'];
    let ip =
      typeof forwardedFor === 'string'
        ? forwardedFor.split(',')[0].trim()
        : typeof realIp === 'string'
          ? realIp.trim()
          : client.handshake.address ||
            client.conn?.remoteAddress ||
            '127.0.0.1';

    if (ip.startsWith('::ffff:')) {
      ip = ip.substring(7);
    }
    return ip;
  }

  async handleConnection(client: AuthenticatedTournamentSocket): Promise<void> {
    const ip = this.extractClientIp(client);
    const isSchoolIp = await this.schoolIpCache?.isTrustedSchoolIp(ip);
    const limiter = isSchoolIp
      ? this.schoolConnectionLimiter
      : this.connectionLimiter;
    if (!limiter.tryConsume(ip)) {
      this.appLogger?.warn(
        'WS_CONNECTION_RATE_LIMITED',
        'Tournament WS bağlantı limiti aşıldı',
        { context: 'TournamentGateway', socketId: client.id, ip },
      );
      client.disconnect(true);
      return;
    }

    const token = this.extractToken(client);
    if (!token) {
      this.appLogger?.warn('WS_AUTH_REJECTED', 'Tournament missing WS token', {
        context: 'TournamentGateway',
        socketId: client.id,
        ip,
      });
      client.disconnect(true);
      return;
    }

    try {
      const payload = this.jwtService.verify<{ sub: string; username: string }>(
        token,
      );
      client.data.userId = payload.sub;
      client.data.username = payload.username;
      this.tournamentService.registerUserSocket(payload.sub, client.id);
    } catch {
      client.disconnect(true);
    }
  }

  handleDisconnect(client: AuthenticatedTournamentSocket): void {
    if (client.data.userId) {
      this.tournamentService.unregisterUserSocket(
        client.data.userId,
        client.id,
      );
    }
  }

  @SubscribeMessage('tournament:watch')
  async handleWatch(
    @ConnectedSocket() client: AuthenticatedTournamentSocket,
    @MessageBody() payload: TournamentWatchPayload,
  ): Promise<void> {
    if (payload?.tournamentId) {
      await client.join(`tournament:${payload.tournamentId}`);
    }
  }

  @SubscribeMessage('tournament:unwatch')
  async handleUnwatch(
    @ConnectedSocket() client: AuthenticatedTournamentSocket,
    @MessageBody() payload: TournamentWatchPayload,
  ): Promise<void> {
    if (payload?.tournamentId) {
      await client.leave(`tournament:${payload.tournamentId}`);
    }
  }
}
