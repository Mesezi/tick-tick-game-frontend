import { useEffect, useMemo, useCallback, useRef, useState } from 'react';
import { motion, AnimatePresence, MotionConfig } from 'motion/react';
import { Bell, CheckCircle, ClipboardList, Home, Loader2, Minus, Pencil, ThumbsDown, ThumbsUp, Trophy, TrendingDown, TrendingUp, Crown, X, CheckCircle2, Type } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useGameStore } from '../store/gameStore';
import { socketHandler } from '../socket/socketHandler';
import { persistenceLayer } from '../persistence/persistenceLayer';
import { createKeyedDebouncedEmit } from '../utils/debouncedEmit';
import { playSound, playTimerTick } from '../audio/soundManager';
import { AvatarDisplay } from '../components/AvatarDisplay';
import { GameToast } from '../components/GameToast';
import { apiClient } from '../api/client';
import { VoiceChatWidget } from '../components/VoiceChatWidget';
import type { GameToastVariant } from '../components/GameToast';
import type { AnswerContest, AnswerVerdict, ContestVote, RoundResultsPayload } from '../types';

type GameSubPhase = 'input' | 'grace' | 'locked' | 'results' | 'rankings';

/**
 * GameScreen — classroom / exercise-book aesthetic.
 * Chalkboard letter badge, ruled-paper input fields, chalk-style timer.
 */
export function GameScreen() {
  const round = useGameStore((s) => s.round);
  const answers = useGameStore((s) => s.answers);
  const room = useGameStore((s) => s.room);
  const roundResults = useGameStore((s) => s.roundResults);
  const answerContests = useGameStore((s) => s.answerContests);
  const roundResultsFinal = useGameStore((s) => s.roundResultsFinal);
  const contestSubmissionPending = useGameStore((s) => s.contestSubmissionPending);
  const voteSubmissionPending = useGameStore((s) => s.voteSubmissionPending);

  const previousRoundRanks = useGameStore((s) => s.previousRoundRanks);
  const session = useGameStore((s) => s.session);
  const setAnswer = useGameStore((s) => s.setAnswer);

  const [hasStopped, setHasStopped] = useState(false);
  const [timer, setTimer] = useState(60);
  const [graceTimer, setGraceTimer] = useState(15);
  const [subPhase, setSubPhase] = useState<GameSubPhase>('input');
  const [rankingsCountdown, setRankingsCountdown] = useState(0);
  const [showExitConfirm, setShowExitConfirm] = useState(false);

  const [gameToast, setGameToast] = useState<{ message: string; variant: GameToastVariant } | null>(null);
  const showGameToast = useCallback((message: string, variant: GameToastVariant = 'info') => {
    setGameToast({ message, variant });
  }, []);

  const displayResults =
    roundResults?.roundNumber === round?.roundNumber ? roundResults : null;
  const summaryPhase = displayResults?.summaryPhase ?? round?.summaryPhase;
  const isRoundFinal =
    roundResultsFinal ||
    summaryPhase === 'FINALIZED' ||
    displayResults?.isFinal === true;
  const summaryCountdown = isRoundFinal ? 0 : rankingsCountdown;

  const debouncedEmit = useMemo(() => createKeyedDebouncedEmit(socketHandler, 'answer-submit'), []);

  useEffect(() => {
    if (room?.roomCode) {
      const persisted = persistenceLayer.loadAnswers(room.roomCode);
      if (persisted) {
        Object.entries(persisted).forEach(([category, value]) => {
          setAnswer(category, value);
        });
      }
    }
  }, [room?.roomCode, setAnswer]);

  useEffect(() => {
    if (!round) return;
    if (round.phase === 'input') {
      setSubPhase('input');
      setHasStopped(false);
      playSound('roundStart');
    } else if (round.phase === 'grace') {
      setSubPhase('grace');
    } else if (round.phase === 'locked') {
      if (subPhase !== 'results' && subPhase !== 'rankings') setSubPhase('locked');
    } else if (round.phase === 'results') {
      setSubPhase('results');
    }
  }, [round?.phase]);

  useEffect(() => {
    if (roundResults) playSound('resultsReveal');
  }, [roundResults]);

  useEffect(() => {
    if (subPhase === 'results' && displayResults) {
      const t = setTimeout(() => {
        setSubPhase('rankings');
        if (displayResults.players.length > 1 && session?.userId) {
          const sorted = [...displayResults.players].sort((a, b) => b.totalScore - a.totalScore);
          const userIndex = sorted.findIndex((p) => p.userId === session.userId);
          if (
            userIndex === sorted.length - 1 &&
            sorted[userIndex].totalScore < sorted[0].totalScore
          ) {
            playSound('lastPlace');
          }
        }
      }, 7000);
      return () => clearTimeout(t);
    }
  }, [subPhase, displayResults, round?.roundNumber, round?.totalRounds]);

  useEffect(() => {
    const summaryEndTimestamp = round?.summaryEndTimestamp;
    if (
      typeof summaryEndTimestamp !== 'number' ||
      !Number.isFinite(summaryEndTimestamp)
    ) {
      setRankingsCountdown(0);
      return;
    }
    const updateCountdown = () => {
      setRankingsCountdown(
        Math.max(0, Math.ceil((summaryEndTimestamp - Date.now()) / 1000))
      );
    };
    updateCountdown();
    const interval = setInterval(updateCountdown, 250);
    return () => clearInterval(interval);
  }, [round?.summaryEndTimestamp]);

  useEffect(() => {
    if (!round) return;
    if (round.phase === 'input') {
      const endsAt = round.endsAt;
      const calcRemaining = () => Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setTimer(calcRemaining());
      const interval = setInterval(() => setTimer(calcRemaining()), 250);
      return () => clearInterval(interval);
    }
    if (round.phase === 'grace' && round.graceEndsAt) {
      const graceEndsAt = round.graceEndsAt;
      const calcGrace = () => Math.max(0, Math.ceil((graceEndsAt - Date.now()) / 1000));
      setGraceTimer(calcGrace());
      const interval = setInterval(() => setGraceTimer(calcGrace()), 250);
      return () => clearInterval(interval);
    }
  }, [round?.phase, round?.endsAt, round?.graceEndsAt]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const r = useGameStore.getState().round;
      if (!r) return;
      if (r.phase === 'input') setTimer(Math.max(0, Math.ceil((r.endsAt - Date.now()) / 1000)));
      if (r.phase === 'grace' && r.graceEndsAt) setGraceTimer(Math.max(0, Math.ceil((r.graceEndsAt - Date.now()) / 1000)));
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  useEffect(() => {
    if (subPhase !== 'input') return;
    if (timer > 15 || timer <= 0) return;
    playTimerTick(timer);
  }, [timer, subPhase]);

  useEffect(() => {
    if (subPhase !== 'grace') return;
    const tickInterval = setInterval(() => {
      playSound('tick');
      playSound('heartbeat');
    }, 1000);
    return () => clearInterval(tickInterval);
  }, [subPhase]);

  useEffect(() => {
    if (round?.phase === 'grace' && round.graceTriggeredBy) {
      if (!hasStopped) {
        showGameToast(`${round.graceTriggeredBy} said STOP! Hurry up!`, 'stop');
        playSound('stop');
      }
    }
  }, [round?.phase, round?.graceTriggeredBy]);

  const handleAnswerChange = useCallback(
    (category: string, value: string) => {
      setAnswer(category, value);
      const state = useGameStore.getState();
      const roomCode = state.room?.roomCode;
      const phase = state.round?.phase;
      if (roomCode && (phase === 'input' || phase === 'grace')) {
        debouncedEmit(category, { roomCode, category, answer: value });
      }
    },
    [setAnswer, debouncedEmit]
  );

  const handleStop = useCallback(() => {
    const roomCode = room?.roomCode;
    if (roomCode) {
      socketHandler.emit('stop-round', { roomCode });
      setHasStopped(true);
      playSound('stop');
    }
  }, [room?.roomCode]);

  const allAnswersFilled = useMemo(() => {
    if (!round?.categories) return false;
    return round.categories.every((cat) => (answers[cat] ?? '').trim().length > 0);
  }, [round?.categories, answers]);

  const handleGoHome = useCallback(async () => {
    const store = useGameStore.getState();
    const currentRoom = store.room;
    const currentSession = store.session;
    if (currentRoom?.roomCode) {
      try { await apiClient.leaveRoom(currentRoom.roomCode); } catch { /* ignore */ }
    }
    store.reset();
    if (currentSession) store.setSession(currentSession);
    store.setHasPassedLanding(true);
    setShowExitConfirm(false);
  }, []);

  if (!round) {
    return (
      <div className="flex-1 flex items-center justify-center paper-body">
        <p className="text-sm animate-pulse font-hand text-desk">Waiting for round to start...</p>
      </div>
    );
  }

  const totalSeconds = room?.settings.roundDuration ?? 90;
  const timerPct = timer / totalSeconds;
  const timerColor = timer > 30 ? '#6b4423' : timer > 10 ? '#b45309' : '#c0392b';
  const R = 28;
  const C = 2 * Math.PI * R;

  const sortedPlayers = displayResults
    ? [...displayResults.players].sort((a, b) => b.totalScore - a.totalScore)
    : [];

  return (
    <MotionConfig reducedMotion="user">
    <div
      className="min-h-0 flex-1 flex flex-col overflow-hidden relative paper-body"
      data-testid="screen-game"
    >
      {/* In-game toast */}
      <GameToast
        message={gameToast?.message ?? ''}
        variant={gameToast?.variant ?? 'info'}
        visible={!!gameToast}
        onDismiss={() => setGameToast(null)}
      />

      {/* Game header */}
      <div
        className="grid grid-cols-[1fr_1fr_1fr] mb-3 items-center px-5 pb-3 shrink-0"
        style={{
          borderBottom: '1px solid #c8b89a',
          paddingTop: 'max(1.25rem, env(safe-area-inset-top, 1.25rem))',
        }}
      >
        <div>
          <p className="text-[12px] font-bold tracking-widest uppercase font-hand text-chalk-mark">
            Round {round.roundNumber} / {round.totalRounds}
          </p>
          <p className="text-sm font-bold font-hand text-ink-dark">
            {room?.settings?.categoryPackId || 'Classic Nigeria'}
          </p>
          <button
            onClick={() => setShowExitConfirm(true)}
            className="mt-1 flex items-center gap-1 text-[11px] font-bold font-hand text-desk opacity-60 hover:opacity-100 transition-opacity"
            aria-label="Leave match"
          >
            <Home className="w-3 h-3" /> Leave
          </button>
        </div>

            {/* Letter badge */}
      <div className="flex justify-center shrink-0">
        <motion.div
          initial={{ scale: 0.5, rotate: -15, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          transition={{ type: 'spring', bounce: 0, duration: 0.4 }}
          className="w-18 h-1 flex flex-col border-2 border-paper-ruled rounded-xl items-center justify-center"
        >
          <span
            className="font-display text-5xl leading-none text-chalk-board"
          >
            {round.letter.toUpperCase()}
          </span>
        </motion.div>
      </div>

        {/* Hide the round timer once input closes; results have their own deadline. */}
        {round.phase === 'input' ? (
          <div className="flex justify-end">
            <div className="relative h-16 w-16 shrink-0 flex items-center justify-center">
              <svg
                className="absolute inset-0 block h-full w-full"
                viewBox="0 0 64 64"
                aria-hidden="true"
                style={{ transform: 'rotate(-90deg)' }}
              >
                <circle cx="32" cy="32" r={R} fill="none" stroke="rgba(200,184,154,0.3)" strokeWidth="4" />
                <circle
                  cx="32" cy="32" r={R} fill="none"
                  stroke={timerColor} strokeWidth="4"
                  strokeDasharray={C}
                  strokeDashoffset={C * (1 - timerPct)}
                  strokeLinecap="round"
                  style={{ transition: 'stroke-dashoffset 1s linear, stroke 0.3s ease' }}
                />
              </svg>
              <span
                className="z-10 inset-0 flex items-center justify-center font-display text-[20px] leading-none tabular-nums"
                style={{ color: timerColor, transition: 'color 0.3s ease' }}
              >
                {timer}
              </span>
            </div>
          </div>
        ) : <div />}
       
      </div>

     

      {/* Input fields */}
      <div className="flex-1 overflow-y-auto px-4 scrollbar-mobile-hidden">
     
      
        <div className={`space-y-2 ${subPhase === 'grace' ? 'pb-32' : 'pb-3'}`}>
          {round.categories.map((cat, idx) => {
            const filled = !!(answers[cat] ?? '').trim();
            const isReadOnly = hasStopped || (subPhase !== 'input' && subPhase !== 'grace');
            return (
              <motion.div
                key={cat}
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: idx * 0.06, type: 'spring', bounce: 0, duration: 0.3 }}
                className="input-ruled"
                style={{
                  border: `2px solid ${filled ? '#8b5e3c' : '#c8b89a'}`,
                  boxShadow: filled ? '0 0 0 2px rgba(139,94,60,0.12)' : 'none',
                  opacity: isReadOnly ? 0.75 : 1,
                }}
              >
                <div className="px-3.5 pt-2 pb-1.5">
                  <div className="flex items-center justify-between mb-0.5">
                    <span
                      className="text-sm font-bold uppercase tracking-widest font-hand"
                      style={{ color: filled ? '#6b4423' : '#8b5e3c' }}
                    >
                      {idx + 1}. {cat}
                    </span>
                    {filled && !isReadOnly && (
                      <CheckCircle className="w-3.5 h-3.5 shrink-0 text-chalk-mark" />
                    )}
                  </div>
                  <input
                    type="text"
                    value={answers[cat] || ''}
                    onChange={(e) => handleAnswerChange(cat, e.target.value)}
                    readOnly={isReadOnly}
                    placeholder={`${round.letter.toUpperCase()}...`}
                    className="w-full bg-transparent outline-none font-bold font-hand text-ink-dark"
                    style={{ caretColor: '#6b4423' }}
                  />
                </div>
              </motion.div>
            );
          })}
        </div>




        {/* STOP button */}
      {subPhase === 'input' && (
        <div className="px-5 pb-8 pb-safe pt-3 shrink-0">
          <motion.button
            whileTap={{ scale: 0.93 }}
            onClick={handleStop}
            disabled={!allAnswersFilled || hasStopped}
            className="w-full rounded-2xl py-3 disabled:opacity-50 font-display text-2xl text-chalk-white"
            style={{
              background: '#c0392b',
              boxShadow: !allAnswersFilled || hasStopped
                ? 'none'
                : '0 6px 20px rgba(192,57,43,0.4), inset 0 1px 0 rgba(255,255,255,0.1)',
            }}
          >
            STOP!
          </motion.button>
        </div>
      )}
      </div>

      

      {/* Grace period overlay */}
      <AnimatePresence>
        {subPhase === 'grace' && (
          <motion.div
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', bounce: 0, duration: 0.38 }}
            className="absolute inset-x-0 bottom-0 rounded-t-3xl px-6 pt-5 pb-8 flex items-center justify-between"
            style={{
              background: '#d97706',
              backgroundImage: `repeating-linear-gradient(transparent, transparent 27px, rgba(0,0,0,0.08) 27px, rgba(0,0,0,0.08) 28px)`,
              boxShadow: '0 -4px 24px rgba(0,0,0,0.3)',
            }}
          >
            <div>
              <p className="font-display text-[24px] text-ink-dark leading-none flex items-center gap-2">
                <Bell className="w-6 h-6" /> Grace Period!
              </p>
              <p className="text-sm mt-1 font-bold font-hand" style={{ color: 'rgba(26,18,8,0.65)' }}>
                Finish your answers — sharp sharp!
              </p>
            </div>
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center"
              style={{ background: 'rgba(0,0,0,0.15)' }}
            >
              <span className="font-display text-[36px] text-ink-dark leading-none">{graceTimer}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Keep scores hidden until the current round's final results arrive. */}
      {(subPhase === 'locked' || (subPhase === 'results' && !displayResults)) && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="absolute inset-0 flex flex-col items-center justify-center gap-4"
          style={{ background: 'rgba(74,53,32,0.94)', backdropFilter: 'blur(4px)' }}
        >
          <Loader2 className="w-10 h-10 animate-spin text-desk" />
          <p className="font-display text-[26px] text-chalk-white">Marking...</p>
          <p className="text-sm font-hand text-chalk-white">Teacher is checking your answers</p>
        </motion.div>
      )}

      {/* Brief personal results reveal before opening the all-answers contest view. */}
      <AnimatePresence>
        {subPhase === 'results' && displayResults && (
          <ResultsRevealOverlay
            displayResults={displayResults}
            session={session}
            summaryPhase={summaryPhase}
            summaryCountdown={summaryCountdown}
            isRoundFinal={isRoundFinal}
            onDone={() => setSubPhase('rankings')}
          />
        )}
      </AnimatePresence>

      {/* Results + Rankings tabs */}
      <AnimatePresence>
        {subPhase === 'rankings' && displayResults && (
          <motion.div
            key="results-tabs-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 flex min-h-0 flex-col overflow-hidden paper-body"
          >
            <ResultsTabsView
              displayResults={displayResults}
              sortedPlayers={sortedPlayers}
              session={session}
              round={round}
              rankingsCountdown={summaryCountdown}
              summaryPhase={summaryPhase}
              previousRoundRanks={previousRoundRanks}
              answerContests={answerContests}
              roundResultsFinal={isRoundFinal}
              contestSubmissionPending={contestSubmissionPending}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {displayResults &&
        summaryPhase === 'CONTEST_VOTING' &&
      summaryCountdown > 0 &&
      !isRoundFinal && (
        <ContestVotePrompt
          results={displayResults}
          session={session}
          contests={answerContests}
          pendingVoteId={voteSubmissionPending}
          votingEnabled={summaryCountdown > 0 && !isRoundFinal}
        />
      )}

      {room && session && displayResults && round.phase === 'results' &&
        (subPhase === 'results' || subPhase === 'rankings') && (
          <VoiceChatWidget
            key={`${room.roomCode}-${round.roundNumber}`}
            roomCode={room.roomCode}
            roundNumber={round.roundNumber}
            players={room.players}
            currentUserId={session.userId}
            currentDisplayName={session.displayName}
            currentAvatarId={session.avatarId}
          />
        )}

      {/* Exit confirmation overlay */}
      <AnimatePresence>
        {showExitConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-50 flex items-end"
            style={{ background: 'rgba(26,18,8,0.65)', backdropFilter: 'blur(4px)' }}
          >
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', bounce: 0, duration: 0.32 }}
              className="w-full rounded-t-3xl px-6 pt-5 pb-10 paper-body"
              style={{ borderTop: '2px solid #c8b89a', boxShadow: '0 -8px 32px rgba(0,0,0,0.25)' }}
            >
              {/* Handle */}
              <div className="flex justify-center mb-4">
                <div className="w-10 h-1 rounded-full bg-paper-ruled" />
              </div>

              <div className="flex items-center gap-3 mb-2">
                <Home className="w-5 h-5 text-school-red shrink-0" />
                <h3 className="font-display text-[20px] text-ink-dark leading-tight">Leave the match?</h3>
              </div>
              <p className="text-sm font-hand text-chalk-board mb-6 leading-relaxed">
                You'll be removed from the room and your answers for this round will be lost. This can't be undone.
              </p>

              <div className="flex gap-3">
                <button
                  onClick={() => setShowExitConfirm(false)}
                  className="flex-1 py-3.5 rounded-xl font-bold text-sm btn-ghost font-hand"
                >
                  Stay in game
                </button>
                <button
                  onClick={() => void handleGoHome()}
                  className="flex-1 py-3.5 rounded-xl font-bold text-sm font-hand text-paper"
                  style={{ background: '#c0392b', boxShadow: '0 4px 12px rgba(192,57,43,0.3)' }}
                >
                  Leave
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    </MotionConfig>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// My Answers Reveal
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Results Reveal Overlay — staggered card-by-card reveal with animated score
// ─────────────────────────────────────────────────────────────────────────────

function ResultsRevealOverlay({
  displayResults,
  session,
  summaryPhase,
  summaryCountdown,
  isRoundFinal,
  onDone,
}: {
  displayResults: RoundResultsPayload;
  session: { userId: string } | null;
  summaryPhase: string | undefined;
  summaryCountdown: number;
  isRoundFinal: boolean;
  onDone: () => void;
}) {
  const myResult = displayResults.players.find((p) => p.userId === session?.userId);
  const n = displayResults.categories.length;
  const staggerMs = getRevealStaggerMs(n);
  const lastCardLandsMs = staggerMs * (n - 1) + 700;
  const scoreAppearsMs = lastCardLandsMs + 600;
  const buttonAppearsMs = scoreAppearsMs + 700;

  const [showScore, setShowScore] = useState(false);
  const [showButton, setShowButton] = useState(false);
  const [displayedScore, setDisplayedScore] = useState(0);
  const targetScore = myResult?.roundScore ?? 0;

  useEffect(() => {
    const t1 = window.setTimeout(() => setShowScore(true), scoreAppearsMs);
    const t2 = window.setTimeout(() => setShowButton(true), buttonAppearsMs);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [scoreAppearsMs, buttonAppearsMs]);

  // Count-up animation once score appears
  useEffect(() => {
    if (!showScore || targetScore === 0) {
      setDisplayedScore(targetScore);
      return;
    }
    setDisplayedScore(0);
    const duration = 600;
    const steps = 20;
    const stepMs = duration / steps;
    let step = 0;
    const id = window.setInterval(() => {
      step++;
      setDisplayedScore(Math.round((targetScore * step) / steps));
      if (step >= steps) window.clearInterval(id);
    }, stepMs);
    return () => window.clearInterval(id);
  }, [showScore, targetScore]);

  return (
    <motion.div
      key="my-answers-reveal"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="absolute inset-0 flex min-h-0 flex-col overflow-hidden paper-body"
    >
      {/* Header */}
      <div
        className="px-5 pb-4 shrink-0 text-center"
        style={{
          borderBottom: '1px solid #c8b89a',
          paddingTop: 'max(1rem, env(safe-area-inset-top, 1rem))',
        }}
      >
        <p className="text-sm mb-2 font-bold font-hand text-chalk-board">
          Round {displayResults.roundNumber} · Your Answers
        </p>
        <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl mb-1 border-2 border-paper-ruled">
          <span className="font-display text-4xl text-chalk-board">
            {displayResults.letter.toUpperCase()}
          </span>
        </div>
      </div>

      {/* Staggered cards */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 pb-4 pt-3 scrollbar-mobile-hidden">
        <MyAnswersReveal
          results={displayResults}
          currentUserId={session?.userId ?? ''}
          staggerMs={staggerMs}
        />
      </div>

      {/* Animated total + button */}
      <div className="px-5 pb-6 pt-2 shrink-0 text-center">
        <AnimatePresence>
          {showScore && myResult && (
            <motion.div
              initial={{ scale: 0.7, opacity: 0, y: 12 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 20 }}
              className="mb-1"
            >
              <p className="text-sm font-bold font-hand text-chalk-board">Round Score</p>
              <p className="font-display text-[48px] leading-none text-amber-800">
                +{displayedScore}
              </p>
            </motion.div>
          )}
        </AnimatePresence>

        <p className="mt-1 text-xs font-hand text-chalk-mark">
          {summaryPhase === 'CONTEST_SUBMISSION' && !isRoundFinal
            ? `Contest window opens soon`
            : summaryPhase === 'CONTEST_VOTING'
            ? `Voting closes in ${summaryCountdown}s`
            : 'Provisional results'}
        </p>

        <AnimatePresence>
          {showButton && (
            <motion.button
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', bounce: 0, duration: 0.3 }}
              type="button"
              onClick={onDone}
              className="mt-3 min-h-11 rounded-xl px-5 py-2.5 text-sm font-bold font-hand transition-transform duration-100 active:scale-[0.97]"
              style={{ background: '#6b4423', color: '#f5f0e8' }}
            >
              See everyone's answers →
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// My Answers Reveal — staggered card list
// ─────────────────────────────────────────────────────────────────────────────

function MyAnswersReveal({
  results,
  currentUserId,
  staggerMs,
  onAllRevealed,
}: {
  results: RoundResultsPayload;
  currentUserId: string;
  staggerMs: number;
  onAllRevealed?: () => void;
}) {
  const myResult = results.players.find((p) => p.userId === currentUserId);
  const categories = results.categories;
  const lastCardMs = staggerMs * (categories.length - 1) + 700;
  // Score appears 600ms after last card
  const scoreDelayMs = lastCardMs + 600;

  // Notify parent when all cards + score are visible
  useEffect(() => {
    if (!onAllRevealed) return;
    const t = window.setTimeout(onAllRevealed, scoreDelayMs + 400);
    return () => window.clearTimeout(t);
  }, [onAllRevealed, scoreDelayMs]);

  if (!myResult) return null;

  return (
    <div className="space-y-3">
      {categories.map((cat, i) => {
        const ans = myResult.answers.find((a) => a.category === cat);
        const status = ans
          ? ans.isDuplicate
            ? 'duplicate'
            : ans.severity === 'minor_typo' || ans.severity === 'major_typo'
            ? 'typo'
            : ans.isValid
            ? 'valid'
            : 'invalid'
          : 'invalid';

        const statusConfig = {
          valid:     { bg: '#f5f0e8', border: 'rgba(107,68,35,0.28)',  color: '#6b4423', label: '✓', sound: 'correct' },
          typo:      { bg: '#fffbf0', border: 'rgba(217,119,6,0.3)',   color: '#d97706', label: '~', sound: 'typo'    },
          duplicate: { bg: '#fffbf0', border: 'rgba(139,94,60,0.3)',   color: '#92400e', label: 'D', sound: 'dup'     },
          invalid:   { bg: '#fdf0ef', border: 'rgba(192,57,43,0.3)',   color: '#c0392b', label: '✗', sound: 'invalid' },
        }[status];

        const cardDelay = (i * staggerMs) / 1000;    // seconds
        const badgeDelay = cardDelay + 0.28;         // badge flips in just after card lands

        return (
          <motion.div
            key={cat}
            initial={{ opacity: 0, x: 48, scale: 0.95 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            transition={{
              delay: cardDelay,
              type: 'spring',
              stiffness: 280,
              damping: 24,
            }}
            className="rounded-xl overflow-hidden"
            style={{
              background: statusConfig.bg,
              border: `2px solid ${statusConfig.border}`,
            }}
          >
            <div className="px-4 pt-3 pb-2.5 flex items-center gap-3">
              {/* Teacher's mark — flips in with a bounce */}
              <motion.span
                initial={{ opacity: 0, scale: 0, rotate: -45 }}
                animate={{ opacity: 1, scale: 1, rotate: 0 }}
                transition={{
                  delay: badgeDelay,
                  type: 'spring',
                  stiffness: 500,
                  damping: 18,
                }}
                className="font-script leading-none text-center shrink-0"
                style={{ fontSize: '28px', color: statusConfig.color, width: '32px' }}
              >
                {statusConfig.label}
              </motion.span>

              <div className="flex-1 min-w-0">
                <p className="label-section text-chalk-mark">{cat}</p>
                <p className="font-bold truncate font-hand text-[17px] text-ink-dark">
                  {ans?.rawAnswer || <span className="italic opacity-40">—</span>}
                </p>
              </div>

              {/* Score badge — appears with the mark */}
              <motion.div
                initial={{ opacity: 0, scale: 0.5 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{
                  delay: badgeDelay + 0.06,
                  type: 'spring',
                  stiffness: 400,
                  damping: 20,
                }}
                className="px-3 py-1 rounded-lg font-script text-[15px] font-bold shrink-0"
                style={{
                  background: statusConfig.border,
                  color: statusConfig.color,
                }}
              >
                +{ans?.score ?? 0}
              </motion.div>
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}

function getRevealStaggerMs(categoryCount: number): number {
  return categoryCount > 1
    ? Math.min(600, 3000 / (categoryCount - 1))
    : 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Results Tabs View
// ─────────────────────────────────────────────────────────────────────────────

function ResultsTabsView({
  displayResults,
  sortedPlayers,
  session,
  round,
  rankingsCountdown,
  summaryPhase,
  previousRoundRanks,
  answerContests,
  roundResultsFinal,
  contestSubmissionPending,
}: {
  displayResults: RoundResultsPayload;
  sortedPlayers: RoundResultsPayload['players'];
  session: { userId: string; avatarId: string } | null;
  round: { roundNumber: number; totalRounds: number; summaryEndTimestamp?: number };
  rankingsCountdown: number;
  summaryPhase: RoundResultsPayload['summaryPhase'] | undefined;
  previousRoundRanks: Record<string, number> | null;
  answerContests: AnswerContest[];
  roundResultsFinal: boolean;
  contestSubmissionPending: string | null;
}) {
  const [activeTab, setActiveTab] = useState<'answers' | 'leaderboard'>('answers');
  const [selectingContestKey, setSelectingContestKey] = useState<string | null>(null);
  const currentUserId = session?.userId;
  const myResult = displayResults.players.find((player) => player.userId === currentUserId);
  const hasContestedThisRound = answerContests.some(
    (contest) =>
      contest.playerId === myResult?.playerId ||
      Boolean(currentUserId && contest.userId === currentUserId),
  );
  const canSubmitContest =
    summaryPhase === 'CONTEST_SUBMISSION' &&
    rankingsCountdown > 0 &&
    !roundResultsFinal;

  const submitContest = (playerId: string, category: string, proposedVerdict: AnswerVerdict) => {
    const state = useGameStore.getState();
    const roomCode = state.room?.roomCode;
    const contestKey = `${playerId}:${category}`;
    if (
      !roomCode ||
      !canSubmitContest ||
      state.round?.summaryPhase !== 'CONTEST_SUBMISSION' ||
      typeof state.round.contestSubmissionEndTimestamp !== 'number' ||
      hasContestedThisRound ||
      state.contestSubmissionPending
    ) return;
    useGameStore.setState({ contestSubmissionPending: contestKey });
    setSelectingContestKey(null);
    socketHandler.emit('contest-answer', {
      roomCode,
      roundNumber: displayResults.roundNumber,
      category,
      proposedSeverity: proposedVerdict,
    });
  };

  return (
    <>
      {/* Header */}
      <div
        className="px-5 pb-3 shrink-0"
        style={{
          borderBottom: '1px solid #c8b89a',
          paddingTop: 'max(1rem, env(safe-area-inset-top, 1rem))',
        }}
      >
        <p className="label-section mb-1 text-chalk-mark">
          Round {displayResults.roundNumber} · Review
        </p>
        <h3 className="font-display text-[24px] text-chalk-board leading-none">
          Letter: {displayResults.letter.toUpperCase()}
        </h3>
        {!roundResultsFinal && (
          <p className="mt-1 text-xs font-bold font-hand text-school-amber">Provisional results</p>
        )}
        {!roundResultsFinal && summaryPhase === 'CONTEST_SUBMISSION' && (
          <p className="mt-1 text-sm font-hand text-chalk-mark">
            Contest one of your answers before submissions close.
          </p>
        )}
        {!roundResultsFinal && summaryPhase === 'CONTEST_VOTING' && (
          <p className="mt-1 text-sm font-hand text-chalk-mark">
            Vote once on pending contests. You can’t vote on your own.
          </p>
        )}
      </div>

      <AnimatePresence initial={false}>
        {roundResultsFinal && (
          <motion.div
            key={`round-settled-${displayResults.roundNumber}`}
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.24 }}
            className="mx-5 mt-3 flex shrink-0 items-center gap-3 rounded-xl border px-3 py-2.5"
            style={{ background: 'rgba(107,68,35,0.08)', borderColor: '#c8b89a' }}
            role="status"
            aria-live="polite"
          >
            <CheckCircle2 className="h-6 w-6 shrink-0 text-chalk-mark" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-bold font-hand text-chalk-board">Round locked in!</p>
              <p className="text-xs font-hand text-chalk-mark">
                {round.roundNumber === round.totalRounds
                  ? 'Final scores are set. The match podium is next.'
                  : 'Final scores are set. The next round starts automatically.'}
              </p>
            </div>
            {myResult && (
              <div className="shrink-0 text-right">
                <p className="font-display text-lg leading-none text-chalk-board">
                  +{myResult.roundScore}
                </p>
                <p className="mt-1 text-[10px] font-bold font-hand uppercase tracking-wide text-chalk-mark">
                  This round
                </p>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Tab switcher */}
      <div className="px-5 py-3 shrink-0">
        <div className="flex rounded-xl p-1 gap-1" style={{ background: 'rgba(139,94,60,0.12)', border: '1px solid #c8b89a' }}>
          {(['answers', 'leaderboard'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setActiveTab(t)}
              aria-pressed={activeTab === t}
              className="min-h-11 flex-1 rounded-lg py-2 text-sm font-bold capitalize transition-colors font-hand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-school-amber"
              style={{
                background: activeTab === t ? '#6b4423' : 'transparent',
                color: activeTab === t ? '#f5f0e8' : '#6b4423',
              }}
            >
              {t === 'answers' ? (
                <span className="flex items-center justify-center gap-1.5"><ClipboardList className="w-3.5 h-3.5" /> All Answers</span>
              ) : (
                <span className="flex items-center justify-center gap-1.5"><Trophy className="w-3.5 h-3.5" /> Leaderboard</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 pb-2 scrollbar-mobile-hidden"
        style={{ WebkitOverflowScrolling: 'touch' }}
        aria-label={activeTab === 'answers' ? 'Provisional round answers' : 'Round leaderboard'}
      >
        {activeTab === 'answers' ? (
          <div>
            <div className="space-y-3">
              {displayResults.categories.map((cat) => (
                <div
                  key={cat}
                  className="rounded-xl overflow-hidden"
                  style={{
                    background: '#f5f0e8',
                    // backgroundImage: `repeating-linear-gradient(transparent, transparent 31px, #d4c9b0 31px, #d4c9b0 32px)`,
                    border: '2px solid #c8b89a',
                  }}
                >
                  {/* Category header */}
                  <div className="px-3.5 py-2" style={{ borderBottom: '1px solid #c8b89a' }}>
                    <p className="label-section text-chalk-mark flex items-center gap-1.5">
                      <Pencil className="w-3 h-3" /> {cat}
                    </p>
                  </div>
                  <div className="divide-y divide-paper-line">
                    {displayResults.players.map((p) => {
                      const ans = p.answers.find((a) => a.category === cat);
                      const contest = answerContests.find(
                        (item) => item.playerId === p.playerId && item.category === cat,
                      );
                      const contestKey = `${p.playerId}:${cat}`;
                      const isContestOwner = p.userId === currentUserId;
                      const status = ans
                        ? ans.isDuplicate ? 'duplicate' : ans.severity === 'minor_typo' || ans.severity === 'major_typo' ? 'typo' : ans.isValid ? 'valid' : 'invalid'
                        : 'invalid';
                      const mark =
                        status === 'valid'     ? { color: '#6b4423', label: '✓' }
                        : status === 'typo'    ? { color: '#d97706', label: '~' }
                        : status === 'duplicate' ? { color: '#92400e', label: 'D' }
                        : { color: '#c0392b', label: '✗' };
                      const isYou = p.userId === currentUserId;
                      const contestResolved = Boolean(
                        contest && (
                          roundResultsFinal ||
                          contest.status === 'ACCEPTED' ||
                          contest.status === 'REJECTED'
                        ),
                      );
                      const contestAccepted =
                        contest?.status === 'ACCEPTED' ||
                        Boolean(
                          contest &&
                          roundResultsFinal &&
                          contest.status !== 'REJECTED' &&
                          contest.agreeVotes > contest.disagreeVotes,
                        );
                      const contestStateLabel = contestAccepted
                        ? 'Vote passed'
                        : contestResolved
                        ? 'Vote did not pass'
                        : summaryPhase === 'CONTEST_VOTING'
                        ? rankingsCountdown > 0
                          ? 'Voting open'
                          : 'Final tally pending'
                        : 'Voting soon';
                      const contestStateColor = contestResolved
                        ? contestAccepted ? '#6b4423' : '#c0392b'
                        : '#a16207';
                      const contestStateBackground = contestResolved
                        ? contestAccepted ? 'rgba(107,68,35,0.15)' : 'rgba(192,57,43,0.1)'
                        : 'rgba(217,119,6,0.12)';


                      return (
                        <div
                          key={p.playerId}
                          className="flex flex-wrap items-center gap-2.5 px-3.5 py-2"
                        >
                          <span
                            className="font-script text-[18px] shrink-0"
                            style={{ color: mark.color, width: '16px' }}
                          >
                            {mark.label}
                          </span>
                          <AvatarDisplay avatarId={p.avatarId} fallbackId={p.playerId} className="h-5 w-5 shrink-0 object-contain text-sm" />
                          <span className="font-bold shrink-0 w-20 truncate font-hand text-chalk-mark">
                            {isYou ? 'You' : p.displayName.split('_')[0].slice(0, 8)}
                          </span>
                          <p className="flex-1 text-sm truncate min-w-0 font-hand text-ink-dark">
                            {ans?.rawAnswer || '—'}
                          </p>
                          {isContestOwner && ans?.rawAnswer && ans?.contestable && !contest && !hasContestedThisRound &&
                            canSubmitContest && (
                              <button
                                type="button"
                                disabled={contestSubmissionPending !== null || !canSubmitContest}
                                onClick={() => setSelectingContestKey(
                                  selectingContestKey === contestKey ? null : contestKey,
                                )}
                                className="min-h-11 shrink-0 rounded-lg px-3 py-2 text-xs font-bold font-hand transition-transform duration-100 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-school-amber disabled:opacity-60"
                                style={{
                                  background: '#6b4423',
                                  color: '#f5f0e8',
                                }}
                              >
                                {contestSubmissionPending === contestKey ? 'Submitting…' : 'Contest'}
                              </button>
                            )}
                          <span
                            className="font-bold shrink-0 font-script text-[14px]"
                            style={{ color: mark.color }}
                          >
                            +{ans?.score ?? 0}
                          </span>
                          {contest && (
                            <div className="basis-full mt-2 rounded-xl px-3 py-2.5" style={{ background: 'rgba(139,94,60,0.07)', border: '1.5px solid #c8b89a' }}>
                              <div className="flex items-center justify-between mb-1.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[11px] font-hand text-chalk-mark">Proposed:</span>
                                  <span className="text-[11px] font-bold font-hand px-2 py-0.5 rounded-full" style={{ background: 'rgba(107,68,35,0.12)', color: '#6b4423' }}>
                                    {verdictLabel(contest.proposedVerdict)}
                                  </span>
                                </div>
                                <span
                                  className="text-[10px] font-bold font-hand uppercase tracking-wide px-2.5 py-1 rounded-full"
                                  style={{ background: contestStateBackground, color: contestStateColor }}
                                >
                                  {contestStateLabel}
                                </span>
                              </div>
                              <div className="flex items-center gap-4 text-xs font-hand text-chalk-mark flex-wrap">
                                <span className="flex items-center gap-1.5">
                                  <ThumbsUp className="w-3.5 h-3.5 text-chalk-mark" aria-hidden="true" />
                                  {contest.agreeVotes} agreed
                                </span>
                                <span className="flex items-center gap-1.5">
                                  <ThumbsDown className="w-3.5 h-3.5 text-red-700" aria-hidden="true" />
                                  {contest.disagreeVotes} disagreed
                                </span>
                                {contest.myVote
                                  ? <span className="font-bold" style={{ color: contest.myVote === 'agree' ? '#6b4423' : '#c0392b' }}>
                                      You voted {contest.myVote}
                                    </span>
                                  : null}
                              </div>
                              <p className="mt-2 text-xs font-bold font-hand" style={{ color: contestStateColor }}>
                                {contestResolved
                                  ? contestAccepted
                                    ? `Voting complete: ${contest.agreeVotes} agreed, ${contest.disagreeVotes} disagreed. The proposed verdict was accepted.`
                                    : `Voting complete: ${contest.agreeVotes} agreed, ${contest.disagreeVotes} disagreed. The original AI verdict stands.`
                                  : summaryPhase === 'CONTEST_VOTING' && rankingsCountdown > 0
                                  ? `Voting is in progress. ${rankingsCountdown}s remaining.`
                                  : summaryPhase === 'CONTEST_VOTING'
                                  ? 'Voting has ended. Waiting for the final tally.'
                                  : 'Voting starts after contest submissions close.'}
                              </p>
                            </div>
                          )}
                          {selectingContestKey === contestKey && isContestOwner &&
                            canSubmitContest && !hasContestedThisRound && null /* handled by modal */}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* Round score summary */}
            <div
              className="flex items-center justify-between mt-3 px-3 py-3 rounded-xl"
              style={{ background: 'rgba(139,94,60,0.08)', border: '1px solid #c8b89a' }}
            >
              {displayResults.players.map((p) => {
                const isYou = p.userId === currentUserId;
                return (
                  <div key={p.playerId} className="flex flex-col items-center gap-0.5">
                    <AvatarDisplay avatarId={p.avatarId} fallbackId={p.playerId} className="h-5 w-5 object-contain text-sm" />
                    <span
                      className="font-display text-[15px]"
                      style={{ color: isYou ? '#6b4423' : '#d97706' }}
                    >
                      +{p.roundScore}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Legend */}
            <div className="flex flex-wrap gap-2 mt-3 justify-center">
              {[
                { label: 'Correct', color: '#6b4423' },
                { label: 'Typo',    color: '#d97706' },
                { label: 'Duplic.', color: '#92400e' },
                { label: 'Invalid', color: '#c0392b' },
              ].map((s) => (
                <span
                  key={s.label}
                  className="text-[12px] font-bold px-2 py-0.5 rounded-md font-hand"
                  style={{ color: s.color, background: `${s.color}18` }}
                >
                  {s.label}
                </span>
              ))}
            </div>
          </div>
        ) : (
          /* Leaderboard */
          <div className="space-y-2">
            {sortedPlayers.map((p, i) => {
              const isYou = p.userId === currentUserId;
              const rank = i === 0 ? 1
                : sortedPlayers[i - 1].totalScore === p.totalScore
                ? (sortedPlayers.findIndex(x => x.totalScore === p.totalScore) + 1)
                : i + 1;
              const isTied =
                (i > 0 && sortedPlayers[i - 1].totalScore === p.totalScore) ||
                (i < sortedPlayers.length - 1 && sortedPlayers[i + 1]?.totalScore === p.totalScore);

              const prevRank = previousRoundRanks?.[p.playerId] ?? null;
              const delta = prevRank !== null ? prevRank - rank : null;

              const deltaColor = delta === null || delta === 0 ? '#8b5e3c' : delta > 0 ? '#6b4423' : '#c0392b';
              const DeltaIcon = delta === null || delta === 0 ? Minus : delta > 0 ? TrendingUp : TrendingDown;

              return (
                <motion.div
                  key={p.playerId}
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: i * 0.08, type: 'spring', bounce: 0, duration: 0.3 }}
                  className="flex items-center gap-3 p-3.5 rounded-xl border"
                  style={{
                    background: isYou ? 'rgba(139,94,60,0.1)' : 'rgba(139,94,60,0.06)',
                    borderColor: isYou ? '#8b5e3c' : '#c8b89a',
                    boxShadow: isYou ? '0 0 0 1px rgba(139,94,60,0.2)' : 'none',
                  }}
                >
                  <span
                    className="w-7 text-center shrink-0 font-display text-[20px]"
                    style={{ color: rank === 1 ? '#d97706' : isYou ? '#6b4423' : '#8b5e3c' }}
                  >
                    {rank === 1 ? <Crown className="w-5 h-5 inline" /> : rank}
                  </span>
                  <AvatarDisplay avatarId={p.avatarId} fallbackId={p.playerId} className="h-7 w-7 shrink-0 object-contain text-xl" />
                  <div className="flex-1 min-w-0">
                    <p className={`font-bold truncate font-hand ${isYou ? 'text-chalk-mark' : 'text-ink-dark'}`}>
                      {p.displayName}
                      {isYou && (
                        <span
                          className="ml-1.5 text-[12px] font-bold px-1.5 py-0.5 rounded-full text-chalk-mark"
                          style={{ background: 'rgba(139,94,60,0.14)' }}
                        >
                          you
                        </span>
                      )}
                    </p>
                    {isTied && (
                      <span
                        className=" font-bold px-1.5 py-0.5 rounded font-hand text-school-amber"
                        style={{ background: 'rgba(217,119,6,0.15)' }}
                      >
                        TIE
                      </span>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={`font-display text-[18px] ${isYou ? 'text-chalk-mark' : 'text-ink-dark'}`}
                    >
                      {p.totalScore}
                    </p>
                    <div
                      className="flex items-center justify-end gap-0.5 text-[12px] font-hand"
                      style={{ color: deltaColor }}
                    >
                      <DeltaIcon className="w-2.5 h-2.5" />
                      <span>
                        {delta === null || delta === 0
                          ? `+${p.roundScore}`
                          : delta > 0
                          ? `↑${delta} · +${p.roundScore}`
                          : `↓${Math.abs(delta)} · +${p.roundScore}`}
                      </span>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>

      {/* Next round countdown */}
      <div className="px-5 pb-6 pt-3 shrink-0">
        <div
          className="rounded-2xl py-3.5 text-center border"
          style={{ background: 'rgba(139,94,60,0.08)', borderColor: '#c8b89a' }}
        >
          <p className="text-sm font-hand text-chalk-board" aria-live="off">
            {roundResultsFinal ? (
              round.roundNumber === round.totalRounds
                ? 'Final scores · match summary loading'
                : 'Final scores · next round starting'
            ) : summaryPhase === 'CONTEST_SUBMISSION' ? (
              <>Contest submissions close in <span className="font-display text-[20px] text-school-amber">{rankingsCountdown}</span></>
            ) : summaryPhase === 'CONTEST_VOTING' ? (
              <>Voting closes in <span className="font-display text-[20px] text-school-amber">{rankingsCountdown}</span></>
            ) : round.roundNumber === round.totalRounds ? (
              rankingsCountdown > 0 ? (
                <>Match summary in <span className="font-display text-[20px] text-school-amber">{rankingsCountdown}</span></>
              ) : 'Loading final results...'
            ) : rankingsCountdown > 0 ? (
              <>Next round in <span className="font-display text-[20px] text-school-amber">{rankingsCountdown}</span></>
            ) : 'Waiting for server...'}
          </p>
        </div>
      </div>

      {/* Contest modal */}
      <AnimatePresence>
        {selectingContestKey && (() => {
          const [contestPlayerId, contestCat] = selectingContestKey.split(':');
          const player = displayResults.players.find((p) => p.playerId === contestPlayerId);
          const ans = player?.answers.find((a) => a.category === contestCat);
          if (!player || !ans) return null;
          return (
            <ContestModal
              key={selectingContestKey}
              category={contestCat}
              rawAnswer={ans.rawAnswer}
              currentSeverity={ans.severity}
              isPending={contestSubmissionPending === selectingContestKey}
              onSelect={(verdict) => submitContest(contestPlayerId, contestCat, verdict)}
              onClose={() => setSelectingContestKey(null)}
            />
          );
        })()}
      </AnimatePresence>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Contest Modal — friendly verdict picker for younger players
// ─────────────────────────────────────────────────────────────────────────────

const VERDICT_OPTIONS: {
  value: AnswerVerdict;
  Icon: LucideIcon;
  iconColor: string;
  iconBg: string;
  title: string;
  desc: string;
  color: string;
  bg: string;
  border: string;
}[] = [
  {
    value: 'exact_match',
    Icon: CheckCircle2,
    iconColor: '#6b4423',
    iconBg: 'rgba(107,68,35,0.12)',
    title: 'Correct',
    desc: 'No spelling errors.',
    color: '#6b4423',
    bg: 'rgba(107,68,35,0.08)',
    border: 'rgba(107,68,35,0.3)',
  },
  {
    value: 'minor_typo',
    Icon: Pencil,
    iconColor: '#d97706',
    iconBg: 'rgba(217,119,6,0.12)',
    title: 'Minor typo',
    desc: 'Small error; the word is clear.',
    color: '#d97706',
    bg: 'rgba(217,119,6,0.08)',
    border: 'rgba(217,119,6,0.35)',
  },
  {
    value: 'major_typo',
    Icon: Type,
    iconColor: '#92400e',
    iconBg: 'rgba(146,64,14,0.12)',
    title: 'Major typo',
    desc: 'Big error; the word is recognizable.',
    color: '#92400e',
    bg: 'rgba(146,64,14,0.08)',
    border: 'rgba(146,64,14,0.3)',
  },
];

function ContestModal({
  category,
  rawAnswer,
  currentSeverity,
  isPending,
  onSelect,
  onClose,
}: {
  category: string;
  rawAnswer: string;
  currentSeverity: string;
  isPending: boolean;
  onSelect: (verdict: AnswerVerdict) => void;
  onClose: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      className="absolute inset-0 z-50 flex items-end"
      style={{ background: 'rgba(26,18,8,0.7)', backdropFilter: 'blur(3px)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
        className="w-full rounded-t-3xl px-5 pt-4 pb-10 paper-body"
        style={{ borderTop: '3px solid #c8b89a', boxShadow: '0 -8px 32px rgba(0,0,0,0.3)' }}
      >
        {/* Handle */}
        <div className="flex justify-center mb-4">
          <div className="w-10 h-1 rounded-full bg-paper-ruled" />
        </div>

        {/* Title */}
        <div className="text-center mb-5">
          <p className="text-[11px] font-bold uppercase tracking-widest font-hand text-chalk-mark mb-1">
            {category}
          </p>
          <p className="font-display text-[22px] text-ink-dark leading-tight">
            Challenge this mark?
          </p>
          {/* Answer + current AI verdict chip */}
          <div
            className="mt-3 mx-auto inline-flex items-center gap-2 px-4 py-2 rounded-xl"
            style={{ background: 'rgba(139,94,60,0.1)', border: '1.5px solid #c8b89a' }}
          >
            <span className="font-bold font-hand text-[18px] text-ink-dark">{rawAnswer}</span>
            <span className="text-xs font-hand text-chalk-mark">·</span>
            <span className="text-xs font-hand text-chalk-mark">
              {currentSeverity === 'exact_match' ? 'Marked correct'
                : currentSeverity === 'minor_typo' ? 'Minor typo'
                : currentSeverity === 'major_typo' ? 'Major typo'
                : 'Marked wrong'}
            </span>
          </div>
          <p className="mt-2 text-xs font-hand text-chalk-mark px-4 leading-relaxed">
            Pick what you think the right mark is — your classmates will vote!
          </p>
        </div>

        {/* Verdict options */}
        <div className="space-y-2.5 mb-4">
          {VERDICT_OPTIONS.map((opt) => (
            <motion.button
              key={opt.value}
              type="button"
              whileTap={{ scale: 0.97 }}
              disabled={isPending}
              onClick={() => onSelect(opt.value)}
              className="w-full flex items-center gap-4 px-4 py-3.5 rounded-2xl border-2 text-left transition-all disabled:opacity-50"
              style={{ background: opt.bg, borderColor: opt.border }}
            >
              {/* Icon chip */}
              <div
                className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0"
                style={{ background: opt.iconBg }}
              >
                <opt.Icon className="w-6 h-6" style={{ color: opt.iconColor }} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold font-hand text-[16px] leading-tight" style={{ color: opt.color }}>
                  {opt.title}
                </p>
                <p className="text-sm font-hand text-chalk-board mt-0.5 leading-snug">
                  {opt.desc}
                </p>
              </div>
              {isPending && (
                <Loader2 className="w-5 h-5 animate-spin shrink-0 text-chalk-mark" />
              )}
            </motion.button>
          ))}
        </div>

        {/* Cancel */}
        <button
          type="button"
          onClick={onClose}
          disabled={isPending}
          className="w-full py-3 rounded-xl text-sm font-bold font-hand text-chalk-mark disabled:opacity-50"
          style={{ background: 'rgba(139,94,60,0.08)', border: '1px solid #c8b89a' }}
        >
          Never mind
        </button>
      </motion.div>
    </motion.div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Contest Vote Prompt
// ─────────────────────────────────────────────────────────────────────────────

function ContestVotePrompt({
  results,
  session,
  contests,
  pendingVoteId,
  votingEnabled,
}: {
  results: RoundResultsPayload;
  session: { userId: string; avatarId: string } | null;
  contests: AnswerContest[];
  pendingVoteId: string | null;
  votingEnabled: boolean;
}) {
  const [isDismissed, setIsDismissed] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const reopenButtonRef = useRef<HTMLButtonElement>(null);
  const currentUserId = session?.userId;
  const myResult = results.players.find((player) => player.userId === currentUserId);
  const isOwnContest = (contest: AnswerContest) => {
    const owner = results.players.find(
      (player) =>
        player.playerId === contest.playerId ||
        player.userId === contest.playerId ||
        player.userId === contest.userId,
    );
    return (
      contest.userId === currentUserId ||
      owner?.userId === currentUserId ||
      Boolean(myResult && owner?.playerId === myResult.playerId)
    );
  };
  const pendingContests = contests.filter(
    (contest) =>
      !isOwnContest(contest) &&
      (contest.status === undefined || contest.status === 'PENDING') &&
      !contest.myVote &&
      !contest.hasVoted,
  );
  const activeContest = votingEnabled ? pendingContests[0] : undefined;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsDismissed(true);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (isDismissed) reopenButtonRef.current?.focus();
    else closeButtonRef.current?.focus();
  }, [isDismissed]);

  if (!activeContest) return null;

  if (isDismissed) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 12 }}
        className="fixed inset-x-4 bottom-4 z-100 mx-auto flex max-w-sm items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3 shadow-xl paper-body"
        role="status"
        style={{ borderColor: '#d97706' }}
      >
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-school-amber animate-pulse" />
          <p className="text-sm font-bold font-hand text-ink-dark">
            {pendingContests.length} vote{pendingContests.length !== 1 ? 's' : ''} waiting!
          </p>
        </div>
        <button
          type="button"
          ref={reopenButtonRef}
          onClick={() => setIsDismissed(false)}
          className="min-h-10 shrink-0 rounded-xl px-3 py-2 text-sm font-bold font-hand text-paper transition-transform duration-100 active:scale-[0.97]"
          style={{ background: '#d97706' }}
        >
          Vote now
        </button>
      </motion.div>
    );
  }

  const owner = results.players.find(
    (player) =>
      player.playerId === activeContest.playerId ||
      player.userId === activeContest.playerId ||
      player.userId === activeContest.userId,
  );
  const answer = owner?.answers.find((item) => item.category === activeContest.category);
  const isSubmitting = pendingVoteId === activeContest.id;

  const submitVote = (vote: ContestVote) => {
    const state = useGameStore.getState();
    const roomCode = state.room?.roomCode;
    const currentContest = state.answerContests.find(
      (contest) => contest.id === activeContest.id,
    );
    if (
      !roomCode ||
      isSubmitting ||
      !votingEnabled ||
      state.roundResultsFinal ||
      state.round?.summaryPhase !== 'CONTEST_VOTING' ||
      typeof state.round.summaryEndTimestamp !== 'number' ||
      state.voteSubmissionPending ||
      currentContest?.myVote ||
      currentContest?.hasVoted
    ) return;
    useGameStore.setState({ voteSubmissionPending: activeContest.id });
    socketHandler.emit('vote-answer-contest', {
      roomCode,
      contestId: activeContest.id,
      agree: vote === 'agree',
    });
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={(event) => {
        if (event.target === event.currentTarget) setIsDismissed(true);
      }}
      className="contest-vote-scrim fixed inset-0 z-100 flex items-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="answer-contest-title"
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
        className="w-full rounded-t-3xl px-5 pt-4 pb-10 paper-body"
        style={{ borderTop: '3px solid #c8b89a', boxShadow: '0 -8px 40px rgba(0,0,0,0.3)' }}
      >
        {/* Handle + close */}
        <div className="flex items-center justify-between mb-4">
          <div className="w-10 h-1 rounded-full bg-paper-ruled mx-auto absolute left-1/2 -translate-x-1/2" />
          <div className="flex-1" />
          <button
            type="button"
            ref={closeButtonRef}
            onClick={() => setIsDismissed(true)}
            aria-label="Close voting prompt"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-chalk-mark transition-colors active:bg-black/5"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Header */}
        <div className="text-center mb-4">
          <p className="label-section text-chalk-mark mb-1">
            Classmate challenge
          </p>
          <h2
            id="answer-contest-title"
            className="font-display text-[22px] text-ink-dark leading-tight"
          >
            Do you agree with this?
          </h2>
        </div>

        {/* Answer card */}
        <div
          className="rounded-2xl px-5 py-4 mb-2 text-center"
          style={{ background: 'rgba(139,94,60,0.08)', border: '2px solid #c8b89a' }}
        >
          {/* Player + category */}
          <p className="text-xs font-bold uppercase tracking-widest font-hand text-chalk-mark mb-2">
            {owner?.displayName ?? 'A player'} · {activeContest.category}
          </p>
          {/* The answer, big */}
          <p className="font-display text-[32px] text-ink-dark leading-tight mb-2">
            {answer?.rawAnswer || '—'}
          </p>
          {/* Current verdict chip → proposed verdict chip with arrow */}
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <span
              className="px-3 py-1 rounded-full text-xs font-bold font-hand"
              style={{ background: 'rgba(192,57,43,0.12)', color: '#c0392b' }}
            >
              {answer?.severity === 'exact_match' ? 'Marked correct'
                : answer?.severity === 'minor_typo' ? 'Minor typo'
                : answer?.severity === 'major_typo' ? 'Major typo'
                : 'Marked wrong'}
            </span>
            <span className="text-chalk-mark font-bold">→</span>
            <span
              className="px-3 py-1 rounded-full text-xs font-bold font-hand"
              style={{ background: 'rgba(107,68,35,0.12)', color: '#6b4423' }}
            >
              {verdictLabel(activeContest.proposedVerdict)}
            </span>
          </div>
        </div>

        {/* Vote progress bar */}
        {(activeContest.agreeVotes + activeContest.disagreeVotes) > 0 && (
          <div className="mb-4">
            <div className="flex justify-between text-xs font-hand text-chalk-mark mb-1">
              <span className="flex items-center gap-1">
                <ThumbsUp className="w-3 h-3" /> {activeContest.agreeVotes} agree
              </span>
              <span className="flex items-center gap-1">
                {activeContest.disagreeVotes} disagree <ThumbsDown className="w-3 h-3" />
              </span>
            </div>
            <div className="h-2 rounded-full overflow-hidden bg-paper-line">
              {(() => {
                const total = activeContest.agreeVotes + activeContest.disagreeVotes;
                const pct = total > 0 ? (activeContest.agreeVotes / total) * 100 : 50;
                return (
                  <motion.div
                    className="h-full rounded-full bg-chalk-mark"
                    animate={{ width: `${pct}%` }}
                    transition={{ type: 'spring', stiffness: 200, bounce: 0 }}
                  />
                );
              })()}
            </div>
          </div>
        )}

        {/* Buttons */}
        {isSubmitting ? (
          <div className="flex items-center justify-center gap-2 py-4" role="status">
            <Loader2 className="w-5 h-5 animate-spin text-chalk-mark" />
            <p className="text-sm font-bold font-hand text-chalk-mark">Submitting your vote…</p>
          </div>
        ) : (
          <div className="flex gap-3">
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={() => submitVote('agree')}
              className="min-h-14 flex-1 rounded-2xl py-3 flex flex-col items-center justify-center gap-1 font-bold font-hand transition-all active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-school-amber"
              style={{ background: 'rgba(107,68,35,0.1)', border: '2px solid rgba(107,68,35,0.3)', color: '#6b4423' }}
            >
              <ThumbsUp className="w-6 h-6" />
              <span className="text-sm">Agree</span>
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={() => submitVote('disagree')}
              className="min-h-14 flex-1 rounded-2xl py-3 flex flex-col items-center justify-center gap-1 font-bold font-hand transition-all active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-school-amber"
              style={{ background: 'rgba(192,57,43,0.08)', border: '2px solid rgba(192,57,43,0.3)', color: '#c0392b' }}
            >
              <ThumbsDown className="w-6 h-6" />
              <span className="text-sm">Disagree</span>
            </motion.button>
          </div>
        )}

        {pendingContests.length > 1 && (
          <p className="mt-3 text-center text-xs font-hand text-chalk-mark">
            {pendingContests.length - 1} more {pendingContests.length - 1 === 1 ? 'contest' : 'contests'} waiting
          </p>
        )}
      </motion.div>
    </motion.div>
  );
}

function verdictLabel(verdict: AnswerVerdict): string {
  switch (verdict) {
    case 'exact_match': return 'Exact match';
    case 'minor_typo': return 'Minor typo';
    case 'major_typo': return 'Major typo';
  }
}
