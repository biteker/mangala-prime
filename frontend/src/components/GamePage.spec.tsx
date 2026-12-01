import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { GameEndReason } from '@mangala/shared';

const mockSocket = {
  connected: true,
  active: true,
  on: vi.fn().mockReturnThis(),
  emit: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => mockSocket),
}));

vi.mock('./MangalaBoard/MangalaReactBoard', () => ({
  MangalaReactBoard: () => <div data-testid="mangala-board" />,
}));

vi.mock('../lib/api-client', () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({
      hasActiveTournamentMatch: false,
      isLockedInTournament: true,
      activeTournamentId: 't-1',
      activeTournamentName: 'Okul Turnuvası',
      activeTournamentStatus: 'IN_PROGRESS',
      currentRound: 1,
      totalRounds: 5,
      activeMatchId: null,
      activeSetNumber: null,
      setsPerMatch: 2,
      opponentUsername: null,
    }),
  },
}));

import { GamePage } from './GamePage';
import { useAuthStore } from '../stores/auth.store';
import { useGameStore } from '../stores/game.store';
import { useTournamentStore } from '../stores/tournament.store';

describe('GamePage (Tournament Redirect & Set Transition)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    window.location.hash = '#/game';
    useTournamentStore.getState().disconnectTournament();
    useGameStore.getState().disconnectGame();
    useAuthStore.setState({
      accessToken: 'jwt-token',
      user: {
        id: 'u1',
        username: 'ali',
        role: 'STUDENT',
        elo: 1050,
        totalMatches: 4,
        wins: 2,
        losses: 2,
      },
    });
  });

  afterEach(() => {
    cleanup();
    useGameStore.getState().disconnectGame();
    vi.useRealTimers();
  });

  it('should_navigate_to_tournaments_and_stay_there_when_return_to_tournament_button_clicked', () => {
    useGameStore.setState({
      socket: mockSocket as never,
      matchId: 't-match-final',
      tournamentId: 't-1',
      tournamentSetNumber: 2,
      tournamentSetsPerMatch: 2,
      nextTournamentMatchId: null,
      yourColor: 0,
      opponentUsername: 'veli',
      opponentElo: 1000,
      board: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22],
      gameOverDetails: {
        matchId: 't-match-final',
        winnerId: 'u1',
        reason: GameEndReason.NORMAL,
        p1EloChange: 0,
        p2EloChange: 0,
        finalBoard: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22],
      },
    });

    render(<GamePage />);

    const returnBtn = screen.getByRole('button', {
      name: /Turnuva Salonuna Dön/i,
    });
    fireEvent.click(returnBtn);

    expect(window.location.hash).toBe('#/tournaments');
    expect(useGameStore.getState().matchId).toBeNull();
  });

  it('should_auto_navigate_to_tournaments_after_8s_on_tournament_round_end', () => {
    useGameStore.setState({
      socket: mockSocket as never,
      matchId: 't-match-final',
      tournamentId: 't-1',
      tournamentSetNumber: 1,
      tournamentSetsPerMatch: 1,
      nextTournamentMatchId: null,
      yourColor: 0,
      opponentUsername: 'veli',
      opponentElo: 1000,
      board: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22],
      gameOverDetails: {
        matchId: 't-match-final',
        winnerId: 'u1',
        reason: GameEndReason.NORMAL,
        p1EloChange: 0,
        p2EloChange: 0,
        finalBoard: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22],
      },
    });

    render(<GamePage />);

    act(() => {
      vi.advanceTimersByTime(8000);
    });

    expect(window.location.hash).toBe('#/tournaments');
    expect(useGameStore.getState().matchId).toBeNull();
  });

  it('should_render_set_2_synced_wait_message_and_trigger_6_5s_fallback_poll', async () => {
    useGameStore.setState({
      socket: mockSocket as never,
      matchId: 't-match-set-1',
      tournamentId: 't-1',
      tournamentSetNumber: 1,
      tournamentSetsPerMatch: 2,
      nextTournamentMatchId: null,
      yourColor: 0,
      opponentUsername: 'veli',
      opponentElo: 1000,
      board: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22],
      gameOverDetails: {
        matchId: 't-match-set-1',
        winnerId: 'u1',
        reason: GameEndReason.NORMAL,
        p1EloChange: 0,
        p2EloChange: 0,
        finalBoard: [0, 0, 0, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 22],
      },
    });

    render(<GamePage />);

    expect(
      screen.queryByRole('button', { name: /Hemen 2\. Sete Geç/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/2\. Set \(Taraf Değişimi\) 5 saniye içinde/i),
    ).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(6500);
      await Promise.resolve();
    });

    expect(window.location.hash).toBe('#/game');
  });

  it('should_unlock_stuck_animation_via_dynamic_watchdog_and_emit_diagnostic', () => {
    mockSocket.connected = true;
    useGameStore.setState({
      socket: mockSocket as never,
      matchId: 't-match-watchdog',
      yourColor: 0,
      currentPlayerId: 'u1',
      opponentUsername: 'veli',
      opponentElo: 1000,
      board: [4, 4, 4, 4, 4, 4, 0, 4, 4, 4, 4, 4, 4, 0],
      serverSeq: 0,
      lastMoveInfo: null,
    });

    render(<GamePage />);

    // Simulate seq increase with 4-stone move -> starts animation
    act(() => {
      useGameStore.setState({
        board: [4, 4, 4, 0, 5, 5, 1, 5, 4, 4, 4, 4, 4, 0],
        serverSeq: 1,
        lastMoveInfo: {
          pitIndex: 3,
          stoneCount: 4,
          player: 0,
          extraTurn: true,
          nextBoard: [4, 4, 4, 0, 5, 5, 1, 5, 4, 4, 4, 4, 4, 0],
          seq: 1,
        },
      });
    });

    // Advance past dynamic watchdog (max(3500, 4*220+1800) = 3500ms)
    act(() => {
      vi.advanceTimersByTime(3600);
    });

    expect(mockSocket.emit).toHaveBeenCalledWith(
      'game:client_diagnostic',
      expect.objectContaining({
        event: 'ANIMATION_WATCHDOG_TIMEOUT',
        level: 'WARN',
        matchId: 't-match-watchdog',
        seq: 1,
      }),
    );
  });
});
