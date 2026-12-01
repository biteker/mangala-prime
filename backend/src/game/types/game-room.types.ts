import { BoardState, LastMoveSummary, Player } from '@mangala/shared';

export interface TournamentRoomMeta {
  tournamentId: string;
  setNumber: number;
  setsPerMatch: number;
}

export interface GameRoom {
  matchId: string;
  player1Id: string;
  player2Id: string;
  player1Username: string;
  player2Username: string;
  player1SocketId: string;
  player2SocketId: string;
  board: BoardState;
  currentPlayer: Player;
  timer: NodeJS.Timeout | null;
  turnTimeLeft: number;
  p1ChatEnabled: boolean;
  p2ChatEnabled: boolean;
  seq: number;
  lastMove: LastMoveSummary | null;
  isFinishing?: boolean;
  turnExpiresAt?: number;
  tournamentMeta?: TournamentRoomMeta;
}

export interface RematchOfferState {
  fromUserId: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
}

export interface FinishedMatchSession {
  matchId: string;
  player1Id: string;
  player2Id: string;
  player1Username: string;
  player2Username: string;
  player1SocketId: string;
  player2SocketId: string;
  offer: RematchOfferState | null;
  isCreatingRematch: boolean;
}
