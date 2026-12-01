import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameEndReason } from '@mangala/shared';

const socketHandlers = new Map<string, (...args: unknown[]) => void>();
const mockSocket = {
  connected: true,
  active: true,
  on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    socketHandlers.set(event, handler);
    return mockSocket;
  }),
  emit: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => mockSocket),
}));

import { getBotMoveDelayMs, useGameStore } from './game.store';
import { useAuthStore } from './auth.store';

describe('useGameStore (Local PvP)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    socketHandlers.clear();
    vi.clearAllMocks();
    useGameStore.getState().disconnectGame();
  });

  afterEach(() => {
    useGameStore.getState().disconnectGame();
    vi.useRealTimers();
  });

  it('should_initialize_local_pvp_game_with_standard_board', () => {
    // Arrange & Act
    useGameStore.getState().startLocalGame();

    // Assert
    const state = useGameStore.getState();
    expect(state.isLocalPvP).toBe(true);
    expect(state.matchId).toBe('local-match');
    expect(state.currentPlayerId).toBe('p1');
    expect(state.board).toEqual([4, 4, 4, 4, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0]);
    expect(state.gameOverDetails).toBeNull();
  });

  it('should_switch_turn_to_player_2_after_regular_move', () => {
    // Arrange
    useGameStore.getState().startLocalGame();

    // Act — Kuyu 0'dan (4 taş) oynandığında son taş kuyu 3'e düşer, sıra p2'ye geçer
    useGameStore.getState().makeMove(0);

    // Assert
    const state = useGameStore.getState();
    expect(state.board).toEqual([1, 5, 5, 5, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0]);
    expect(state.currentPlayerId).toBe('p2');
    expect(state.gameError).toBeNull();
  });

  it('should_keep_turn_when_last_stone_lands_in_own_treasury', () => {
    // Arrange
    useGameStore.getState().startLocalGame();

    // Act — Kuyu 3'ten (4 taş) oynandığında son taş p1 hazinesine (indeks 6) düşer
    useGameStore.getState().makeMove(3);

    // Assert
    const state = useGameStore.getState();
    expect(state.board[6]).toBe(1);
    expect(state.currentPlayerId).toBe('p1');
    expect(state.gameError).toBeNull();
  });

  it('should_detect_game_over_and_set_winner_in_local_pvp', () => {
    // Arrange — p1'in son taşı kuyu 5'te, hazinesinde 24 taş var
    useGameStore.getState().startLocalGame();
    useGameStore.setState({
      board: [0, 0, 0, 0, 0, 1, 24, 0, 0, 0, 0, 0, 1, 22],
      currentPlayerId: 'p1',
    });

    // Act — Kuyu 5'teki tek taş hazineye (indeks 6) girer, p1 bölgesi boşalır ve oyun biter
    useGameStore.getState().makeMove(5);

    // Assert
    const state = useGameStore.getState();
    expect(state.currentPlayerId).toBeNull();
    expect(state.gameOverDetails).toEqual({
      matchId: 'local-match',
      winnerId: 'p1',
      reason: GameEndReason.NORMAL,
      p1EloChange: 0,
      p2EloChange: 0,
      finalBoard: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22],
    });
  });

  it('should_trigger_bot_move_automatically_after_thinking_delay_in_bot_mode', () => {
    // Arrange
    useGameStore.getState().startBotGame('medium');

    // Act — Oyuncu 1 kuyu 0'dan (4 taş) oynar, sıra bota ('p2') geçer
    useGameStore.getState().makeMove(0);
    expect(useGameStore.getState().currentPlayerId).toBe('p2');

    // Animasyon + bot düşünme süresi ilerletilir (medium bot kuyu 10'dan ekstra hamle alır ve tekrar oynar)
    const fourStoneDelay = getBotMoveDelayMs(4, false);
    vi.advanceTimersByTime(fourStoneDelay);
    expect(useGameStore.getState().board[13]).toBeGreaterThanOrEqual(1);

    // İkinci hamlesini de yapması için süre ilerletilir
    vi.advanceTimersByTime(fourStoneDelay);

    // Assert — Sıra tekrar insan oyuncuya ('p1') dönmüş olmalı
    expect(useGameStore.getState().currentPlayerId).toBe('p1');
  });

  it('should_advance_synchronously_on_tournament_next_set_and_reuse_connected_socket', () => {
    // Arrange
    useAuthStore.setState({
      accessToken: 'test-token',
      user: { id: 'u-me', username: 'me', role: 'STUDENT', elo: 1000, totalMatches: 0, wins: 0, losses: 0 },
    });
    useGameStore.getState().connectGame('match-set-1');
    const socket = useGameStore.getState().socket as unknown as {
      connected: boolean;
      disconnect: ReturnType<typeof vi.fn>;
      emit: ReturnType<typeof vi.fn>;
    };
    socket.connected = true;

    useGameStore.setState({
      tournamentId: 't-1',
      tournamentSetNumber: 1,
      tournamentSetsPerMatch: 2,
    });

    const nextSetHandler = socketHandlers.get('game:tournament_next_set');
    expect(nextSetHandler).toBeDefined();

    // Eski/başka maça ait stale olay yoksayılmalı
    nextSetHandler?.({
      oldMatchId: 'other-match',
      newMatchId: 'wrong-next',
      tournamentId: 't-1',
      setNumber: 2,
      setsPerMatch: 2,
      player1Id: 'u-opp',
      player2Id: 'u-me',
    });
    expect(useGameStore.getState().matchId).toBe('match-set-1');

    // Act — Sunucu 5. sn'de game:tournament_next_set yayınladığında soket koparılmadan 2. sete geçilmeli
    nextSetHandler?.({
      oldMatchId: 'match-set-1',
      newMatchId: 'match-set-2',
      tournamentId: 't-1',
      setNumber: 2,
      setsPerMatch: 2,
      player1Id: 'u-opp',
      player2Id: 'u-me',
    });

    const state = useGameStore.getState();
    expect(socket.disconnect).not.toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith('game:reconnect', {
      matchId: 'match-set-2',
    });
    expect(state.matchId).toBe('match-set-2');
    expect(state.tournamentId).toBe('t-1');
    expect(state.tournamentSetNumber).toBe(2);
    expect(state.tournamentSetsPerMatch).toBe(2);
    expect(state.yourColor).toBe(1);
    expect(state.nextTournamentMatchId).toBeNull();
  });

  it('should_not_set_lastMoveInfo_on_reconnect_ack_and_should_set_on_seq_increase', () => {
    useAuthStore.setState({
      accessToken: 'test-token',
      user: { id: 'u-1', username: 'p1', role: 'STUDENT', elo: 1000, totalMatches: 0, wins: 0, losses: 0 },
    });
    useGameStore.getState().connectGame('match-seq');

    const reconnectAckHandler = socketHandlers.get('game:reconnect_ack');
    const stateUpdateHandler = socketHandlers.get('game:state_update');

    reconnectAckHandler?.({
      matchId: 'match-seq',
      board: [4, 4, 4, 4, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0],
      nextPlayerId: 'u-1',
      turnTimeLeft: 59,
      opponentUsername: 'p2',
      yourColor: 0,
      player1Id: 'u-1',
      player2Id: 'u-2',
      seq: 0,
    });

    expect(useGameStore.getState().lastMoveInfo).toBeNull();
    expect(useGameStore.getState().serverSeq).toBe(0);

    stateUpdateHandler?.({
      matchId: 'match-seq',
      board: [4, 4, 4, 0, 5, 5, 1, 5, 4, 4, 4, 4, 4, 0],
      nextPlayerId: 'u-1',
      turnTimeLeft: 59,
      player1Id: 'u-1',
      player2Id: 'u-2',
      seq: 1,
      lastMove: {
        pitIndex: 3,
        stoneCount: 4,
        player: 0,
        extraTurn: true,
      },
    });

    expect(useGameStore.getState().serverSeq).toBe(1);
    expect(useGameStore.getState().lastMoveInfo).toEqual({
      pitIndex: 3,
      stoneCount: 4,
      player: 0,
      extraTurn: true,
      nextBoard: [4, 4, 4, 0, 5, 5, 1, 5, 4, 4, 4, 4, 4, 0],
      seq: 1,
    });
  });
});
