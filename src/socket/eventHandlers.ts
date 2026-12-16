import { useGameStore } from '../store/gameStore';
import { socketHandler } from './socketHandler';
import { playSound } from '../audio/soundManager';
import { showToast } from '../components/toastStore';
import { track } from '../utils/analytics';
import type {
  StateSnapshot,
  RoundStartPayload,
  GraceStartedPayload,
  RoundLockedPayload,
  RoundValidationStatusPayload,
  RoundResultsPayload,
  AnswerContest,
  AnswerVerdict,
  ContestVote,
  AnswerContestStatus,
  RoundSummaryPhase,
  MatchSummaryPayload,
  PlayerConnectedPayload,
  PlayerDisconnectedPayload,
  PlayerReconnectedPayload,
  PlayerEliminatedPayload,
  AnswerAckPayload,
  StateTransitionPayload,
  SocketErrorPayload,
  ValidationErrorPayload,
} from '../types';

/**
 * A non-host player intentionally left the room.
 */
function handlePlayerLeft(payload: unknown): void {
  const data = payload as { userId: string; displayName: string };
  if (!data?.userId) {
    console.error('[EventHandler] Invalid player-left payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;

  store.setRoom({
    ...room,
    players: room.players.filter((p) => p.id !== data.userId && p.userId !== data.userId),
  });

  if (data.displayName) {
    showToast(`${data.displayName} left the room`, 'info');
  }
}

/**
 * Host left — leadership transferred to another player.
 */
function handleHostChanged(payload: unknown): void {
  const data = payload as { newHostId: string; displayName: string };
  if (!data?.newHostId) {
    console.error('[EventHandler] Invalid host-changed payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;

  store.setRoom({ ...room, hostId: data.newHostId });

  const myUserId = store.session?.userId;
  if (data.newHostId === myUserId) {
    showToast('You are now the host!', 'host');
  } else if (data.displayName) {
    showToast(`${data.displayName} is now the host`, 'host');
  }
}

/**
 * Received on join/reconnect. Full room state to hydrate the store.
 */
function handleStateSnapshot(payload: unknown): void {
  const data = payload as StateSnapshot;
  if (!data?.room || !data?.players) {
    console.error('[EventHandler] Invalid state-snapshot payload:', payload);
    useGameStore.getState().setIsRejoining(false);
    return;
  }

  const store = useGameStore.getState();

  // Map server room state to our store shape
  store.setRoom({
    roomCode: data.room.code,
    hostId: data.room.hostId,
    players: data.players,
    settings: {
      roundDuration: data.room.roundDuration,
      totalRounds: data.room.totalRounds,
      categoryPackId: '',
    },
    status: mapRoomStatus(data.room.status),
    isPublic: (data.room as { isPublic?: boolean }).isPublic ?? false,
    autoStartCountdown: null,
  });

  track('room_joined', { roomCode: data.room.code, playerCount: data.players.length });

  // Map current round if active
  if (data.currentRound) {
    const phase = deriveRoundPhase(data.currentRound);
    store.setRound({
      roundNumber: data.currentRound.roundNumber,
      totalRounds: data.room.totalRounds,
      letter: data.currentRound.letter,
      categories: data.currentRound.categories,
      phase: data.room.status === 'ROUND_SUMMARY' ? 'results' : phase,
      endsAt: data.currentRound.endTimestamp ?? 0,
      summaryEndTimestamp: data.currentRound.summaryEndTimestamp ?? undefined,
      contestSubmissionEndTimestamp:
        data.currentRound.contestSubmissionEndTimestamp ?? undefined,
      summaryPhase: data.currentRound.summaryPhase,
      graceEndsAt: data.currentRound.graceEndTimestamp ?? undefined,
    });
  }

  // Restore answers from server (server-authoritative)
  if (data.myAnswers) {
    useGameStore.setState({ answers: data.myAnswers });
  }

  if (data.roundResults) {
    const contests = data.answerContests ?? data.roundResults.contests ?? [];
    useGameStore.setState({
      roundResults: data.roundResults,
      answerContests: contests.map((contest) => normalizeAnswerContest(contest)).filter(
        (contest): contest is AnswerContest => contest !== null,
      ),
      roundResultsFinal: data.roundResultsFinal ?? data.roundResults.isFinal ?? false,
      contestSubmissionPending: null,
      voteSubmissionPending: null,
    });
    const round = useGameStore.getState().round;
    if (round && round.roundNumber === data.roundResults.roundNumber) {
      useGameStore.setState({
        round: {
          ...round,
          phase: 'results',
          summaryEndTimestamp:
            data.roundResults.summaryEndTimestamp ??
            data.currentRound?.summaryEndTimestamp ??
            round.summaryEndTimestamp,
          contestSubmissionEndTimestamp:
            data.roundResults.contestSubmissionEndTimestamp ??
            data.currentRound?.contestSubmissionEndTimestamp ??
            round.contestSubmissionEndTimestamp,
          summaryPhase: data.roundResults.summaryPhase,
        },
      });
    }
  } else if (data.answerContests) {
    useGameStore.setState({
      answerContests: data.answerContests.map((contest) => normalizeAnswerContest(contest)).filter(
        (contest): contest is AnswerContest => contest !== null,
      ),
      contestSubmissionPending: null,
      voteSubmissionPending: null,
    });
  }

  store.setIsRejoining(false);
  store.setHasPassedLanding(true);
}

/**
 * Someone joined the room.
 */
function handlePlayerConnected(payload: unknown): void {
  const data = payload as PlayerConnectedPayload;
  if (!data?.playerId) {
    console.error('[EventHandler] Invalid player-connected payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;

  // Add player if not already present
  if (room.players.some((p) => p.id === data.playerId)) return;

  store.setRoom({
    ...room,
    players: [
      ...room.players,
      {
        id: data.playerId,
        userId: data.playerId,
        displayName: data.displayName,
        avatarId: data.avatarId || '',
        status: 'CONNECTED',
        totalScore: 0,
      },
    ],
  });

  showToast(`${data.displayName} joined the room`, 'join');
  playSound('playerJoin');
}

/**
 * Someone lost connection.
 */
function handlePlayerDisconnected(payload: unknown): void {
  const data = payload as PlayerDisconnectedPayload;
  if (!data?.playerId) {
    console.error('[EventHandler] Invalid player-disconnected payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;

  // Update player status
  store.setRoom({
    ...room,
    players: room.players.map((p) =>
      p.id === data.playerId ? { ...p, status: 'DISCONNECTED' as const } : p
    ),
  });

  // Add to disconnected players tracking
  store.addDisconnectedPlayer({
    playerId: data.playerId,
    displayName: data.displayName,
    avatarId: '',
    expiresAt: Date.now() + 60000, // 60s default grace window
  });
}

/**
 * Someone came back.
 */
function handlePlayerReconnected(payload: unknown): void {
  const data = payload as PlayerReconnectedPayload;
  if (!data?.playerId) {
    console.error('[EventHandler] Invalid player-reconnected payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;

  // Update player status back to connected
  store.setRoom({
    ...room,
    players: room.players.map((p) =>
      p.id === data.playerId ? { ...p, status: 'CONNECTED' as const } : p
    ),
  });

  store.removeDisconnectedPlayer(data.playerId);
}

/**
 * Player missed reconnect window — eliminated.
 */
function handlePlayerEliminated(payload: unknown): void {
  const data = payload as PlayerEliminatedPayload;
  if (!data?.playerId) {
    console.error('[EventHandler] Invalid player-eliminated payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;

  store.setRoom({
    ...room,
    players: room.players.map((p) =>
      p.id === data.playerId ? { ...p, status: 'ELIMINATED' as const } : p
    ),
  });

  store.removeDisconnectedPlayer(data.playerId);
}

/**
 * Auto-start countdown for public/quick-match rooms.
 */
function handleAutoStartCountdown(payload: unknown): void {
  const data = payload as { seconds: number };
  if (data?.seconds == null) return;
  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;
  store.setRoom({ ...room, autoStartCountdown: data.seconds });
}

/**
 * New round begins.
 */
function handleRoundStart(payload: unknown): void {
  const data = payload as RoundStartPayload;
  if (!data?.roundNumber || !data?.letter || !data?.categories) {
    console.error('[EventHandler] Invalid round-start payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const totalRounds = store.room?.settings?.totalRounds ?? data.roundNumber;

  store.setRoundValidationStatus(null);
  store.setRound({
    roundNumber: data.roundNumber,
    totalRounds,
    letter: data.letter,
    categories: data.categories,
    phase: 'input', // go straight to input, letter is shown inline
    endsAt: data.endTimestamp,
  });
}

/**
 * Server confirmed our answer was saved.
 */
function handleAnswerAck(payload: unknown): void {
  const data = payload as AnswerAckPayload;
  if (!data?.category) {
    console.error('[EventHandler] Invalid answer-ack payload:', payload);
    return;
  }
  // Answer acknowledged — no store mutation needed, just confirmation
  // Could be used for UI feedback (checkmark per field)
}

/**
 * Someone hit stop, grace period begins.
 */
function handleGraceStarted(payload: unknown): void {
  const data = payload as GraceStartedPayload;
  if (!data?.triggeredBy || !data?.graceEndTimestamp) {
    console.error('[EventHandler] Invalid grace-started payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const round = store.round;
  if (!round) return;

  store.setRound({
    ...round,
    phase: 'grace',
    graceEndsAt: data.graceEndTimestamp,
    graceTriggeredBy: data.triggeredBy.displayName,
  });

  showToast(`⚡ ${data.triggeredBy.displayName} said STOP! 15 seconds left.`, 'stop');
}

/**
 * No more submissions accepted.
 */
function handleRoundLocked(payload: unknown): void {
  const data = payload as RoundLockedPayload;
  if (!data) {
    console.error('[EventHandler] Invalid round-locked payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  store.setPhase('locked');
}

/**
 * Round scoring complete — show results.
 */
function handleRoundResults(payload: unknown): void {
  applyRoundResults(payload, false);
}

function handleRoundResultsFinal(payload: unknown): void {
  applyRoundResults(payload, true);
}

function applyRoundResults(payload: unknown, isFinal: boolean): void {
  const data = payload as RoundResultsPayload;
  const store = useGameStore.getState();
  const previousResults = store.roundResults;
  const summaryEndTimestamp = Number.isFinite(data?.summaryEndTimestamp)
    ? data.summaryEndTimestamp
    : isFinal
      ? previousResults?.summaryEndTimestamp
      : undefined;
  const contestSubmissionEndTimestamp = Number.isFinite(
    data?.contestSubmissionEndTimestamp,
  )
    ? data.contestSubmissionEndTimestamp
    : isFinal
      ? previousResults?.contestSubmissionEndTimestamp
      : undefined;
  if (
    !Array.isArray(data?.players) ||
    data.players.some((player) => typeof player.userId !== 'string' || !player.userId) ||
    typeof summaryEndTimestamp !== 'number' ||
    typeof contestSubmissionEndTimestamp !== 'number' ||
    !isRoundSummaryPhase(data.summaryPhase) ||
    (!isFinal && typeof data.isFinal !== 'boolean')
  ) {
    console.error('[EventHandler] Invalid round-results payload:', payload);
    return;
  }

  const finalized = isFinal || data.isFinal === true || data.summaryPhase === 'FINALIZED';
  if (!finalized && store.roundResultsFinal) return;
  const round = store.round;
  if (!round) return;
  const summaryPhase: RoundSummaryPhase = finalized
    ? 'FINALIZED'
    : data.summaryPhase;
  const resultRoundNumber = Number.isFinite(data.roundNumber)
    ? data.roundNumber
    : round.roundNumber;
  const resultsPayload: RoundResultsPayload = {
    ...store.roundResults,
    ...data,
    roundNumber: resultRoundNumber,
    letter: data.letter ?? store.roundResults?.letter ?? round.letter,
    categories: data.categories ?? store.roundResults?.categories ?? round.categories,
    players: data.players,
    summaryEndTimestamp,
    contestSubmissionEndTimestamp,
    summaryPhase,
    isFinal: finalized,
  };

  // Snapshot current rankings before overwriting so the UI can show deltas
  const existing = store.roundResults;
  if (existing?.players?.length) {
    const sorted = [...existing.players].sort((a, b) => b.totalScore - a.totalScore);
    const snapshot: Record<string, number> = {};
    sorted.forEach((p, i) => { snapshot[p.playerId] = i + 1; });
    store.setPreviousRoundRanks(snapshot);
  }

  // Store the full results payload for the results screen
  useGameStore.setState({
    round: {
      ...round,
      roundNumber: resultRoundNumber,
      phase: 'results',
      summaryEndTimestamp,
      contestSubmissionEndTimestamp,
      summaryPhase,
    },
    roundResults: resultsPayload,
    answerContests: Array.isArray(data.contests)
      ? data.contests.map((contest) => normalizeAnswerContest(contest)).filter(
          (contest): contest is AnswerContest => contest !== null,
        )
      : store.answerContests,
    roundResultsFinal: finalized,
    contestSubmissionPending: null,
    voteSubmissionPending: null,
    roundValidationStatus: null,
  });
}

function handleRoundContestVotingStarted(payload: unknown): void {
  const data = payload as { roundNumber?: unknown; summaryEndTimestamp?: unknown };
  if (
    typeof data?.roundNumber !== 'number' ||
    !Number.isFinite(data.roundNumber) ||
    typeof data.summaryEndTimestamp !== 'number' ||
    !Number.isFinite(data.summaryEndTimestamp)
  ) {
    console.error('[EventHandler] Invalid round-contest-voting-started payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  if (
    !store.round ||
    store.round.phase !== 'results' ||
    store.round.roundNumber !== data.roundNumber ||
    store.roundResultsFinal
  ) return;
  const deadline = data.summaryEndTimestamp;
  useGameStore.setState((state) => ({
    round: state.round
      ? {
          ...state.round,
          summaryEndTimestamp: deadline,
          summaryPhase: 'CONTEST_VOTING',
        }
      : null,
    roundResults: state.roundResults
      ? {
          ...state.roundResults,
          summaryEndTimestamp: deadline,
          summaryPhase: 'CONTEST_VOTING',
        }
      : null,
  }));
}

function handleAnswerContestUpdated(payload: unknown): void {
  const data = payload as Record<string, unknown> | null;
  const contestId = data?.contestId ?? data?.id;
  if (!data || typeof contestId !== 'string' || !contestId) {
    console.error('[EventHandler] Invalid answer-contest-updated payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const index = store.answerContests.findIndex((contest) => contest.id === contestId);
  const normalized = normalizeAnswerContest(payload);
  const existing = index >= 0 ? store.answerContests[index] : null;
  if (!normalized && !existing) {
    console.error('[EventHandler] Invalid answer-contest-updated payload:', payload);
    return;
  }

  const baseline = existing ?? normalized;
  if (!baseline) return;
  const next = [...store.answerContests];
  const hasMyVote = Object.prototype.hasOwnProperty.call(data, 'myVote');
  const myVoteUpdated = hasMyVote || normalized?.myVote !== undefined;
  const hasVotedProvided = typeof data.hasVoted === 'boolean';
  const hasAgreeVotes =
    typeof data.agreeVotes === 'number' && Number.isFinite(data.agreeVotes);
  const hasDisagreeVotes =
    typeof data.disagreeVotes === 'number' && Number.isFinite(data.disagreeVotes);
  const hasStatus = isAnswerContestStatus(data.status);
  const updated: AnswerContest = {
    ...baseline,
    ...(normalized ?? {}),
    id: contestId,
    agreeVotes: hasAgreeVotes
      ? data.agreeVotes as number
      : normalized?.agreeVotes ?? existing?.agreeVotes ?? 0,
    disagreeVotes: hasDisagreeVotes
      ? data.disagreeVotes as number
      : normalized?.disagreeVotes ?? existing?.disagreeVotes ?? 0,
    status: hasStatus
      ? data.status as AnswerContestStatus
      : normalized?.status ?? existing?.status,
    myVote: myVoteUpdated ? normalized?.myVote ?? null : existing?.myVote,
    hasVoted: hasVotedProvided
      ? data.hasVoted as boolean
      : myVoteUpdated
        ? normalized?.myVote != null
        : existing?.hasVoted,
  };
  if (index >= 0) next[index] = updated;
  else next.push(updated);

  const summaryEndTimestamp = data?.summaryEndTimestamp;
  const deadlineIsValid =
    typeof summaryEndTimestamp === 'number' && Number.isFinite(summaryEndTimestamp);
  const deadline = deadlineIsValid ? summaryEndTimestamp as number : undefined;
  useGameStore.setState({
    answerContests: next,
    contestSubmissionPending:
      updated.playerId === store.session?.userId ||
      updated.playerId === store.room?.players.find(
        (player) => player.userId === store.session?.userId,
      )?.id
        ? null
        : store.contestSubmissionPending,
    voteSubmissionPending:
      updated.id === store.voteSubmissionPending && myVoteUpdated
        ? null
        : store.voteSubmissionPending,
  });
  if (deadline !== undefined && store.round?.phase === 'results') {
    useGameStore.setState((state) => ({
      round: state.round
        ? { ...state.round, summaryEndTimestamp: deadline }
        : null,
      roundResults: state.roundResults
        ? { ...state.roundResults, summaryEndTimestamp: deadline }
        : null,
    }));
  }
}

function normalizeAnswerContest(value: unknown): AnswerContest | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  const answer = data.answer && typeof data.answer === 'object'
    ? data.answer as Record<string, unknown>
    : {};
  const playerId = data.playerId ?? data.ownerPlayerId ?? data.answerPlayerId ??
    data.answerOwnerId ?? answer.playerId ?? answer.ownerId;
  const category = data.category ?? data.answerCategory ?? answer.category;
  const proposedVerdict =
    data.proposedVerdict ?? data.proposedSeverity ?? data.verdict;
  if (
    typeof playerId !== 'string' ||
    typeof category !== 'string' ||
    !isAnswerVerdict(proposedVerdict)
  ) {
    return null;
  }

  const votes = data.votes && typeof data.votes === 'object'
    ? data.votes as Record<string, unknown>
    : {};
  const voteList = Array.isArray(data.votes) ? data.votes : [];
  const store = useGameStore.getState();
  const resultOwner = store.roundResults?.players.find(
    (player) => player.playerId === playerId || player.userId === playerId,
  );
  const roomPlayerId = resultOwner?.playerId ?? playerId;
  const myPlayerId = store.room?.players.find(
    (player) => player.userId === store.session?.userId,
  )?.id;
  const myVoteFromList = voteList
    .map((vote) => vote && typeof vote === 'object' ? vote as Record<string, unknown> : null)
    .find((vote) =>
      vote && [vote.userId, vote.playerId, vote.voterId].some((id) =>
        typeof id === 'string' && (id === store.session?.userId || id === myPlayerId),
      ),
    );
  const myVote = data.myVote && typeof data.myVote === 'object'
    ? (data.myVote as Record<string, unknown>).vote
    : data.myVote;
  const voterIsMe = [data.voterId, data.userId, data.playerId].some((id) =>
    typeof id === 'string' && (id === store.session?.userId || id === myPlayerId),
  );
  const rawMyVote = Object.prototype.hasOwnProperty.call(data, 'myVote')
    ? myVote
    : data.currentPlayerVote ??
      (voterIsMe ? data.vote : undefined) ??
      myVoteFromList?.vote;
  const normalizedMyVote =
    typeof rawMyVote === 'boolean'
      ? rawMyVote ? 'agree' : 'disagree'
      : rawMyVote;
  const status = isAnswerContestStatus(data.status) ? data.status : undefined;
  const voteTotals = data.voteTotals && typeof data.voteTotals === 'object'
    ? data.voteTotals as Record<string, unknown>
    : {};
  const countVotes = (value: unknown, vote: ContestVote): number => {
    if (typeof value === 'number') return value;
    if (Array.isArray(value)) return value.length;
    return voteList.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      return (item as Record<string, unknown>).vote === vote;
    }).length;
  };
  const agreeVotes = countVotes(
    data.agreeVotes ?? data.agreeCount ?? votes.agree ?? voteTotals.agree,
    'agree',
  );
  const disagreeVotes = countVotes(
    data.disagreeVotes ?? data.disagreeCount ?? votes.disagree ?? voteTotals.disagree,
    'disagree',
  );
  const rawId = data.id ?? data.contestId ?? data.answerId;

  return {
    id: typeof rawId === 'string' ? rawId : `${roomPlayerId}:${category}`,
    playerId: roomPlayerId,
    userId: typeof data.userId === 'string' ? data.userId : resultOwner?.userId,
    category,
    proposedVerdict,
    agreeVotes,
    disagreeVotes,
    status,
    hasVoted: data.hasVoted === true ||
      (rawMyVote !== undefined && rawMyVote !== null &&
        (normalizedMyVote === 'agree' || normalizedMyVote === 'disagree')),
    myVote:
      rawMyVote === null
        ? null
        : normalizedMyVote === 'agree' || normalizedMyVote === 'disagree'
        ? normalizedMyVote
        : undefined,
  };
}

function isAnswerVerdict(value: unknown): value is AnswerVerdict {
  return value === 'exact_match' || value === 'minor_typo' || value === 'major_typo';
}

function isAnswerContestStatus(value: unknown): value is AnswerContestStatus {
  return value === 'PENDING' || value === 'ACCEPTED' || value === 'REJECTED';
}

function isRoundSummaryPhase(value: unknown): value is RoundSummaryPhase {
  return value === 'CONTEST_SUBMISSION' ||
    value === 'CONTEST_VOTING' ||
    value === 'FINALIZED';
}

/**
 * Validation progress while the server is evaluating round answers.
 */
function handleRoundValidationStatus(payload: unknown): void {
  const data = payload as RoundValidationStatusPayload;
  if (
    !data ||
    typeof data.status !== 'string' ||
    typeof data.attempt !== 'number' ||
    !Number.isFinite(data.attempt) ||
    typeof data.message !== 'string'
  ) {
    console.error('[EventHandler] Invalid round-validation-status payload:', payload);
    return;
  }

  useGameStore.getState().setRoundValidationStatus(data);
}

function handleGlobalOnlineUserCount(payload: unknown): void {
  // console.info('[EventHandler] Received global-online-user-count:', payload);
  const count = (payload as { count?: unknown } | null)?.count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
    console.error('[EventHandler] Invalid global-online-user-count payload:', payload);
    return;
  }

  useGameStore.getState().setOnlineCount(count);
  // console.info('[EventHandler] Updated onlineCount:', count);
}

/**
 * All rounds done — show final summary.
 */
function handleMatchSummary(payload: unknown): void {
  const data = payload as MatchSummaryPayload;
  if (!data?.podium) {
    console.error('[EventHandler] Invalid match-summary payload:', payload);
    return;
  }

  const store = useGameStore.getState();

  // Mark room as completed so the router can navigate to leaderboard after match summary
  const room = store.room;
  if (room) {
    store.setRoom({ ...room, status: 'completed' });
  }

  // Clear round data — game is over
  store.setRound(null);

  store.setMatchResults({
    podium: data.podium,
    allPlayers: data.allPlayers,
    totalDuration: data.totalDuration,
    shareCardUrl: data.shareCardUrl,
  });

  track('match_completed', {
    playerCount: data.allPlayers.length,
    totalDuration: data.totalDuration,
  });
}

/**
 * Room lifecycle ended.
 */
function handleRoomClosed(_payload: unknown): void {
  const store = useGameStore.getState();
  // If we have match results, don't reset — let the user view them
  // Just mark the room as completed
  if (store.matchResults) {
    const room = store.room;
    if (room) {
      store.setRoom({ ...room, status: 'completed' });
    }
    return;
  }
  // Otherwise return home without discarding the player's session.
  store.resetToHome(store.session);
}

/**
 * Room state machine transition.
 */
function handleStateTransition(payload: unknown): void {
  const data = payload as StateTransitionPayload;
  if (!data?.to) {
    console.error('[EventHandler] Invalid state-transition payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const room = store.room;
  if (!room) return;

  store.setRoom({
    ...room,
    status: mapRoomStatus(data.to),
  });
}

/**
 * Server error.
 */
function handleError(payload: unknown): void {
  const data = payload as SocketErrorPayload;
  console.error('[EventHandler] Server error:', data?.code, data?.message);
  const store = useGameStore.getState();
  store.setIsRejoining(false);
  const isContestActionError =
    data?.event === 'contest-answer' ||
    data?.event === 'vote-answer-contest' ||
    ['VOTING_NOT_STARTED', 'CONTEST_WINDOW_CLOSED', 'CANNOT_VOTE_OWN_CONTEST', 'ALREADY_VOTED']
      .includes(data?.code) ||
    (!data?.event && (store.contestSubmissionPending || store.voteSubmissionPending));
  if (isContestActionError) {
    const alreadyVoted = data?.code === 'ALREADY_VOTED';
    const contestId = data?.contestId ?? store.voteSubmissionPending;
    useGameStore.setState((state) => ({
      answerContests: alreadyVoted && contestId
        ? state.answerContests.map((contest) =>
            contest.id === contestId ? { ...contest, hasVoted: true } : contest,
          )
        : state.answerContests,
      contestSubmissionPending: null,
      voteSubmissionPending: null,
    }));
  }

  // Suppress "must join room" errors — these are stale emits after room closes
  if (data?.message?.toLowerCase().includes('must join the room')) {
    return;
  }

  const contestErrorMessages: Record<string, string> = {
    VOTING_NOT_STARTED: 'Voting has not started yet.',
    CONTEST_WINDOW_CLOSED: 'The contest window is closed.',
    CANNOT_VOTE_OWN_CONTEST: 'You cannot vote on your own contest.',
    ALREADY_VOTED: 'You have already voted on this contest.',
  };
  showToast(
    contestErrorMessages[data?.code] ?? data?.message ?? 'Something went wrong',
    'error',
  );
}

/**
 * Validation error.
 */
function handleValidationError(payload: unknown): void {
  const data = payload as ValidationErrorPayload;
  console.error('[EventHandler] Validation error for event:', data?.event, data?.errors);
}

// ===== Helpers =====

function mapRoomStatus(serverStatus: string): 'waiting' | 'in_progress' | 'completed' {
  switch (serverStatus) {
    case 'LOBBY':
      return 'waiting';
    case 'IN_PROGRESS':
    case 'ROUND_SCORING':
    case 'ROUND_SUMMARY':
      return 'in_progress';
    case 'MATCH_SUMMARY':
    case 'CLOSED':
      return 'completed';
    default:
      return 'waiting';
  }
}

function deriveRoundPhase(currentRound: {
  isLocked: boolean;
  graceEndTimestamp: number | null;
  endTimestamp: number | null;
}): 'input' | 'grace' | 'locked' {
  if (currentRound.isLocked) return 'locked';
  if (currentRound.graceEndTimestamp && currentRound.graceEndTimestamp > Date.now()) return 'grace';
  return 'input';
}

// ===== Rematch Event Handlers =====

function handleRematchRequested(payload: unknown): void {
  const data = payload as { requestedBy: { playerId: string; displayName: string } };
  if (!data?.requestedBy) {
    console.error('[EventHandler] Invalid rematch-requested payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  store.setRematch({
    status: 'pending',
    requestedBy: data.requestedBy,
    accepted: [],
    declined: [],
    newRoomCode: null,
    cancelReason: null,
  });

  showToast(`${data.requestedBy.displayName} wants a rematch!`, 'info');
}

function handleRematchUpdate(payload: unknown): void {
  const data = payload as { accepted: string[]; declined: string[]; total: number };
  if (!data) {
    console.error('[EventHandler] Invalid rematch-update payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  store.setRematch({
    accepted: data.accepted ?? [],
    declined: data.declined ?? [],
    total: data.total ?? 0,
  });
}

function handleRematchReady(payload: unknown): void {
  const data = payload as { newRoomCode: string; players: unknown[] };
  if (!data?.newRoomCode || !Array.isArray(data.players)) {
    console.error('[EventHandler] Invalid rematch-ready payload:', payload);
    return;
  }

  const store = useGameStore.getState();
  const session = store.session;
  const myPlayerId = store.room?.players.find(
    (player) => player.userId === session?.userId,
  )?.id;
  const myIds = new Set([session?.userId, myPlayerId].filter(
    (id): id is string => typeof id === 'string',
  ));
  const wasAccepted = data.players.some((player) => {
    if (typeof player === 'string') return myIds.has(player);
    if (!player || typeof player !== 'object') return false;

    const acceptedPlayer = player as {
      id?: unknown;
      playerId?: unknown;
      userId?: unknown;
    };
    return [acceptedPlayer.id, acceptedPlayer.playerId, acceptedPlayer.userId]
      .some((id) => typeof id === 'string' && myIds.has(id));
  });

  store.setRematch({
    status: 'ready',
    newRoomCode: data.newRoomCode,
  });

  if (!wasAccepted) {
    showToast('The rematch is starting without you.', 'info');
    return;
  }

  // Move the local router into the new room before waiting for its snapshot;
  // otherwise the old completed room routes back to the results loading screen.
  useGameStore.setState((state) => ({
    room: state.room
      ? { ...state.room, roomCode: data.newRoomCode, status: 'waiting' }
      : null,
    round: null,
    answers: {},
    roundResults: null,
    answerContests: [],
    roundResultsFinal: false,
    contestSubmissionPending: null,
    voteSubmissionPending: null,
    roundValidationStatus: null,
    matchResults: null,
  }));

  // Auto-navigate: emit join-room for the new room
  socketHandler.emit('join-room', { roomCode: data.newRoomCode });

  showToast('Rematch ready! Joining new room...', 'success');
}

function handleRematchCancelled(payload: unknown): void {
  const data = payload as { reason: string };

  const store = useGameStore.getState();
  store.setRematch({
    status: 'cancelled',
    cancelReason: data?.reason || 'Rematch cancelled',
  });

  showToast(data?.reason || 'Rematch cancelled', 'info');
}

// ===== Registration Function =====

/**
 * Registers all server event handlers on the socket handler.
 * Call this once after socket handler is initialized.
 */
export function registerEventHandlers(): void {
  socketHandler.onEvent('state-snapshot', handleStateSnapshot);
  socketHandler.onEvent('player-connected', handlePlayerConnected);
  socketHandler.onEvent('player-left', handlePlayerLeft);
  socketHandler.onEvent('host-changed', handleHostChanged);
  socketHandler.onEvent('player-disconnected', handlePlayerDisconnected);
  socketHandler.onEvent('player-reconnected', handlePlayerReconnected);
  socketHandler.onEvent('player-eliminated', handlePlayerEliminated);
  socketHandler.onEvent('round-start', handleRoundStart);
  socketHandler.onEvent('auto-start-countdown', handleAutoStartCountdown);
  socketHandler.onEvent('answer-ack', handleAnswerAck);
  socketHandler.onEvent('grace-started', handleGraceStarted);
  socketHandler.onEvent('round-locked', handleRoundLocked);
  socketHandler.onEvent('round-validation-status', handleRoundValidationStatus);
  socketHandler.onEvent('global-online-user-count', handleGlobalOnlineUserCount);
  socketHandler.onEvent('round-results', handleRoundResults);
  socketHandler.onEvent('round-contest-voting-started', handleRoundContestVotingStarted);
  socketHandler.onEvent('answer-contest-updated', handleAnswerContestUpdated);
  socketHandler.onEvent('round-results-final', handleRoundResultsFinal);
  socketHandler.onEvent('match-summary', handleMatchSummary);
  socketHandler.onEvent('room-closed', handleRoomClosed);
  socketHandler.onEvent('state-transition', handleStateTransition);
  socketHandler.onEvent('error', handleError);
  socketHandler.onEvent('validation-error', handleValidationError);
  socketHandler.onEvent('rematch-requested', handleRematchRequested);
  socketHandler.onEvent('rematch-update', handleRematchUpdate);
  socketHandler.onEvent('rematch-ready', handleRematchReady);
  socketHandler.onEvent('rematch-cancelled', handleRematchCancelled);
}

/**
 * Unregisters all server event handlers from the socket handler.
 */
export function unregisterEventHandlers(): void {
  socketHandler.offEvent('state-snapshot');
  socketHandler.offEvent('player-connected');
  socketHandler.offEvent('player-left');
  socketHandler.offEvent('host-changed');
  socketHandler.offEvent('player-disconnected');
  socketHandler.offEvent('player-reconnected');
  socketHandler.offEvent('player-eliminated');
  socketHandler.offEvent('round-start');
  socketHandler.offEvent('auto-start-countdown');
  socketHandler.offEvent('answer-ack');
  socketHandler.offEvent('grace-started');
  socketHandler.offEvent('round-locked');
  socketHandler.offEvent('round-validation-status');
  socketHandler.offEvent('global-online-user-count');
  socketHandler.offEvent('round-results');
  socketHandler.offEvent('round-contest-voting-started');
  socketHandler.offEvent('answer-contest-updated');
  socketHandler.offEvent('round-results-final');
  socketHandler.offEvent('match-summary');
  socketHandler.offEvent('room-closed');
  socketHandler.offEvent('state-transition');
  socketHandler.offEvent('error');
  socketHandler.offEvent('validation-error');
  socketHandler.offEvent('rematch-requested');
  socketHandler.offEvent('rematch-update');
  socketHandler.offEvent('rematch-ready');
  socketHandler.offEvent('rematch-cancelled');
}

// Export individual handlers for testing
export const eventHandlers = {
  handleStateSnapshot,
  handlePlayerConnected,
  handlePlayerDisconnected,
  handlePlayerReconnected,
  handlePlayerEliminated,
  handleRoundStart,
  handleAnswerAck,
  handleGraceStarted,
  handleRoundLocked,
  handleRoundResults,
  handleRoundContestVotingStarted,
  handleAnswerContestUpdated,
  handleRoundResultsFinal,
  handleMatchSummary,
  handleRoomClosed,
  handleGlobalOnlineUserCount,
  handleStateTransition,
  handleError,
  handleValidationError,
};
