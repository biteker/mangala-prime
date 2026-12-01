import { BadRequestException, Optional, UseFilters } from '@nestjs/common';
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
import { LobbyService } from './lobby.service';
import { InviteDto } from './dto/invite.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type {
  LobbyInviteSendPayload,
  LobbyInviteResponsePayload,
} from '@mangala/shared';
import { SlidingWindowLimiter } from '../common/guards/sliding-window-limiter';
import { SchoolIpCacheService } from '../common/guards/school-ip-cache.service';
import { AppLoggerService } from '../common/logger/app-logger.service';
import { WsExceptionFilter } from '../common/filters/ws-exception.filter';

interface LobbySocketData {
  userId?: string;
  username?: string;
  ip?: string;
}

export type AuthenticatedLobbySocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  LobbySocketData
>;

@UseFilters(WsExceptionFilter)
@WebSocketGateway({ namespace: '/lobby' })
export class LobbyGateway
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
    private readonly lobbyService: LobbyService,
    private readonly jwtService: JwtService,
    @Optional() private readonly appLogger?: AppLoggerService,
    @Optional() private readonly schoolIpCache?: SchoolIpCacheService,
  ) {}

  afterInit(server: Server): void {
    this.lobbyService.setServer(server);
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

  private extractHandshakeToken(client: Socket): string | null {
    const authToken = (client.handshake.auth as { token?: unknown } | undefined)
      ?.token;
    const queryToken = (
      client.handshake.query as { token?: unknown } | undefined
    )?.token;
    const rawToken =
      typeof authToken === 'string'
        ? authToken
        : typeof queryToken === 'string'
          ? queryToken
          : null;

    if (!rawToken) {
      return null;
    }

    return rawToken.startsWith('Bearer ') ? rawToken.substring(7) : rawToken;
  }

  async handleConnection(client: AuthenticatedLobbySocket): Promise<void> {
    try {
      const ip = this.extractClientIp(client);
      const isSchoolIp = await this.schoolIpCache?.isTrustedSchoolIp(ip);
      const limiter = isSchoolIp
        ? this.schoolConnectionLimiter
        : this.connectionLimiter;
      if (!limiter.tryConsume(ip)) {
        this.appLogger?.warn(
          'WS_CONNECTION_RATE_LIMITED',
          'Lobby WS bağlantı limiti aşıldı',
          { context: 'LobbyGateway', socketId: client.id, ip },
        );
        client.disconnect(true);
        return;
      }

      const token = this.extractHandshakeToken(client);
      if (!token) {
        this.appLogger?.warn('WS_AUTH_REJECTED', 'Lobby missing WS token', {
          context: 'LobbyGateway',
          socketId: client.id,
          ip,
        });
        client.disconnect(true);
        return;
      }

      const payload = await this.jwtService.verifyAsync<{
        sub: string;
        username: string;
      }>(token);

      const userId = payload.sub;
      const username = payload.username;

      client.data = { userId, username, ip };

      await this.lobbyService.addUser(userId, username, client.id, ip);

      // Bağlanan istemciye lobi çevrimiçi kullanıcı listesini gönder
      const onlineUsers = this.lobbyService.getOnlineUsers().map((u) => ({
        userId: u.userId,
        username: u.username,
        status: u.status,
        elo: u.elo,
      }));
      client.emit('lobby:init_users', onlineUsers);

      // Diğer herkese lobiye girdiğini duyur
      const elo = await this.getPlayerElo(userId);
      client.broadcast.emit('lobby:user_status', {
        userId,
        status: 'lobby',
        username,
        elo,
      });
    } catch {
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: AuthenticatedLobbySocket): Promise<void> {
    const userId = await this.lobbyService.removeUser(client.id);
    if (userId) {
      this.server.emit('lobby:user_status', {
        userId,
        status: 'offline',
      });
    }
  }

  @SubscribeMessage('lobby:queue_join')
  async handleQueueJoin(
    @ConnectedSocket() client: AuthenticatedLobbySocket,
  ): Promise<void> {
    const userId = client.data.userId;
    const ip = client.data.ip || '127.0.0.1';
    if (!userId) {
      client.disconnect(true);
      return;
    }

    const result = await this.lobbyService.joinQueue(userId, client.id, ip);

    if (!result.success && result.error) {
      client.emit('lobby:error', {
        error: result.error,
      });
      return;
    }

    // Eşleşme olduysa her iki oyuncuya game:match_found gönder
    if (result.matchDetails) {
      const { matchId, player1, player2 } = result.matchDetails;

      const p1User = this.lobbyService.getOnlineUser(player1.userId);
      const p2User = this.lobbyService.getOnlineUser(player2.userId);

      const p1Elo = p1User ? await this.getPlayerElo(player1.userId) : 1000;
      const p2Elo = p2User ? await this.getPlayerElo(player2.userId) : 1000;

      // Player 1'e haber ver
      this.server.to(player1.socketId).emit('game:match_found', {
        matchId,
        opponentUsername: player2.username,
        opponentElo: p2Elo,
        yourColor: 0,
      });

      // Player 2'e haber ver
      this.server.to(player2.socketId).emit('game:match_found', {
        matchId,
        opponentUsername: player1.username,
        opponentElo: p1Elo,
        yourColor: 1,
      });
    }
  }

  @SubscribeMessage('lobby:queue_leave')
  handleQueueLeave(@ConnectedSocket() client: AuthenticatedLobbySocket): void {
    const userId = client.data.userId;
    if (!userId) {
      client.disconnect(true);
      return;
    }

    this.lobbyService.leaveQueue(userId);
  }

  @SubscribeMessage('lobby:invite_send')
  async handleInviteSend(
    @ConnectedSocket() client: AuthenticatedLobbySocket,
    @MessageBody() payload: LobbyInviteSendPayload,
  ): Promise<void> {
    const userId = client.data.userId;
    if (!userId) {
      client.disconnect(true);
      return;
    }

    // DTO Validasyonu
    const inviteDto = plainToInstance(InviteDto, payload);
    const errors = await validate(inviteDto);
    if (errors.length > 0) {
      client.emit('lobby:error', {
        error: {
          code: 'INVALID_PARAMS',
          message: 'Geçersiz davet parametreleri.',
        },
      });
      return;
    }

    const sent = await this.lobbyService.sendInvite(
      userId,
      payload.targetUserId,
    );
    if (sent) {
      const target = this.lobbyService.getOnlineUser(payload.targetUserId);
      if (target) {
        this.server.to(target.socketId).emit('lobby:invite_send', {
          inviterUserId: userId,
        });
      }
    }
  }

  @SubscribeMessage('lobby:invite_response')
  async handleInviteResponse(
    @ConnectedSocket() client: AuthenticatedLobbySocket,
    @MessageBody() payload: LobbyInviteResponsePayload,
  ): Promise<void> {
    const userId = client.data.userId;
    if (!userId) {
      client.disconnect(true);
      return;
    }

    if (!payload || !payload.inviterUserId) {
      throw new BadRequestException({
        code: 'INVALID_PARAMS',
        message: 'Geçersiz parametreler.',
      });
    }

    const matchResult = await this.lobbyService.handleInviteResponse(
      payload.inviterUserId,
      userId,
      payload.accepted,
    );

    if (matchResult) {
      if (
        payload.accepted &&
        matchResult.matchId &&
        matchResult.player1 &&
        matchResult.player2
      ) {
        const p1Elo = await this.getPlayerElo(matchResult.player1.userId);
        const p2Elo = await this.getPlayerElo(matchResult.player2.userId);

        // Davet edene (p1) maç bulundu
        this.server.to(matchResult.player1.socketId).emit('game:match_found', {
          matchId: matchResult.matchId,
          opponentUsername: matchResult.player2.username,
          opponentElo: p2Elo,
          yourColor: 0,
        });

        // Kabul edene (p2) maç bulundu
        this.server.to(matchResult.player2.socketId).emit('game:match_found', {
          matchId: matchResult.matchId,
          opponentUsername: matchResult.player1.username,
          opponentElo: p1Elo,
          yourColor: 1,
        });
      } else {
        // Reddedildi, davet edene bildir
        const inviter = this.lobbyService.getOnlineUser(payload.inviterUserId);
        if (inviter) {
          this.server.to(inviter.socketId).emit('lobby:invite_response', {
            targetUserId: userId,
            accepted: false,
          });
        }
      }
    }
  }

  // --- Helpers ---

  private async getPlayerElo(userId: string): Promise<number> {
    return this.lobbyService.getPlayerElo(userId);
  }
}
