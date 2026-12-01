import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppLoggerService } from '../logger/app-logger.service';

const CACHE_TTL_MS = 60_000;

export function normalizeClientIp(rawIp: string): string {
  const trimmed = rawIp.trim();
  return trimmed.startsWith('::ffff:') ? trimmed.substring(7) : trimmed;
}

@Injectable()
export class SchoolIpCacheService {
  private cachedIps = new Set<string>();
  private expiresAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly appLogger?: AppLoggerService,
  ) {}

  async isTrustedSchoolIp(rawIp: string): Promise<boolean> {
    if (!rawIp) {
      return false;
    }

    const ip = normalizeClientIp(rawIp);
    if (!ip) {
      return false;
    }

    if (Date.now() < this.expiresAt) {
      return this.cachedIps.has(ip);
    }

    await this.refreshCache();
    return this.cachedIps.has(ip);
  }

  invalidate(): void {
    this.expiresAt = 0;
  }

  private async refreshCache(): Promise<void> {
    try {
      const records = await this.prisma.trustedSchoolIp.findMany({
        where: { isActive: true },
        select: { ipAddress: true },
      });
      this.cachedIps = new Set(
        records.map((record) => normalizeClientIp(record.ipAddress)),
      );
      this.expiresAt = Date.now() + CACHE_TTL_MS;
    } catch (error) {
      this.appLogger?.error(
        'SCHOOL_IP_CACHE_REFRESH_FAILED',
        'Güvenilir okul IP önbelleği yenilenemedi',
        error,
        { context: 'SchoolIpCacheService' },
      );
    }
  }
}
