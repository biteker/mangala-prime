import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { TournamentService } from './tournament.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { GameService } from '../game/game.service';
import { OverridePairingResult } from './dto/tournament.dto';

describe('TournamentService', () => {
  let service: TournamentService;

  const mockPrisma = {
    tournament: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    tournamentParticipant: {
      upsert: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    tournamentPairing: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    match: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    user: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  };

  const mockGameService = {
    registerOnMatchFinished: jest.fn(),
    initializeGame: jest.fn(),
    emitTournamentNextSet: jest.fn(),
    cleanUpRoom: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TournamentService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: GameService, useValue: mockGameService },
      ],
    }).compile();

    service = module.get<TournamentService>(TournamentService);
    jest.clearAllMocks();
  });

  it('should_create_tournament_with_unique_join_code', async () => {
    const now = new Date();
    mockPrisma.tournament.findUnique.mockResolvedValue(null);
    mockPrisma.tournament.create.mockResolvedValue({
      id: 't-1',
      name: 'Okul Sonbahar Turnuvası',
      joinCode: 'ABC234',
      schoolName: 'Atatürk Ortaokulu',
      format: 'SWISS',
      status: 'REGISTRATION',
      totalRounds: 5,
      currentRound: 0,
      setsPerMatch: 2,
      turnTimeLimitSecs: 59,
      affectsGlobalElo: true,
      createdById: 'teacher-1',
      createdBy: { username: 'ogretmen' },
      _count: { participants: 0 },
      createdAt: now,
    });

    const result = await service.createTournament(
      {
        name: 'Okul Sonbahar Turnuvası',
        schoolName: 'Atatürk Ortaokulu',
        totalRounds: 5,
        setsPerMatch: 2,
        affectsGlobalElo: true,
      },
      'teacher-1',
    );

    expect(result.id).toBe('t-1');
    expect(result.setsPerMatch).toBe(2);
    expect(result.affectsGlobalElo).toBe(true);
  });

  it('should_reject_start_round_from_unrelated_teacher', async () => {
    mockPrisma.tournament.findUnique.mockResolvedValue({
      id: 't-1',
      createdById: 'teacher-1',
      status: 'REGISTRATION',
      currentRound: 0,
      totalRounds: 5,
      participants: [],
      pairings: [],
    });

    await expect(
      service.startNextRound('t-1', 'teacher-2', 'TEACHER'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('should_reject_start_round_when_fewer_than_2_checked_in_players_in_check_in_mode', async () => {
    mockPrisma.tournament.findUnique.mockResolvedValue({
      id: 't-1',
      createdById: 'teacher-1',
      status: 'CHECK_IN',
      currentRound: 0,
      totalRounds: 5,
      participants: [
        {
          userId: 'u1',
          points: 0,
          checkedIn: true,
          disqualified: false,
          user: { id: 'u1', username: 's1', eloScore: 1000 },
        },
        {
          userId: 'u2',
          points: 0,
          checkedIn: false,
          disqualified: false,
          user: { id: 'u2', username: 's2', eloScore: 1000 },
        },
      ],
      pairings: [],
    });

    await expect(
      service.startNextRound('t-1', 'teacher-1', 'TEACHER'),
    ).rejects.toThrow(BadRequestException);
  });

  it('should_auto_start_set_2_with_swapped_roles_when_set_1_finishes_in_2_set_tournament', async () => {
    jest.useFakeTimers();
    try {
      mockPrisma.match.findUnique.mockResolvedValue({
        id: 'match-set-1',
        tournament: {
          id: 't-1',
          status: 'IN_PROGRESS',
          currentRound: 1,
          setsPerMatch: 2,
          affectsGlobalElo: true,
        },
        tournamentPairing: {
          id: 'pair-1',
          round: 1,
          tableNumber: 1,
          player1Id: 'u1',
          player2Id: 'u2',
          setNumber: 1,
          p1SetWins: 0,
          p2SetWins: 0,
          result: 'PENDING',
        },
      });
      mockPrisma.tournamentPairing.update.mockResolvedValue({});
      mockPrisma.tournamentPairing.findUnique.mockResolvedValue({
        id: 'pair-1',
        result: 'PENDING',
        setNumber: 2,
      });
      mockPrisma.tournament.findUnique.mockResolvedValue({
        id: 't-1',
        status: 'IN_PROGRESS',
        currentRound: 1,
      });
      mockPrisma.match.create.mockResolvedValue({ id: 'match-set-2' });
      mockPrisma.user.findMany.mockResolvedValue([
        { id: 'u1', username: 'ali' },
        { id: 'u2', username: 'veli' },
      ]);

      await service.onMatchFinished('match-set-1', 'u1');

      // Before 5s elapses, Set 2 must NOT have started yet
      expect(mockPrisma.match.create).not.toHaveBeenCalled();
      expect(mockGameService.initializeGame).not.toHaveBeenCalled();

      // During the 5s window, getMyActiveStatus reports isPreparingNextSet: true
      mockPrisma.match.findFirst.mockResolvedValueOnce(null);
      mockPrisma.tournamentParticipant.findFirst.mockResolvedValueOnce({
        tournament: {
          id: 't-1',
          name: 'Bahar Kupası',
          status: 'IN_PROGRESS',
          currentRound: 1,
          totalRounds: 3,
          setsPerMatch: 2,
        },
      });
      const statusDuringDelay = await service.getMyActiveStatus('u1');
      expect(statusDuringDelay.isPreparingNextSet).toBe(true);
      expect(statusDuringDelay.isLockedInTournament).toBe(true);
      expect(statusDuringDelay.activeSetNumber).toBe(2);

      // Advance 5s -> Set 2 starts with swapped P1/P2
      await jest.advanceTimersByTimeAsync(5000);

      expect(mockPrisma.match.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          player1Id: 'u2',
          player2Id: 'u1',
          isFriendly: false,
          tournamentId: 't-1',
          tournamentPairingId: 'pair-1',
        }) as Record<string, unknown>,
      });
      expect(mockGameService.initializeGame).toHaveBeenCalledWith(
        'match-set-2',
        'u2',
        'u1',
        {
          tournamentId: 't-1',
          setNumber: 2,
          setsPerMatch: 2,
        },
      );
      expect(mockGameService.emitTournamentNextSet).toHaveBeenCalledWith({
        oldMatchId: 'match-set-1',
        newMatchId: 'match-set-2',
        tournamentId: 't-1',
        setNumber: 2,
        setsPerMatch: 2,
        player1Id: 'u2',
        player2Id: 'u1',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('should_allow_referee_override_and_clean_up_active_match', async () => {
    mockPrisma.tournament.findUnique
      .mockResolvedValueOnce({
        id: 't-1',
        createdById: 'teacher-1',
        status: 'IN_PROGRESS',
        currentRound: 1,
        totalRounds: 3,
      })
      .mockResolvedValueOnce({
        id: 't-1',
        participants: [],
        pairings: [],
      })
      .mockResolvedValueOnce({
        id: 't-1',
        status: 'IN_PROGRESS',
        currentRound: 1,
        totalRounds: 3,
        pairings: [],
      });

    mockPrisma.tournamentPairing.findUnique.mockResolvedValue({
      id: 'pair-1',
      tournamentId: 't-1',
      matches: [{ id: 'active-m-1' }],
    });
    mockPrisma.match.update.mockResolvedValue({});
    mockPrisma.tournamentPairing.update.mockResolvedValue({});

    const res = await service.overridePairingResult(
      't-1',
      'pair-1',
      OverridePairingResult.NO_SHOW_P2,
      'teacher-1',
      'TEACHER',
    );

    expect(res.result).toBe('NO_SHOW_P2');
    expect(mockGameService.cleanUpRoom).toHaveBeenCalledWith('active-m-1');
  });

  it('should_report_locked_in_tournament_for_active_match_or_in_progress_participant', async () => {
    // 1) Aktif turnuva maçı varken
    mockPrisma.match.count.mockResolvedValueOnce(1);
    expect(await service.isUserLockedInTournament('u1')).toBe(true);

    mockPrisma.match.findFirst.mockResolvedValueOnce({
      id: 'm-active-1',
      player1Id: 'u1',
      player2Id: 'u2',
      player1: { username: 'ali' },
      player2: { username: 'veli' },
      tournamentPairing: { setNumber: 1 },
      tournament: {
        id: 't-1',
        name: 'Bahar Kupası',
        status: 'IN_PROGRESS',
        currentRound: 2,
        totalRounds: 5,
        setsPerMatch: 2,
      },
    });
    const activeMatchStatus = await service.getMyActiveStatus('u1');
    expect(activeMatchStatus).toEqual({
      hasActiveTournamentMatch: true,
      isLockedInTournament: true,
      activeTournamentId: 't-1',
      activeTournamentName: 'Bahar Kupası',
      activeTournamentStatus: 'IN_PROGRESS',
      currentRound: 2,
      totalRounds: 5,
      activeMatchId: 'm-active-1',
      activeSetNumber: 1,
      setsPerMatch: 2,
      opponentUsername: 'veli',
    });

    // 2) Tur arasında beklerken (CHECK_IN veya IN_PROGRESS katılımcı)
    mockPrisma.match.count.mockResolvedValueOnce(0);
    mockPrisma.tournamentParticipant.count.mockResolvedValueOnce(1);
    expect(await service.isUserLockedInTournament('u1')).toBe(true);

    mockPrisma.match.findFirst.mockResolvedValueOnce(null);
    mockPrisma.tournamentParticipant.findFirst.mockResolvedValueOnce({
      tournament: {
        id: 't-1',
        name: 'Bahar Kupası',
        status: 'IN_PROGRESS',
        currentRound: 2,
        totalRounds: 5,
        setsPerMatch: 2,
      },
    });
    const waitingStatus = await service.getMyActiveStatus('u1');
    expect(waitingStatus).toEqual({
      hasActiveTournamentMatch: false,
      isLockedInTournament: true,
      activeTournamentId: 't-1',
      activeTournamentName: 'Bahar Kupası',
      activeTournamentStatus: 'IN_PROGRESS',
      currentRound: 2,
      totalRounds: 5,
      activeMatchId: null,
      activeSetNumber: null,
      setsPerMatch: 2,
      opponentUsername: null,
    });

    // 3) Kilit yokken
    mockPrisma.match.count.mockResolvedValueOnce(0);
    mockPrisma.tournamentParticipant.count.mockResolvedValueOnce(0);
    expect(await service.isUserLockedInTournament('u1')).toBe(false);

    mockPrisma.match.findFirst.mockResolvedValueOnce(null);
    mockPrisma.tournamentParticipant.findFirst.mockResolvedValueOnce(null);
    const unlockedStatus = await service.getMyActiveStatus('u1');
    expect(unlockedStatus.isLockedInTournament).toBe(false);
    expect(unlockedStatus.hasActiveTournamentMatch).toBe(false);
    expect(unlockedStatus.activeTournamentId).toBeNull();
  });

  it('should_notify_players_locked_callback_when_starting_round', async () => {
    const lockedCallback = jest.fn();
    service.registerOnPlayersLocked(lockedCallback);

    mockPrisma.tournament.findUnique
      .mockResolvedValueOnce({
        id: 't-1',
        createdById: 'teacher-1',
        status: 'CHECK_IN',
        currentRound: 0,
        totalRounds: 3,
        setsPerMatch: 1,
        affectsGlobalElo: false,
        participants: [
          {
            userId: 'u1',
            points: 0,
            checkedIn: true,
            disqualified: false,
            user: { id: 'u1', username: 'ali', eloScore: 1000 },
          },
          {
            userId: 'u2',
            points: 0,
            checkedIn: true,
            disqualified: false,
            user: { id: 'u2', username: 'veli', eloScore: 1050 },
          },
        ],
        pairings: [],
      })
      .mockResolvedValueOnce({
        id: 't-1',
        participants: [
          {
            userId: 'u1',
            points: 0,
            disqualified: false,
            user: { eloScore: 1000 },
          },
          {
            userId: 'u2',
            points: 0,
            disqualified: false,
            user: { eloScore: 1050 },
          },
        ],
        pairings: [],
      });

    mockPrisma.tournament.update.mockResolvedValue({});
    mockPrisma.tournamentPairing.create.mockResolvedValue({ id: 'pair-1' });
    mockPrisma.match.create.mockResolvedValue({ id: 'match-1' });
    mockGameService.initializeGame.mockResolvedValue({});

    const res = await service.startNextRound('t-1', 'teacher-1', 'TEACHER');

    expect(res).toEqual({ round: 1, pairingsCreated: 1 });
    expect(lockedCallback).toHaveBeenCalledWith(['u1', 'u2']);
  });

  it('should_cancel_pending_set_2_when_referee_overrides_during_5s_delay', async () => {
    jest.useFakeTimers();
    try {
      mockPrisma.match.findUnique.mockResolvedValue({
        id: 'match-set-1',
        tournament: {
          id: 't-1',
          status: 'IN_PROGRESS',
          currentRound: 1,
          setsPerMatch: 2,
          affectsGlobalElo: false,
        },
        tournamentPairing: {
          id: 'pair-cancel',
          round: 1,
          tableNumber: 1,
          player1Id: 'u1',
          player2Id: 'u2',
          setNumber: 1,
          p1SetWins: 0,
          p2SetWins: 0,
          result: 'PENDING',
        },
      });
      mockPrisma.tournamentPairing.update.mockResolvedValue({});

      await service.onMatchFinished('match-set-1', 'u1');

      mockPrisma.tournament.findUnique
        .mockResolvedValueOnce({
          id: 't-1',
          createdById: 'teacher-1',
          status: 'IN_PROGRESS',
          currentRound: 1,
          totalRounds: 3,
        })
        .mockResolvedValueOnce({
          id: 't-1',
          participants: [],
          pairings: [],
        })
        .mockResolvedValueOnce({
          id: 't-1',
          status: 'IN_PROGRESS',
          currentRound: 1,
          totalRounds: 3,
        });
      mockPrisma.tournamentPairing.findUnique.mockResolvedValueOnce({
        id: 'pair-cancel',
        tournamentId: 't-1',
        matches: [],
      });

      await service.overridePairingResult(
        't-1',
        'pair-cancel',
        OverridePairingResult.P1_WIN,
        'teacher-1',
        'TEACHER',
      );

      await jest.advanceTimersByTimeAsync(5000);
      expect(mockPrisma.match.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('should_reject_knockout_tournament_format', async () => {
    await expect(
      service.createTournament(
        {
          name: 'Eleme Test',
          format: 'KNOCKOUT',
          totalRounds: 3,
          setsPerMatch: 1,
          affectsGlobalElo: false,
        },
        'teacher-1',
      ),
    ).rejects.toThrow('Eleme (Knockout)');
  });
});
