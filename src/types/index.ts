// ===== Core Data Types =====

export interface PlayerInfo {
  id: string;
  userId: string;
  displayName: string;
  avatarId: string;
  status: 'CONNECTED' | 'DISCONNECTED' | 'ELIMINATED';
  totalScore: number;
}

export interface RoomSettings {
  roundDuration: number;
  totalRounds: number;
  categoryPackId: string;
}

export interface RoomState {
  code: string;
  status: 'LOBBY' | 'IN_PROGRESS' | 'ROUND_SCORING' | 'ROUND_SUMMARY' | 'MATCH_SUMMARY' | 'CLOSED';
  hostId: string;
  roundDuration: number;
  totalRounds: number;
  currentRound: number;
  currentLetter: string | null;
}

export interface CurrentRound {
  roundNumber: number;
  letter: string;
  categories: string[];
  endTimestamp: number | null; // absolute UTC ms
  summaryEndTimestamp?: number | null; // absolute UTC ms
  contestSubmissionEndTimestamp?: number | null; // absolute UTC ms
  summaryPhase?: RoundSummaryPhase;
  graceEndTimestamp: number | null;
  isLocked: boolean;
}

// ===== Server Event Payloads =====

export interface StateSnapshot {
  room: RoomState;
  players: PlayerInfo[];
  currentRound: CurrentRound | null;
  myAnswers: Record<string, string>;
  roundResults?: RoundResultsPayload | null;
  answerContests?: AnswerContest[];
  roundResultsFinal?: boolean;
}

export interface RoundStartPayload {
  roundNumber: number;
  letter: string;
  categories: string[];
  endTimestamp: number; // absolute UTC ms
}

export interface GraceStartedPayload {
  triggeredBy: { playerId: string; displayName: string };
  graceEndTimestamp: number;
}

export interface RoundLockedPayload {
  roundNumber: number;
}

export interface RoundValidationStatusPayload {
  status: string;
  attempt: number;
  message: string;
}

export interface AnswerResult {
  category: string;
  rawAnswer: string;
  normalizedForm: string | null;
  isValid: boolean;
  severity: 'exact_match' | 'minor_typo' | 'major_typo' | 'invalid';
  score: number;
  isDuplicate: boolean;
  contestable?: boolean;
  reason?: string;
}

export interface PlayerRoundResult {
  /** Room-scoped player identifier used by existing game events. */
  playerId: string;
  /** Account or guest user identifier used to identify this player across views. */
  userId: string;
  displayName: string;
  avatarId: string;
  roundScore: number;
  totalScore: number;
  answers: AnswerResult[];
}

export interface RoundResultsPayload {
  roundNumber: number;
  letter: string;
  categories: string[];
  players: PlayerRoundResult[];
  summaryEndTimestamp: number;
  contestSubmissionEndTimestamp: number;
  summaryPhase: RoundSummaryPhase;
  contests?: AnswerContest[];
  isFinal: boolean;
}

export type RoundSummaryPhase = 'CONTEST_SUBMISSION' | 'CONTEST_VOTING' | 'FINALIZED';
export type AnswerVerdict = 'exact_match' | 'minor_typo' | 'major_typo';
export type ContestVote = 'agree' | 'disagree';
export type AnswerContestStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED';

export interface AnswerContest {
  id: string;
  playerId: string;
  userId?: string;
  category: string;
  proposedVerdict: AnswerVerdict;
  agreeVotes: number;
  disagreeVotes: number;
  status?: AnswerContestStatus;
  myVote?: ContestVote | null;
  hasVoted?: boolean;
}

export interface PodiumEntry {
  rank: number;
  playerId: string;
  displayName: string;
  avatarId: string;
  totalScore: number;
}

export interface MatchSummaryPayload {
  podium: PodiumEntry[];
  allPlayers: { playerId: string; displayName: string; avatarId: string; totalScore: number }[];
  totalDuration: number; // ms
  shareCardUrl: string;
}

/** Data contract returned by GET /api/rooms/:code/share-card. */
export interface ShareCardData {
  schemaVersion: 2;
  roomCode: string;
  durationMs: number;
  roundsPlayed: number;
  players: {
    rank: number;
    displayName: string;
    avatarId?: string;
    totalScore: number;
  }[];
  highlights: {
    rank: number;
    playerName: string;
    word: string;
    category: string;
    letter: string;
    roundNumber: number;
    score: number;
  }[];
}

export interface PlayerConnectedPayload {
  playerId: string;
  displayName: string;
  avatarId: string;
}

export interface PlayerDisconnectedPayload {
  playerId: string;
  displayName: string;
}

export interface PlayerReconnectedPayload {
  playerId: string;
  displayName: string;
}

export interface PlayerEliminatedPayload {
  playerId: string;
  displayName: string;
}

export interface AnswerAckPayload {
  category: string;
  timestamp: number;
}

export interface StateTransitionPayload {
  from: string;
  to: string;
  metadata?: Record<string, unknown>;
}

export interface SocketErrorPayload {
  code: string;
  message: string;
  event?: string;
  contestId?: string;
}

export interface ValidationErrorPayload {
  event: string;
  errors: unknown[];
}

// ===== Round Phase (client-derived from server state) =====

export type RoundPhase = 'reveal' | 'input' | 'grace' | 'locked' | 'results';

// ===== Session Data (local persistence) =====

export interface SessionData {
  token: string;
  userId: string;
  displayName: string | null;
  username: string | null;
  avatarId: string;
  isAuthenticated: boolean; // true = Google, false = guest
  deviceId: string;
}

// ===== REST API Response Types =====

export interface AuthResponse {
  success: boolean;
  data: {
    token: string;
    guestId?: string;
    user?: {
      id: string;
      email: string;
      displayName: string;
    };
  };
}

export interface UserResponse {
  success: boolean;
  data: {
    user: {
      id: string;
      type: 'GUEST' | 'GOOGLE';
      email: string | null;
      displayName: string | null;
      totalScore: number;
      weeklyScore: number;
      createdAt: string;
    };
  };
}

export interface CategoryPack {
  id: string;
  name: string;
  categories: string[];
}

export interface RoomCreateResponse {
  success: boolean;
  data: {
    roomCode: string;
    [key: string]: unknown;
  };
}

export interface LeaderboardEntry {
  playerId: string;
  displayName: string;
  totalScore: number;
  rank: number;
}

export interface LeaderboardResponse {
  success: boolean;
  data: {
    entries: LeaderboardEntry[];
    page: number;
    limit: number;
    total: number;
  };
}

// ===== Component Prop Interfaces =====

export interface CategoryInputGridProps {
  categories: string[];
  letter: string;
  disabled: boolean;
  answers: Record<string, string>;
  results?: MappedAnswerResult[];
  onAnswerChange: (category: string, value: string) => void;
}

/** Mapped result for UI display (derived from server AnswerResult) */
export interface MappedAnswerResult {
  category: string;
  answer: string;
  points: number;
  maxPoints: number;
  status: 'accepted' | 'partial' | 'rejected';
  aiReason: string;
}

export interface TimerBarProps {
  endsAt: number;
  isGracePeriod: boolean;
  graceDuration?: number;
}

export interface StopButtonProps {
  disabled: boolean;
  onStop: () => void;
}

export interface RoundResultsCardProps {
  results: PlayerRoundResult[];
  currentPlayerId: string;
  roundNumber: number;
  letter: string;
}

export interface PodiumSummaryProps {
  podium: PodiumEntry[];
  currentPlayerId: string;
}

export interface LeaderboardTabsProps {
  activeTab: 'all-time' | 'weekly';
  onTabChange: (tab: 'all-time' | 'weekly') => void;
}

export interface ReconnectBannerProps {
  disconnectedPlayer: { name: string; avatarId: string };
  expiresAt: number;
}

export interface ConnectivityIndicatorProps {
  status: 'connected' | 'degraded' | 'disconnected';
  latencyMs?: number;
}

// ===== Zustand Store Types (for reuse) =====

export interface PlayerPlacement {
  playerId: string;
  displayName: string;
  avatarId: string;
  totalScore: number;
  placement: number;
}

export interface RoundResults {
  results: AnswerResult[];
  totalRoundScore: number;
  cumulativeScore: number;
}

export interface FullStatePayload {
  session: SessionData;
  room: {
    roomCode: string;
    hostId: string;
    players: PlayerInfo[];
    settings: RoomSettings;
    status: 'waiting' | 'in_progress' | 'completed';
  };
  round: {
    roundNumber: number;
    totalRounds: number;
    letter: string;
    categories: string[];
    phase: RoundPhase;
    endsAt: number;
    graceEndsAt?: number;
    graceTriggeredBy?: string;
    results?: RoundResults;
  } | null;
  answers: Record<string, string>;
}
