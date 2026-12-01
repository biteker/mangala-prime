import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type {
  AdminLogsResponse,
  SystemLogEntry,
  SystemLogLevel,
  SystemLogMetadataValue,
} from '@mangala/shared';

export interface LogFields {
  context?: string;
  matchId?: string;
  tournamentId?: string;
  pairingId?: string;
  round?: number;
  setNumber?: number;
  userId?: string;
  socketId?: string;
  ip?: string;
  errorCode?: string;
  metadata?: Record<string, SystemLogMetadataValue>;
  stack?: string;
}

export interface GetRecentLogsOptions {
  level?: 'WARN' | 'ERROR';
  search?: string;
  limit?: number;
}

const MAX_BUFFER_SIZE = 200;
const SENSITIVE_KEY_PATTERN = /(password|token|secret|cookie|authorization)/i;

@Injectable()
export class AppLoggerService {
  private readonly buffer: SystemLogEntry[] = [];

  info(event: string, message: string, fields?: LogFields): void {
    const entry = this.buildEntry('INFO', event, message, fields);
    this.writeOutput(entry);
  }

  warn(event: string, message: string, fields?: LogFields): void {
    const entry = this.buildEntry('WARN', event, message, fields);
    this.pushToBuffer(entry);
    this.writeOutput(entry);
  }

  error(
    event: string,
    message: string,
    error?: unknown,
    fields?: LogFields,
  ): void {
    const resolvedStack = this.extractStack(error, fields?.stack);
    const resolvedMessage =
      error instanceof Error && !message
        ? error.message
        : error instanceof Error && message
          ? `${message}: ${error.message}`
          : message;

    const entry = this.buildEntry('ERROR', event, resolvedMessage, {
      ...fields,
      stack: resolvedStack,
    });
    this.pushToBuffer(entry);
    this.writeOutput(entry);
  }

  getRecentLogs(options?: GetRecentLogsOptions): AdminLogsResponse {
    const totalBuffered = this.buffer.length;
    let items = [...this.buffer].reverse();

    if (options?.level) {
      items = items.filter((entry) => entry.level === options.level);
    }

    if (options?.search && options.search.trim().length > 0) {
      const needle = options.search.trim().toLowerCase();
      items = items.filter((entry) => {
        if (entry.event.toLowerCase().includes(needle)) return true;
        if (entry.message.toLowerCase().includes(needle)) return true;
        if (entry.context.toLowerCase().includes(needle)) return true;
        if (entry.matchId?.toLowerCase().includes(needle)) return true;
        if (entry.tournamentId?.toLowerCase().includes(needle)) return true;
        if (entry.userId?.toLowerCase().includes(needle)) return true;
        if (entry.errorCode?.toLowerCase().includes(needle)) return true;
        return false;
      });
    }

    const limit =
      typeof options?.limit === 'number' && options.limit > 0
        ? Math.min(options.limit, MAX_BUFFER_SIZE)
        : MAX_BUFFER_SIZE;

    return {
      items: items.slice(0, limit),
      totalBuffered,
    };
  }

  clearBuffer(): { cleared: number } {
    const cleared = this.buffer.length;
    this.buffer.length = 0;
    return { cleared };
  }

  private buildEntry(
    level: SystemLogLevel,
    event: string,
    message: string,
    fields?: LogFields,
  ): SystemLogEntry {
    const entry: SystemLogEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      event,
      context: fields?.context ?? 'Application',
      message,
    };

    if (fields?.matchId) entry.matchId = fields.matchId;
    if (fields?.tournamentId) entry.tournamentId = fields.tournamentId;
    if (fields?.pairingId) entry.pairingId = fields.pairingId;
    if (typeof fields?.round === 'number') entry.round = fields.round;
    if (typeof fields?.setNumber === 'number')
      entry.setNumber = fields.setNumber;
    if (fields?.userId) entry.userId = fields.userId;
    if (fields?.socketId) entry.socketId = fields.socketId;
    if (fields?.ip) entry.ip = fields.ip;
    if (fields?.errorCode) entry.errorCode = fields.errorCode;
    if (fields?.stack) entry.stack = fields.stack;

    if (fields?.metadata) {
      entry.metadata = this.redactMetadata(fields.metadata);
    }

    return entry;
  }

  private redactMetadata(
    metadata: Record<string, SystemLogMetadataValue>,
  ): Record<string, SystemLogMetadataValue> {
    const sanitized: Record<string, SystemLogMetadataValue> = {};
    for (const [key, value] of Object.entries(metadata)) {
      sanitized[key] = SENSITIVE_KEY_PATTERN.test(key) ? '[REDACTED]' : value;
    }
    return sanitized;
  }

  private extractStack(
    error?: unknown,
    fallbackStack?: string,
  ): string | undefined {
    if (error instanceof Error && error.stack) {
      return error.stack;
    }
    return fallbackStack;
  }

  private pushToBuffer(entry: SystemLogEntry): void {
    this.buffer.push(entry);
    if (this.buffer.length > MAX_BUFFER_SIZE) {
      this.buffer.shift();
    }
  }

  private writeOutput(entry: SystemLogEntry): void {
    const env = process.env.NODE_ENV ?? 'development';
    if (env === 'test') {
      return;
    }

    if (env === 'production') {
      const line = `${JSON.stringify(entry)}\n`;
      if (entry.level === 'ERROR') {
        process.stderr.write(line);
      } else {
        process.stdout.write(line);
      }
      return;
    }

    const parts = [
      `[${entry.timestamp}]`,
      `[${entry.level}]`,
      `[${entry.context}]`,
      entry.event,
      '-',
      entry.message,
    ];
    if (entry.matchId) parts.push(`matchId=${entry.matchId}`);
    if (entry.userId) parts.push(`userId=${entry.userId}`);
    if (entry.errorCode) parts.push(`code=${entry.errorCode}`);

    const line = `${parts.join(' ')}\n`;
    if (entry.level === 'ERROR') {
      process.stderr.write(line);
    } else {
      process.stdout.write(line);
    }
  }
}
