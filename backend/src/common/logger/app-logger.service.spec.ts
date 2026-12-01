import { AppLoggerService } from './app-logger.service';

describe('AppLoggerService', () => {
  let service: AppLoggerService;

  beforeEach(() => {
    service = new AppLoggerService();
  });

  it('should_store_only_warn_and_error_in_ring_buffer_and_cap_at_200', () => {
    service.info('INFO_EVENT', 'info message', { context: 'Test' });
    expect(service.getRecentLogs().totalBuffered).toBe(0);

    for (let i = 1; i <= 205; i += 1) {
      service.warn('WARN_EVENT', `warn-${i}`, {
        context: 'Test',
        userId: `u-${i}`,
      });
    }

    const result = service.getRecentLogs();
    expect(result.totalBuffered).toBe(200);
    expect(result.items).toHaveLength(200);
    expect(result.items[0].message).toBe('warn-205');
    expect(result.items[199].message).toBe('warn-6');
  });

  it('should_redact_sensitive_keys_in_metadata_case_insensitively', () => {
    service.warn('AUTH_WARN', 'sensitive fields', {
      context: 'AuthService',
      metadata: {
        password: 'plain-password',
        accessToken: 'jwt-123',
        clientSecret: 'sec-456',
        refreshCookie: 'cookie-789',
        Authorization: 'Bearer xyz',
        safeField: 'visible',
      },
    });

    const [entry] = service.getRecentLogs().items;
    expect(entry.metadata).toEqual({
      password: '[REDACTED]',
      accessToken: '[REDACTED]',
      clientSecret: '[REDACTED]',
      refreshCookie: '[REDACTED]',
      Authorization: '[REDACTED]',
      safeField: 'visible',
    });
  });

  it('should_filter_by_level_and_search_and_clear_buffer', () => {
    service.warn('GAME_MOVE_REJECTED', 'invalid pit', {
      context: 'GameService',
      matchId: 'match-abc',
      userId: 'user-1',
    });
    service.error(
      'HTTP_INTERNAL_ERROR',
      'db crashed',
      new Error('connection lost'),
      {
        context: 'HttpExceptionFilter',
        userId: 'user-2',
      },
    );

    const errorsOnly = service.getRecentLogs({ level: 'ERROR' });
    expect(errorsOnly.items).toHaveLength(1);
    expect(errorsOnly.items[0].event).toBe('HTTP_INTERNAL_ERROR');
    expect(errorsOnly.items[0].stack).toBeDefined();

    const searchByMatch = service.getRecentLogs({ search: 'match-abc' });
    expect(searchByMatch.items).toHaveLength(1);
    expect(searchByMatch.items[0].event).toBe('GAME_MOVE_REJECTED');

    const cleared = service.clearBuffer();
    expect(cleared).toEqual({ cleared: 2 });
    expect(service.getRecentLogs().totalBuffered).toBe(0);
  });
});
