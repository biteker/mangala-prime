import { Inject, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerRequest,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import {
  SchoolIpCacheService,
  normalizeClientIp,
} from './school-ip-cache.service';

interface RequestLike {
  user?: { id?: string };
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}

@Injectable()
export class UserOrIpThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    @Optional() @Inject(JwtService) private readonly jwtService?: JwtService,
    @Optional() private readonly schoolIpCache?: SchoolIpCacheService,
  ) {
    super(options, storageService, reflector);
  }

  protected override async getTracker(
    req: Record<string, unknown>,
  ): Promise<string> {
    const request = req as unknown as RequestLike;

    if (request.user?.id) {
      return `user:${request.user.id}`;
    }

    const authHeader = request.headers?.authorization;
    const bearer =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.substring(7).trim()
        : null;

    if (bearer && this.jwtService) {
      try {
        const payload = await this.jwtService.verifyAsync<{ sub?: string }>(
          bearer,
        );
        if (payload?.sub) {
          return `user:${payload.sub}`;
        }
      } catch {
        // Geçersiz/süresi dolmuş token durumunda IP bazlı takibe düş
      }
    }

    const ip = this.extractClientIp(request);
    return `ip:${ip}`;
  }

  protected override async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    const req = requestProps.context.switchToHttp().getRequest<RequestLike>();
    const tracker = await this.getTracker(
      req as unknown as Record<string, unknown>,
    );

    let effectiveLimit = requestProps.limit;
    if (tracker.startsWith('ip:')) {
      const ip = tracker.substring(3);
      const isSchoolIp = await this.schoolIpCache?.isTrustedSchoolIp(ip);
      if (isSchoolIp) {
        effectiveLimit = requestProps.limit * 10;
      }
    }

    return super.handleRequest({
      ...requestProps,
      limit: effectiveLimit,
    });
  }

  private extractClientIp(request: RequestLike): string {
    const forwarded = request.headers?.['x-forwarded-for'];
    const raw =
      typeof forwarded === 'string'
        ? forwarded.split(',')[0].trim()
        : request.ip || request.socket?.remoteAddress || '127.0.0.1';
    return normalizeClientIp(raw);
  }
}
