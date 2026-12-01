import { create } from 'zustand';
import { io, Socket } from 'socket.io-client';
import { useAuthStore } from './auth.store';
import { apiClient } from '../lib/api-client';
import { GameEndReason, applyMove, createInitialBoard } from '@mangala/shared';
import type {
  BoardState,
  Player,
  GameGameOverPayload,
  GameStateUpdatePayload,
  GamePlayerDisconnectedPayload,
  GameReconnectAckPayload,
  GameMessagePayload,
  GameChatTogglePayload,
  GameErrorPayload,
  GameRematchOfferedPayload,
  GameRematchDeclinedPayload,
  GameRematchStartPayload,
  GameTournamentNextSetPayload,
  ClientDiagnosticPayload,
} from '@mangala/shared';
import { chooseBotMove, type BotLevel } from '../lib/bot-engine';

export type GameMode = 'online' | 'local' | 'bot';
export type RematchStatus =
  | 'idle'
  | 'offered_by_me'
  | 'offered_by_opponent'
  | 'declined';

export interface ChatMessage {
  sender: 'me' | 'opponent';
  message: string;
  type: 'text' | 'preset';
}

export interface LastOfflineMoveInfo {
  pitIndex: number;
  stoneCount: number;
  player: Player;
  extraTurn: boolean;
  capturedPits?: number[];
  nextBoard: BoardState;
  seq: number;
}

export const getBotMoveDelayMs = (
  stonesSown: number,
  hasCapture: boolean,
): number => {
  const sowAnimationMs = 600 + Math.max(1, stonesSown) * 160;
  const captureAnimationMs = hasCapture ? 500 : 0;
  const thinkingPauseMs = 500;
  return sowAnimationMs + captureAnimationMs + thinkingPauseMs;
};

interface GameState {
  socket: Socket | null;
  matchId: string | null;
  board: BoardState;
  currentPlayerId: string | null;
  turnTimeLeft: number;
  opponentUsername: string | null;
  opponentElo: number | null;
  yourColor: Player | null;
  chatEnabled: boolean;
  messages: ChatMessage[];
  gameError: string | null;
  gameOverDetails: GameGameOverPayload | null;
  disconnectedPlayerId: string | null;
  reconnectWindowSecs: number | null;
  isLocalPvP: boolean;
  mode: GameMode;
  botLevel: BotLevel;
  lastMoveInfo: LastOfflineMoveInfo | null;
  serverSeq: number;
  rematchState: RematchStatus;
  rematchExpiresAt: number | null;
  tournamentId: string | null;
  tournamentSetNumber: number | null;
  tournamentSetsPerMatch: number | null;
  nextTournamentMatchId: string | null;

  connectGame: (matchId: string) => void;
  disconnectGame: () => void;
  makeMove: (pitIndex: number) => void;
  reconnectGame: () => void;
  toggleChat: (enabled: boolean) => void;
  sendChatMessage: (message: string, type: 'text' | 'preset') => void;
  sendClientDiagnostic: (payload: ClientDiagnosticPayload) => void;
  setMatchDetails: (details: { opponentUsername: string; opponentElo: number; yourColor: Player }) => void;
  abandonGame: () => void;
  startLocalGame: () => void;
  startBotGame: (level: BotLevel) => void;
  offerRematch: () => void;
  respondRematch: (accept: boolean) => void;
}

let timerInterval: ReturnType<typeof setInterval> | null = null;
let botMoveTimeout: ReturnType<typeof setTimeout> | null = null;

const clearTimers = (): void => {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  if (botMoveTimeout) {
    clearTimeout(botMoveTimeout);
    botMoveTimeout = null;
  }
};

const getBotDisplayInfo = (level: BotLevel): { name: string; elo: number } => {
  switch (level) {
    case 'easy':
      return { name: '🤖 Yapay Zeka (Kolay)', elo: 800 };
    case 'medium':
      return { name: '🤖 Yapay Zeka (Orta)', elo: 1200 };
    case 'hard':
      return { name: '🤖 Yapay Zeka (Zor)', elo: 1600 };
  }
};

const resolveYourColor = (
  player1Id: string | undefined,
  player2Id: string | undefined,
  fallback: Player | null,
): Player | null => {
  const userId = useAuthStore.getState().user?.id;
  if (!userId) return fallback;
  if (player1Id === userId) return 0;
  if (player2Id === userId) return 1;
  return fallback;
};

const runTimer = (
  seconds: number,
  set: (partial: Partial<GameState>) => void,
  get: () => GameState
): void => {
  if (timerInterval) {
    clearInterval(timerInterval);
  }
  set({ turnTimeLeft: seconds });
  timerInterval = setInterval(() => {
    const current = get().turnTimeLeft;
    if (current > 0) {
      set({ turnTimeLeft: current - 1 });
    } else {
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
    }
  }, 1000);
};

export const useGameStore = create<GameState>((set, get) => ({
  socket: null,
  matchId: null,
  board: [4, 4, 4, 4, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0],
  currentPlayerId: null,
  turnTimeLeft: 59,
  opponentUsername: null,
  opponentElo: null,
  yourColor: null,
  chatEnabled: true,
  messages: [],
  gameError: null,
  gameOverDetails: null,
  disconnectedPlayerId: null,
  reconnectWindowSecs: null,
  isLocalPvP: false,
  mode: 'online',
  botLevel: 'medium',
  tournamentId: null,
  tournamentSetNumber: null,
  tournamentSetsPerMatch: null,
  nextTournamentMatchId: null,
  lastMoveInfo: null,
  serverSeq: 0,
  rematchState: 'idle',
  rematchExpiresAt: null,

  connectGame: (matchId: string) => {
    const state = get();
    const isSwitchingMatch = state.matchId !== null && state.matchId !== matchId;
    const isAdvancingToNextSet = state.nextTournamentMatchId === matchId;

    // Kalıcı soket: zaten bağlıysa soketi kapatmadan yeni matchId için yeniden bağlan
    if (state.socket && state.socket.connected) {
      if (isSwitchingMatch) {
        clearTimers();
        set({
          matchId,
          mode: 'online',
          isLocalPvP: false,
          board: createInitialBoard(),
          currentPlayerId: null,
          serverSeq: 0,
          lastMoveInfo: null,
          gameError: null,
          gameOverDetails: null,
          disconnectedPlayerId: null,
          reconnectWindowSecs: null,
          rematchState: 'idle',
          rematchExpiresAt: null,
          nextTournamentMatchId: null,
          ...(isAdvancingToNextSet
            ? {
                tournamentSetNumber:
                  state.tournamentSetNumber !== null
                    ? state.tournamentSetNumber + 1
                    : 2,
              }
            : {}),
        });
      }
      state.socket.emit('game:reconnect', { matchId });
      return;
    }

    const token = useAuthStore.getState().accessToken;
    if (!token) {
      return;
    }

    if (state.socket) {
      state.socket.disconnect();
    }

    clearTimers();

    const socketUrl = typeof window !== 'undefined'
      ? (window.location.port === '5173'
        ? `${window.location.protocol}//${window.location.hostname}:3000`
        : window.location.origin)
      : 'http://127.0.0.1:3000';

    const newSocket = io(`${socketUrl}/game`, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    set({
      socket: newSocket,
      matchId,
      mode: 'online',
      isLocalPvP: false,
      board: createInitialBoard(),
      currentPlayerId: null,
      nextTournamentMatchId: null,
      serverSeq: 0,
      ...(isSwitchingMatch
        ? {
            opponentUsername: null,
            opponentElo: null,
            ...(isAdvancingToNextSet
              ? {
                  tournamentSetNumber:
                    state.tournamentSetNumber !== null
                      ? state.tournamentSetNumber + 1
                      : 2,
                }
              : {
                  yourColor: null,
                  tournamentId: null,
                  tournamentSetNumber: null,
                  tournamentSetsPerMatch: null,
                }),
          }
        : {}),
      gameError: null,
      gameOverDetails: null,
      disconnectedPlayerId: null,
      reconnectWindowSecs: null,
      lastMoveInfo: null,
      rematchState: 'idle',
      rematchExpiresAt: null,
    });

    let authRetryInFlight = false;
    let hasRetriedAuth = false;

    const tryRefreshAndReconnect = async (reason: string): Promise<void> => {
      if (authRetryInFlight || hasRetriedAuth) {
        return;
      }
      authRetryInFlight = true;
      hasRetriedAuth = true;
      try {
        await useAuthStore.getState().restoreSession();
        const refreshedToken = useAuthStore.getState().accessToken;
        if (refreshedToken) {
          newSocket.auth = { token: refreshedToken };
          newSocket.connect();
        } else {
          void apiClient
            .post('/diagnostics/client-log', {
              event: 'WS_JWT_REFRESH_FAILED',
              level: 'ERROR',
              message: `WebSocket yenileme başarısız: ${reason}`,
              matchId: get().matchId,
            })
            .catch(() => {});
        }
      } catch {
        void apiClient
          .post('/diagnostics/client-log', {
            event: 'WS_JWT_REFRESH_FAILED',
            level: 'ERROR',
            message: `WebSocket oturum yenileme hatası: ${reason}`,
            matchId: get().matchId,
          })
          .catch(() => {});
      } finally {
        authRetryInFlight = false;
      }
    };

    // Soket (yeniden) bağlandığında mevcut oda durumunu sunucudan talep et
    newSocket.on('connect', () => {
      hasRetriedAuth = false;
      const currentState = get();
      if (currentState.matchId) {
        newSocket.emit('game:reconnect', { matchId: currentState.matchId });
      }
    });

    newSocket.on('connect_error', (err: Error) => {
      void tryRefreshAndReconnect(err?.message ?? 'connect_error');
    });

    newSocket.on('disconnect', (reason: string) => {
      if (reason === 'io server disconnect') {
        void tryRefreshAndReconnect(reason);
      }
    });

    const startClientTimer = (seconds: number): void => {
      runTimer(seconds, set, get);
    };

    newSocket.on('game:state_update', (payload: GameStateUpdatePayload) => {
      const currentState = get();
      if (
        payload.matchId &&
        currentState.matchId &&
        payload.matchId !== currentState.matchId
      ) {
        return;
      }

      const resolvedColor = resolveYourColor(
        payload.player1Id,
        payload.player2Id,
        currentState.yourColor,
      );
      const nextSeq =
        typeof payload.seq === 'number' ? payload.seq : currentState.serverSeq;
      const hasNewMove =
        typeof payload.seq === 'number' &&
        payload.seq > currentState.serverSeq &&
        payload.lastMove !== null &&
        payload.lastMove !== undefined;

      set({
        board: payload.board,
        currentPlayerId: payload.nextPlayerId,
        yourColor: resolvedColor,
        disconnectedPlayerId: null,
        reconnectWindowSecs: null,
        ...(hasNewMove && payload.lastMove
          ? {
              serverSeq: nextSeq,
              lastMoveInfo: {
                pitIndex: payload.lastMove.pitIndex,
                stoneCount: payload.lastMove.stoneCount,
                player: payload.lastMove.player,
                extraTurn: payload.lastMove.extraTurn,
                capturedPits: payload.lastMove.capturedPits,
                nextBoard: [...payload.board],
                seq: nextSeq,
              },
            }
          : {
              serverSeq: Math.max(currentState.serverSeq, nextSeq),
            }),
      });
      startClientTimer(payload.turnTimeLeft);
    });

    newSocket.on('game:player_disconnected', (payload: GamePlayerDisconnectedPayload) => {
      set({
        disconnectedPlayerId: payload.playerId,
        reconnectWindowSecs: payload.reconnectWindowSecs,
      });
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
    });

    newSocket.on('game:reconnect_ack', (payload: GameReconnectAckPayload) => {
      const currentState = get();
      if (payload.tournamentId && typeof window !== 'undefined') {
        window.localStorage.setItem('activeTournamentId', payload.tournamentId);
      }
      const resolvedColor =
        payload.yourColor !== undefined
          ? payload.yourColor
          : resolveYourColor(
              payload.player1Id,
              payload.player2Id,
              currentState.yourColor,
            );

      set({
        board: payload.board,
        currentPlayerId: payload.nextPlayerId,
        opponentUsername: payload.opponentUsername,
        yourColor: resolvedColor,
        serverSeq: typeof payload.seq === 'number' ? payload.seq : 0,
        lastMoveInfo: null,
        tournamentId: payload.tournamentId ?? currentState.tournamentId,
        tournamentSetNumber:
          payload.setNumber ?? currentState.tournamentSetNumber,
        tournamentSetsPerMatch:
          payload.setsPerMatch ?? currentState.tournamentSetsPerMatch,
        disconnectedPlayerId: null,
        reconnectWindowSecs: null,
      });
      startClientTimer(payload.turnTimeLeft);
    });

    newSocket.on(
      'game:tournament_next_set',
      (payload: GameTournamentNextSetPayload) => {
        const currentState = get();
        if (currentState.matchId === payload.newMatchId) {
          return;
        }
        if (currentState.matchId && payload.oldMatchId !== currentState.matchId) {
          return;
        }
        const resolvedColor = resolveYourColor(
          payload.player1Id,
          payload.player2Id,
          currentState.yourColor,
        );
        get().connectGame(payload.newMatchId);
        set({
          tournamentId: payload.tournamentId,
          tournamentSetNumber: payload.setNumber,
          tournamentSetsPerMatch: payload.setsPerMatch,
          yourColor: resolvedColor,
          nextTournamentMatchId: null,
        });
      },
    );

    newSocket.on('game:game_over', (payload: GameGameOverPayload) => {
      set({
        gameOverDetails: payload,
        board: payload.finalBoard,
        currentPlayerId: null,
      });
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
    });

    newSocket.on('game:error', (payload: GameErrorPayload) => {
      set({ gameError: payload.error.message });
      if (payload.board) {
        set({ board: payload.board });
      }
    });

    newSocket.on('game:message', (payload: Omit<GameMessagePayload, 'matchId'>) => {
      set((currentState) => ({
        messages: [
          ...currentState.messages,
          { sender: 'opponent', message: payload.message, type: payload.type },
        ],
      }));
    });

    newSocket.on('game:chat_toggle', (payload: Omit<GameChatTogglePayload, 'matchId'>) => {
      set({ chatEnabled: payload.chatEnabled });
    });

    newSocket.on('game:rematch_offered', (payload: GameRematchOfferedPayload) => {
      set({
        rematchState: 'offered_by_opponent',
        rematchExpiresAt: payload.expiresAt,
      });
    });

    newSocket.on('game:rematch_declined', (payload: GameRematchDeclinedPayload) => {
      if (get().matchId && payload.matchId !== get().matchId) return;
      set({
        rematchState: 'declined',
        rematchExpiresAt: null,
      });
    });

    newSocket.on('game:rematch_start', (payload: GameRematchStartPayload) => {
      const currentState = get();
      const swappedColor: Player = currentState.yourColor === 0 ? 1 : 0;
      const user = useAuthStore.getState().user;
      set({
        matchId: payload.newMatchId,
        board: createInitialBoard(),
        yourColor: swappedColor,
        currentPlayerId: swappedColor === 0 ? (user?.id ?? null) : null,
        gameOverDetails: null,
        gameError: null,
        lastMoveInfo: null,
        serverSeq: 0,
        rematchState: 'idle',
        rematchExpiresAt: null,
      });
      newSocket.emit('game:reconnect', { matchId: payload.newMatchId });
    });

    set({ socket: newSocket });
  },

  disconnectGame: () => {
    const { socket } = get();
    if (socket) {
      socket.disconnect();
    }
    clearTimers();
    set({
      socket: null,
      matchId: null,
      board: [4, 4, 4, 4, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0],
      currentPlayerId: null,
      turnTimeLeft: 59,
      opponentUsername: null,
      opponentElo: null,
      yourColor: null,
      chatEnabled: true,
      messages: [],
      gameError: null,
      gameOverDetails: null,
      disconnectedPlayerId: null,
      reconnectWindowSecs: null,
      isLocalPvP: false,
      mode: 'online',
      tournamentId: null,
      tournamentSetNumber: null,
      tournamentSetsPerMatch: null,
      nextTournamentMatchId: null,
      lastMoveInfo: null,
      serverSeq: 0,
      rematchState: 'idle',
      rematchExpiresAt: null,
    });
  },

  startLocalGame: () => {
    const { socket } = get();
    if (socket) {
      socket.disconnect();
    }
    clearTimers();
    set({
      socket: null,
      mode: 'local',
      isLocalPvP: true,
      tournamentId: null,
      tournamentSetNumber: null,
      tournamentSetsPerMatch: null,
      nextTournamentMatchId: null,
      matchId: 'local-match',
      board: createInitialBoard(),
      currentPlayerId: 'p1',
      turnTimeLeft: 59,
      opponentUsername: '2. Oyuncu (Misafir)',
      opponentElo: 1000,
      yourColor: 0,
      chatEnabled: false,
      messages: [],
      gameError: null,
      gameOverDetails: null,
      disconnectedPlayerId: null,
      reconnectWindowSecs: null,
      lastMoveInfo: null,
      rematchState: 'idle',
      rematchExpiresAt: null,
    });
    runTimer(59, set, get);
  },

  startBotGame: (level: BotLevel) => {
    const { socket } = get();
    if (socket) {
      socket.disconnect();
    }
    clearTimers();
    const botInfo = getBotDisplayInfo(level);
    set({
      socket: null,
      mode: 'bot',
      botLevel: level,
      isLocalPvP: true,
      tournamentId: null,
      tournamentSetNumber: null,
      tournamentSetsPerMatch: null,
      nextTournamentMatchId: null,
      matchId: `bot-match-${level}`,
      board: createInitialBoard(),
      currentPlayerId: 'p1',
      turnTimeLeft: 59,
      opponentUsername: botInfo.name,
      opponentElo: botInfo.elo,
      yourColor: 0,
      chatEnabled: false,
      messages: [],
      gameError: null,
      gameOverDetails: null,
      disconnectedPlayerId: null,
      reconnectWindowSecs: null,
      lastMoveInfo: null,
      rematchState: 'idle',
      rematchExpiresAt: null,
    });
    runTimer(59, set, get);
  },

  makeMove: (pitIndex: number) => {
    const state = get();
    if (state.isLocalPvP || state.mode === 'local' || state.mode === 'bot') {
      if (state.mode === 'bot' && state.currentPlayerId === 'p2') {
        return;
      }

      const applyOfflineMove = (chosenPit: number, player: Player): void => {
        const currentState = get();
        const stoneCount = currentState.board[chosenPit] ?? 0;
        const result = applyMove(currentState.board, chosenPit, player);
        const moveInfo: LastOfflineMoveInfo = {
          pitIndex: chosenPit,
          stoneCount,
          player,
          extraTurn: result.extraTurn,
          capturedPits: result.capturedPits,
          nextBoard: [...result.newBoard],
          seq: (currentState.lastMoveInfo?.seq ?? 0) + 1,
        };

        if (result.gameOver) {
          clearTimers();
          set({
            board: result.newBoard,
            currentPlayerId: null,
            lastMoveInfo: moveInfo,
            gameOverDetails: {
              matchId: currentState.matchId ?? 'local-match',
              winnerId:
                result.winner === 0
                  ? 'p1'
                  : result.winner === 1
                    ? 'p2'
                    : undefined,
              reason: GameEndReason.NORMAL,
              p1EloChange: 0,
              p2EloChange: 0,
              finalBoard: result.newBoard,
            },
          });
          return;
        }

        const nextPlayerId = result.nextPlayer === 0 ? 'p1' : 'p2';
        set({
          board: result.newBoard,
          currentPlayerId: nextPlayerId,
          lastMoveInfo: moveInfo,
          gameError: null,
        });
        runTimer(59, set, get);

        if (currentState.mode === 'bot' && nextPlayerId === 'p2') {
          if (botMoveTimeout) {
            clearTimeout(botMoveTimeout);
          }
          const delayMs = getBotMoveDelayMs(
            stoneCount,
            Boolean(result.capturedPits && result.capturedPits.length > 0),
          );
          botMoveTimeout = setTimeout(() => {
            botMoveTimeout = null;
            const latestState = get();
            if (
              latestState.mode !== 'bot' ||
              latestState.currentPlayerId !== 'p2' ||
              latestState.gameOverDetails
            ) {
              return;
            }
            try {
              const botPit = chooseBotMove(
                latestState.board,
                1,
                latestState.botLevel,
              );
              applyOfflineMove(botPit, 1);
            } catch (botErr: unknown) {
              set({
                gameError:
                  botErr instanceof Error ? botErr.message : 'Bot hamle hatası.',
              });
            }
          }, delayMs);
        }
      };

      const currentPlayer: Player = state.currentPlayerId === 'p2' ? 1 : 0;
      try {
        applyOfflineMove(pitIndex, currentPlayer);
      } catch (err: unknown) {
        set({
          gameError: err instanceof Error ? err.message : 'Geçersiz hamle.',
        });
      }
      return;
    }

    const { socket, matchId } = get();
    if (socket && socket.connected && matchId) {
      socket.emit('game:move', { matchId, pitIndex });
      set({ gameError: null });
    }
  },

  reconnectGame: () => {
    const { socket, matchId } = get();
    if (socket && socket.connected && matchId) {
      socket.emit('game:reconnect', { matchId });
      set({ gameError: null });
    }
  },

  abandonGame: () => {
    const { socket, matchId, isLocalPvP } = get();
    if (isLocalPvP) {
      get().disconnectGame();
      return;
    }
    if (socket && socket.connected && matchId) {
      socket.emit('game:abandon', { matchId });
    }
  },

  toggleChat: (enabled: boolean) => {
    const { socket, matchId } = get();
    if (socket && socket.connected && matchId) {
      socket.emit('game:chat_toggle', { matchId, chatEnabled: enabled });
      set({ chatEnabled: enabled });
    }
  },

  sendChatMessage: (message: string, type: 'text' | 'preset') => {
    const { socket, matchId } = get();
    if (socket && socket.connected && matchId) {
      socket.emit('game:message', { matchId, message, type });
      set((currentState) => ({
        messages: [
          ...currentState.messages,
          { sender: 'me', message, type },
        ],
      }));
    }
  },

  sendClientDiagnostic: (payload: ClientDiagnosticPayload) => {
    const { socket } = get();
    if (socket && socket.connected) {
      socket.emit('game:client_diagnostic', payload);
      return;
    }
    void apiClient.post('/diagnostics/client-log', payload).catch(() => {});
  },

  setMatchDetails: (details) => {
    const user = useAuthStore.getState().user;
    // Player 1 (yourColor=0) başlar, Player 2 (yourColor=1) bekler
    const nextPlayerId = details.yourColor === 0 ? (user?.id ?? null) : null;
    set({
      opponentUsername: details.opponentUsername,
      opponentElo: details.opponentElo,
      yourColor: details.yourColor,
      currentPlayerId: nextPlayerId,
    });
  },

  offerRematch: () => {
    const state = get();
    if (state.mode === 'bot') {
      state.startBotGame(state.botLevel);
      return;
    }
    if (state.mode === 'local' || state.isLocalPvP) {
      state.startLocalGame();
      return;
    }
    if (state.socket && state.socket.connected && state.matchId) {
      state.socket.emit('game:rematch_offer', { matchId: state.matchId });
      set({
        rematchState: 'offered_by_me',
        rematchExpiresAt: Date.now() + 30_000,
      });
    }
  },

  respondRematch: (accept: boolean) => {
    const { socket, matchId } = get();
    if (socket && socket.connected && matchId) {
      socket.emit('game:rematch_response', { matchId, accept });
      if (!accept) {
        set({
          rematchState: 'declined',
          rematchExpiresAt: null,
        });
      }
    }
  },
}));
