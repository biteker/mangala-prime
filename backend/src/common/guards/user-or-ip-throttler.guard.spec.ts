import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  ThrottlerStorageService,
  type ThrottlerRequest,
} from '@nestjs/throttler';
import { UserOrIpThrottlerGuard } from './user-or-ip-throttler.guard';
import { SchoolIpCacheService } from './school-ip-cache.service';

class TestableUserOrIpThrottlerGuard extends UserOrIpThrottlerGuard {
  public async exposeGetTracker(req: Record<string, unknown>): Promise<string> {
    return this.getTracker(req);
  }

  public async exposeHandleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    return this.handleRequest(requestProps);
  }
}

describe('UserOrIpThrottlerGuard', () => {
  let guard: TestableUserOrIpThrottlerGuard;
  let storage: ThrottlerStorageService;
  let mockJwtService: { verifyAsync: jest.Mock };
  let mockSchoolIpCache: { isTrustedSchoolIp: jest.Mock };

  beforeEach(async () => {
    storage = new ThrottlerStorageService();
    mockJwtService = { verifyAsync: jest.fn() };
    mockSchoolIpCache = {
      isTrustedSchoolIp: jest.fn().mockResolvedValue(false),
    };

    guard = new TestableUserOrIpThrottlerGuard(
      [{ ttl: 60_000, limit: 2 }],
      storage,
      new Reflector(),
      mockJwtService as unknown as JwtService,
      mockSchoolIpCache as unknown as SchoolIpCacheService,
    );
    await guard.onModuleInit();
  });

  it('should_produce_separate_trackers_for_two_users_on_same_ip', async () => {
    mockJwtService.verifyAsync
      .mockResolvedValueOnce({ sub: 'student-1' })
      .mockResolvedValueOnce({ sub: 'student-2' });

    const tracker1 = await guard.exposeGetTracker({
      headers: {
        authorization: 'Bearer token-1',
        'x-forwarded-for': '203.0.113.10',
      },
      ip: '203.0.113.10',
    });

    const tracker2 = await guard.exposeGetTracker({
      headers: {
        authorization: 'Bearer token-2',
        'x-forwarded-for': '203.0.113.10',
      },
      ip: '203.0.113.10',
    });

    expect(tracker1).toBe('user:student-1');
    expect(tracker2).toBe('user:student-2');
  });

  it('should_apply_10x_limit_for_trusted_school_ip_on_anonymous_requests', async () => {
    mockSchoolIpCache.isTrustedSchoolIp.mockResolvedValue(true);

    const mockReq = {
      headers: { 'x-forwarded-for': '198.51.100.5' },
      ip: '198.51.100.5',
    };
    const mockRes = { header: jest.fn() };
    const mockContext = {
      switchToHttp: () => ({
        getRequest: () => mockReq,
        getResponse: () => mockRes,
      }),
      getHandler: () => jest.fn(),
      getClass: () => jest.fn(),
    } as unknown as ExecutionContext;

    const baseRequest: ThrottlerRequest = {
      context: mockContext,
      limit: 1,
      ttl: 60_000,
      throttler: { name: 'default', limit: 1, ttl: 60_000 },
      blockDuration: 60_000,
      getTracker: (req) => guard.exposeGetTracker(req),
      generateKey: (ctx, suffix, name) => `${name}:${suffix}:${Boolean(ctx)}`,
    };

    // With 10x multiplier, limit=1 becomes 10, so 3 consecutive requests succeed
    await expect(guard.exposeHandleRequest(baseRequest)).resolves.toBe(true);
    await expect(guard.exposeHandleRequest(baseRequest)).resolves.toBe(true);
    await expect(guard.exposeHandleRequest(baseRequest)).resolves.toBe(true);
  });
});
