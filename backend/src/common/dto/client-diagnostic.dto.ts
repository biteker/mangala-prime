import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import type {
  ClientDiagnosticPayload,
  SystemLogMetadataValue,
} from '@mangala/shared';

export class ClientDiagnosticDto implements ClientDiagnosticPayload {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  event!: string;

  @IsIn(['WARN', 'ERROR'])
  level!: 'WARN' | 'ERROR';

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  message!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  matchId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  tournamentId?: string | null;

  @IsOptional()
  @IsInt()
  setNumber?: number | null;

  @IsOptional()
  @IsInt()
  yourColor?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  currentPlayerId?: string | null;

  @IsOptional()
  @IsBoolean()
  isAnimating?: boolean;

  @IsOptional()
  @IsInt()
  seq?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  route?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, SystemLogMetadataValue>;
}
