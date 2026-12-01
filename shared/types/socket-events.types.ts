import { Player, GameEndReason } from './game.types';
import type { SystemLogMetadataValue } from './api-response.types';

// Lobby Events
export interface LobbyUserStatusPayload {
  userId: string;
  status: 'lobby' | 'playing' | 'offline';
  username?: string;
  elo?: number;
}

export interface LobbyInviteSendPayload {
  targetUserId: string;
}

export interface LobbyInviteResponsePayload {
  inviterUserId: string;
  accepted: boolean;
}

export interface LobbyInviteTimeoutPayload {
  inviterUserId: string;
}

export interface LobbyQueueTimeoutPayload {
  message: string;
}

export interface LobbyErrorPayload {
  error: {
    code: string;
    message: string;
  };
}

// Game Events
export interface GameMovePayload {
  matchId: string;
  pitIndex: number;
}

export interface LastMoveSummary {
  pitIndex: number;
  stoneCount: number;
  player: Player;
  extraTurn: boolean;
  capturedPits?: number[];
}

export interface GameStateUpdatePayload {
  matchId: string;
  board: number[];
  nextPlayerId: string;
  turnTimeLeft: number;
  player1Id: string;
  player2Id: string;
  seq: number;
  lastMove: LastMoveSummary | null;
}

export interface GameMatchFoundPayload {
  matchId: string;
  opponentUsername: string;
  opponentElo: number;
  yourColor: Player;
}

export interface GameGameOverPayload {
  matchId: string;
  winnerId?: string;
  reason: GameEndReason;
  p1EloChange: number;
  p2EloChange: number;
  finalBoard: number[];
}

export interface GameErrorPayload {
  error: {
    code: string;
    message: string;
  };
  board?: number[];
}

export interface GamePlayerDisconnectedPayload {
  playerId: string;
  reconnectWindowSecs: number;
}

export interface GameReconnectPayload {
  matchId: string;
}

export interface GameReconnectAckPayload {
  board: number[];
  nextPlayerId: string;
  turnTimeLeft: number;
  matchId: string;
  opponentUsername: string;
  yourColor: Player;
  player1Id: string;
  player2Id: string;
  seq: number;
  tournamentId?: string;
  setNumber?: number;
  setsPerMatch?: number;
}

export interface GameTournamentNextSetPayload {
  oldMatchId: string;
  newMatchId: string;
  tournamentId: string;
  setNumber: number;
  setsPerMatch: number;
  player1Id: string;
  player2Id: string;
}

export interface GameChatTogglePayload {
  matchId: string;
  chatEnabled: boolean;
}

export interface GameMessagePayload {
  matchId: string;
  message: string;
  type: 'text' | 'preset';
}

export interface GameRematchOfferPayload {
  matchId: string;
}

export interface GameRematchOfferedPayload {
  matchId: string;
  fromUserId: string;
  expiresAt: number;
}

export interface GameRematchResponsePayload {
  matchId: string;
  accept: boolean;
}

export interface GameRematchDeclinedPayload {
  matchId: string;
}

export interface GameRematchStartPayload {
  oldMatchId: string;
  newMatchId: string;
}

// Tournament Events
export interface TournamentWatchPayload {
  tournamentId: string;
}

export interface TournamentMatchAssignedPayload {
  tournamentId: string;
  pairingId: string;
  matchId: string;
  round: number;
  tableNumber: number;
  setNumber: number;
  setsPerMatch: number;
  opponentUsername: string;
  player1Id: string;
  player2Id: string;
}

export interface TournamentUpdatedPayload {
  tournamentId: string;
  status: string;
  currentRound: number;
}

export interface TournamentStatusChangedPayload {
  tournamentId: string;
  status: string;
  currentRound: number;
}

export interface ClientDiagnosticPayload {
  event: string;
  level: 'WARN' | 'ERROR';
  message: string;
  matchId?: string | null;
  tournamentId?: string | null;
  setNumber?: number | null;
  yourColor?: number | null;
  currentPlayerId?: string | null;
  isAnimating?: boolean;
  seq?: number | null;
  route?: string;
  metadata?: Record<string, SystemLogMetadataValue>;
}
