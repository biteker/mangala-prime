import { Body, Controller, Get, Optional, Post, Req } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Public } from './auth/auth.guard';
import type { AuthenticatedRequest } from './auth/auth.controller';
import { ClientDiagnosticDto } from './common/dto/client-diagnostic.dto';
import { AppLoggerService } from './common/logger/app-logger.service';
import type { SystemLogMetadataValue } from '@mangala/shared';

export interface HealthCheckResponse {
  readonly status: 'ok';
}

export interface ClientDiagnosticAck {
  readonly recorded: boolean;
}

@Controller()
export class AppController {
  constructor(@Optional() private readonly appLogger?: AppLoggerService) {}

  @Public()
  @SkipThrottle()
  @Get('health')
  getHealth(): HealthCheckResponse {
    return { status: 'ok' };
  }

  @Post('diagnostics/client-log')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  recordClientLog(
    @Body() dto: ClientDiagnosticDto,
    @Req() req: AuthenticatedRequest,
  ): ClientDiagnosticAck {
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
      userId: req.user?.id,
      ip: req.ip ?? req.socket?.remoteAddress,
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

    return { recorded: true };
  }
}
