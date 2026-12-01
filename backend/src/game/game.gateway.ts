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
import { GameService } from './game.service';
import { MoveDto } from './dto/move.dto';
import { RematchOfferDto, RematchResponseDto } from './dto/rematch.dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type {
  GameMovePayload,
  GameReconnectPayload,
  GameChatTogglePayload,
  GameMessagePayload,
  GameRematchOfferPayload,
  GameRematchResponsePayload,
  ClientDiagnosticPayload,
  SystemLogMetadataValue,
} from '@mangala/shared';
import { GameEndReason } from '@mangala/shared';
import { SlidingWindowLimiter } from '../common/guards/sliding-window-limiter';
import { SchoolIpCacheService } from '../common/guards/school-ip-cache.service';
import { WsExceptionFilter } from '../common/filters/ws-exception.filter';
import { AppLoggerService } from '../common/logger/app-logger.service';
import { ClientDiagnosticDto } from '../common/dto/client-diagnostic.dto';

interface GameSocketData {
  userId?: string;
  username?: string;
}

export type AuthenticatedGameSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  GameSocketData
>;

@UseFilters(WsExceptionFilter)
@WebSocketGateway({ namespace: '/game' })
export class GameGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit
{
  @WebSocketServer()
  server!: Server;

  private readonly connectionLimiter = new SlidingWindowLimiter(120, 60_000);
  private readonly schoolConnectionLimiter = new SlidingWindowLimiter(
    1200,
    60_000,
  );
  private readonly moveLimiter = new SlidingWindowLimiter(10, 5_000);
  private readonly chatLimiter = new SlidingWindowLimiter(5, 10_000);
  private readonly rematchLimiter = new SlidingWindowLimiter(5, 10_000);
  private readonly diagnosticLimiter = new SlidingWindowLimiter(10, 60_000);

  constructor(
    private readonly gameService: GameService,
    private readonly jwtService: JwtService,
    @Optional() private readonly appLogger?: AppLoggerService,
    @Optional() private readonly schoolIpCache?: SchoolIpCacheService,
  ) {}

  afterInit(server: Server): void {
    this.gameService.setServer(server);
  }

  /**
   * Soket bağlantısındaki kullanıcı kimliğini döndürür.
   * handleConnection'daki asenkron JWT doğrulaması henüz tamamlanmadan
   * gelen ilk mesajlarda (yarış koşulu) handshake token'ını doğrulayarak kurtarır.
   */
  private async ensureAuthenticatedUser(
    client: AuthenticatedGameSocket,
  ): Promise<string | null> {
    if (client.data?.userId) {
      return client.data.userId;
    }

    const token = this.extractHandshakeToken(client);
    if (!token) {
      this.appLogger?.warn('WS_AUTH_REJECTED', 'Missing handshake token', {
        context: 'GameGateway',
        socketId: client.id,
        ip: this.extractClientIp(client),
      });
      client.disconnect(true);
      return null;
    }

    try {
      const payload = await this.jwtService.verifyAsync<{
        sub: string;
        username: string;
      }>(token);
      if (!payload?.sub) {
        this.appLogger?.warn('WS_AUTH_REJECTED', 'Token missing sub claim', {
          context: 'GameGateway',
          socketId: client.id,
          ip: this.extractClientIp(client),
        });
        client.disconnect(true);
        return null;
      }

      client.data = {
        userId: payload.sub,
        username: payload.username,
      };
      return payload.sub;
    } catch (error) {
      this.appLogger?.warn('WS_AUTH_REJECTED', 'Invalid or expired WS JWT', {
        context: 'GameGateway',
        socketId: client.id,
        ip: this.extractClientIp(client),
        metadata: {
          reason: error instanceof Error ? error.message : 'JWT_VERIFY_FAILED',
        },
      });
      client.disconnect(true);
      return null;
    }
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
    const authToken = (
      client.handshake?.auth as { token?: unknown } | undefined
    )?.token;
    const queryToken = (
      client.handshake?.query as { token?: unknown } | undefined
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

  async handleConnection(client: AuthenticatedGameSocket): Promise<void> {
    try {
      const ip = this.extractClientIp(client);
      const isSchoolIp = await this.schoolIpCache?.isTrustedSchoolIp(ip);
      const limiter = isSchoolIp
        ? this.schoolConnectionLimiter
        : this.connectionLimiter;
      if (!limiter.tryConsume(ip)) {
        this.appLogger?.warn(
          'WS_CONNECTION_RATE_LIMITED',
          'Game WS bağlantı limiti aşıldı',
          { context: 'GameGateway', socketId: client.id, ip },
        );
        client.disconnect(true);
        return;
      }

      const userId = await this.ensureAuthenticatedUser(client);
      if (!userId) {
        return;
      }

      // Oyuncuyu varsa aktif odasına bağla
      await this.gameService.handlePlayerConnect(userId, client.id);

      // Kullanıcının odası varsa socket odasına katılması gerek
      const room = this.gameService.getRoomForUser(userId);
      if (room) {
        await client.join(room.matchId);
      }
    } catch {
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: AuthenticatedGameSocket): Promise<void> {
    const disconnectResult = await this.gameService.handlePlayerDisconnect(
      client.id,
    );
    if (disconnectResult) {
      const { matchId, userId } = disconnectResult;

      // Diğer oyuncuya bağlantı koptu bilgisi gitmeli
      this.server.to(matchId).emit('game:player_disconnected', {
        playerId: userId,
        reconnectWindowSecs: 60,
      });
    }
  }

  @SubscribeMessage('game:move')
  async handleMove(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: GameMovePayload,
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) {
      return;
    }

    if (!this.moveLimiter.tryConsume(userId)) {
      this.appLogger?.warn('WS_RATE_LIMITED', 'Move rate limit exceeded', {
        context: 'GameGateway',
        userId,
        socketId: client.id,
        matchId: payload?.matchId,
      });
      client.emit('game:error', {
        error: {
          code: 'RATE_LIMITED',
          message: 'Çok fazla hamle isteği. Lütfen biraz bekleyin.',
        },
      });
      return;
    }

    // 1. DTO ve Validasyon
    const moveDto = plainToInstance(MoveDto, payload);
    const errors = await validate(moveDto);
    if (errors.length > 0) {
      this.appLogger?.warn('WS_DTO_VALIDATION_FAILED', 'Invalid move DTO', {
        context: 'GameGateway',
        userId,
        socketId: client.id,
        matchId: payload?.matchId,
      });
      const room = this.gameService.getRoom(payload.matchId);
      client.emit('game:error', {
        error: {
          code: 'INVALID_MOVE',
          message: 'Geçersiz hamle parametreleri.',
        },
        board: room?.board,
      });
      return;
    }

    // 2. İş mantığı validasyonu (sıra, kuyu sahipliği, dolu olması vb.)
    const validation = await this.gameService.validateMove(
      userId,
      client.id,
      payload,
    );
    if (!validation.valid) {
      client.emit('game:error', {
        error: {
          code: 'INVALID_MOVE',
          message: validation.reason || 'Geçersiz hamle.',
        },
        board: validation.currentBoard,
      });
      return;
    }

    // 3. Hamleyi işle
    const result = await this.gameService.processMove(payload);

    if (result.gameOver) {
      this.server.to(payload.matchId).emit('game:game_over', {
        matchId: payload.matchId,
        winnerId: result.winnerId,
        reason: GameEndReason.NORMAL,
        p1EloChange: result.p1EloChange,
        p2EloChange: result.p2EloChange,
        finalBoard: result.newBoard,
      });
    } else {
      this.server.to(payload.matchId).emit('game:state_update', {
        matchId: payload.matchId,
        board: result.newBoard,
        nextPlayerId: result.nextPlayerId,
        turnTimeLeft: this.gameService.getTurnTimeLimit(),
        player1Id: result.player1Id,
        player2Id: result.player2Id,
        seq: result.seq,
        lastMove: result.lastMove,
      });
    }
  }

  @SubscribeMessage('game:reconnect')
  async handleReconnect(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: GameReconnectPayload,
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) {
      return;
    }

    if (!payload || !payload.matchId) {
      throw new BadRequestException({
        code: 'INVALID_PARAMS',
        message: 'Geçersiz parametreler.',
      });
    }

    const room = await this.gameService.handleReconnect(
      userId,
      payload.matchId,
      client.id,
    );

    if (client.rooms) {
      for (const existingRoom of client.rooms) {
        if (existingRoom !== client.id && existingRoom !== payload.matchId) {
          await client.leave(existingRoom);
        }
      }
    }

    await client.join(payload.matchId);

    const opponentUsername =
      userId === room.player1Id ? room.player2Username : room.player1Username;
    const nextPlayerId =
      room.currentPlayer === 0 ? room.player1Id : room.player2Id;
    const yourColor: 0 | 1 = userId === room.player1Id ? 0 : 1;

    client.emit('game:reconnect_ack', {
      board: room.board,
      nextPlayerId,
      turnTimeLeft: room.turnTimeLeft,
      matchId: room.matchId,
      opponentUsername,
      yourColor,
      player1Id: room.player1Id,
      player2Id: room.player2Id,
      seq: room.seq,
      ...(room.tournamentMeta
        ? {
            tournamentId: room.tournamentMeta.tournamentId,
            setNumber: room.tournamentMeta.setNumber,
            setsPerMatch: room.tournamentMeta.setsPerMatch,
          }
        : {}),
    });

    // Rakip istemcinin oda bağlantısını ve güncel hamle sırasını anlık görmesini sağla
    if (typeof client.to === 'function') {
      client.to(payload.matchId)?.emit('game:state_update', {
        matchId: room.matchId,
        board: room.board,
        nextPlayerId,
        turnTimeLeft: room.turnTimeLeft,
        player1Id: room.player1Id,
        player2Id: room.player2Id,
        seq: room.seq,
        lastMove: null,
      });
    }
  }

  @SubscribeMessage('game:abandon')
  async handleAbandon(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: { matchId: string },
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) {
      return;
    }

    if (!payload || !payload.matchId) {
      throw new BadRequestException({
        code: 'INVALID_PARAMS',
        message: 'Geçersiz parametreler.',
      });
    }

    await this.gameService.handleAbandon(payload.matchId, userId);
  }

  @SubscribeMessage('game:chat_toggle')
  async handleChatToggle(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: GameChatTogglePayload,
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) return;

    if (!payload || !payload.matchId) return;

    const room = this.gameService.getRoom(payload.matchId);
    if (!room || (room.player1Id !== userId && room.player2Id !== userId)) {
      this.appLogger?.warn(
        'UNAUTHORIZED_CHAT_TOGGLE',
        'Yetkisiz sohbet ayarı değişikliği engellendi',
        {
          context: 'GameGateway',
          userId,
          socketId: client.id,
          matchId: payload.matchId,
        },
      );
      return;
    }

    this.gameService.toggleChat(payload.matchId, userId, payload.chatEnabled);

    // Diğer oyuncuyu bilgilendir
    client.to(payload.matchId).emit('game:chat_toggle', {
      matchId: payload.matchId,
      chatEnabled: payload.chatEnabled,
    });
  }

  @SubscribeMessage('game:message')
  async handleChatMessage(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: GameMessagePayload,
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) return;

    if (!this.chatLimiter.tryConsume(userId)) {
      client.emit('game:error', {
        error: {
          code: 'RATE_LIMITED',
          message: 'Çok fazla mesaj gönderildi. Lütfen biraz bekleyin.',
        },
      });
      return;
    }

    if (!payload || !payload.matchId || !payload.message) return;

    const room = this.gameService.getRoom(payload.matchId);
    if (!room || (room.player1Id !== userId && room.player2Id !== userId)) {
      this.appLogger?.warn(
        'UNAUTHORIZED_CHAT_MESSAGE',
        'Yetkisiz sohbet mesajı engellendi',
        {
          context: 'GameGateway',
          userId,
          socketId: client.id,
          matchId: payload.matchId,
        },
      );
      return;
    }

    if (!room.p1ChatEnabled || !room.p2ChatEnabled) {
      return;
    }

    // Sanitize message to prevent XSS
    const sanitizedMessage = this.sanitizeMessage(payload.message);

    // Diğer oyuncuya ilet
    client.to(payload.matchId).emit('game:message', {
      matchId: payload.matchId,
      message: sanitizedMessage,
      type: payload.type,
    });
  }

  @SubscribeMessage('game:client_diagnostic')
  async handleClientDiagnostic(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: ClientDiagnosticPayload,
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) return;

    if (!this.diagnosticLimiter.tryConsume(userId)) {
      return;
    }

    const dto = plainToInstance(ClientDiagnosticDto, payload);
    const errors = await validate(dto);
    if (errors.length > 0) {
      return;
    }

    const metadata: Record<string, SystemLogMetadataValue> = {
      ...(dto.metadata ?? {}),
      ...(dto.yourColor !== undefined ? { yourColor: dto.yourColor } : {}),
      ...(dto.currentPlayerId !== undefined
        ? { currentPlayerId: dto.currentPlayerId }
        : {}),
      ...(dto.isAnimating !== undefined
        ? { isAnimating: dto.isAnimating }
        : {}),
      ...(dto.seq !== undefined ? { seq: dto.seq } : {}),
      ...(dto.route ? { route: dto.route } : {}),
    };

    const fields = {
      context: 'Client',
      userId,
      socketId: client.id,
      ip: this.extractClientIp(client),
      matchId: dto.matchId ?? undefined,
      tournamentId: dto.tournamentId ?? undefined,
      setNumber: dto.setNumber ?? undefined,
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    };

    if (dto.level === 'ERROR') {
      this.appLogger?.error(dto.event, dto.message, undefined, fields);
    } else {
      this.appLogger?.warn(dto.event, dto.message, fields);
    }
  }

  @SubscribeMessage('game:rematch_offer')
  async handleRematchOffer(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: GameRematchOfferPayload,
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) {
      return;
    }

    if (!this.rematchLimiter.tryConsume(userId)) {
      client.emit('game:error', {
        error: {
          code: 'RATE_LIMITED',
          message: 'Çok fazla rövanş isteği gönderildi. Lütfen biraz bekleyin.',
        },
      });
      return;
    }

    const dto = plainToInstance(RematchOfferDto, payload);
    const errors = await validate(dto);
    if (errors.length > 0) {
      throw new BadRequestException({
        code: 'INVALID_PARAMS',
        message: 'Geçersiz rövanş parametreleri.',
      });
    }

    const result = await this.gameService.offerRematch(payload.matchId, userId);

    if (result.status === 'offered') {
      this.server.to(result.opponentSocketId).emit('game:rematch_offered', {
        matchId: result.matchId,
        fromUserId: result.fromUserId,
        expiresAt: result.expiresAt,
      });
    } else if (result.status === 'started') {
      this.server.to(result.oldMatchId).emit('game:rematch_start', {
        oldMatchId: result.oldMatchId,
        newMatchId: result.newMatchId,
      });
    }
  }

  @SubscribeMessage('game:rematch_response')
  async handleRematchResponse(
    @ConnectedSocket() client: AuthenticatedGameSocket,
    @MessageBody() payload: GameRematchResponsePayload,
  ): Promise<void> {
    const userId = await this.ensureAuthenticatedUser(client);
    if (!userId) {
      return;
    }

    if (!this.rematchLimiter.tryConsume(userId)) {
      client.emit('game:error', {
        error: {
          code: 'RATE_LIMITED',
          message: 'Çok fazla rövanş isteği gönderildi. Lütfen biraz bekleyin.',
        },
      });
      return;
    }

    const dto = plainToInstance(RematchResponseDto, payload);
    const errors = await validate(dto);
    if (errors.length > 0) {
      throw new BadRequestException({
        code: 'INVALID_PARAMS',
        message: 'Geçersiz rövanş yanıt parametreleri.',
      });
    }

    const result = await this.gameService.respondToRematch(
      payload.matchId,
      userId,
      payload.accept,
    );

    if (result.status === 'declined') {
      this.server.to(result.matchId).emit('game:rematch_declined', {
        matchId: result.matchId,
      });
    } else if (result.status === 'started') {
      this.server.to(result.oldMatchId).emit('game:rematch_start', {
        oldMatchId: result.oldMatchId,
        newMatchId: result.newMatchId,
      });
    }
  }

  private sanitizeMessage(message: string): string {
    return message
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;')
      .replace(/\//g, '&#x2F;');
  }
}
