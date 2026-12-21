import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2, Mic, MicOff, PhoneOff, Volume2, Users } from 'lucide-react';
import { apiClient } from '../api/client';
import { AvatarDisplay } from './AvatarDisplay';
import type { PlayerInfo } from '../types';

type Participant = import('livekit-client').Participant;
type Room = import('livekit-client').Room;
type LiveKitClient = typeof import('livekit-client');

type VoiceConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

interface VoiceChatWidgetProps {
  roomCode: string;
  roundNumber: number;
  players: PlayerInfo[];
  currentUserId: string;
  currentDisplayName: string | null;
  currentAvatarId: string;
}

interface VoiceParticipant {
  identity: string;
  displayName: string;
  avatarId?: string;
  isLocal: boolean;
  microphoneEnabled: boolean;
  isSpeaking: boolean;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not connect to voice chat.';
}

async function disconnectRoom(room: Room, audioContainer: HTMLDivElement | null): Promise<void> {
  for (const participant of room.remoteParticipants.values()) {
    for (const publication of participant.audioTrackPublications.values()) {
      publication.track?.detach().forEach((element) => element.remove());
    }
  }
  audioContainer?.replaceChildren();
  await room.disconnect(true);
}

export function VoiceChatWidget({
  roomCode,
  roundNumber,
  players,
  currentUserId,
  currentDisplayName,
  currentAvatarId,
}: VoiceChatWidgetProps) {
  const roomRef = useRef<Room | null>(null);
  const liveKitClientRef = useRef<LiveKitClient | null>(null);
  const mountedRef = useRef(false);
  const joiningRef = useRef(false);
  const audioContainerRef = useRef<HTMLDivElement>(null);
  const [connectionState, setConnectionState] = useState<VoiceConnectionState>('idle');
  const [sdkReady, setSdkReady] = useState(false);
  const [sdkLoadError, setSdkLoadError] = useState<string | null>(null);
  const [participants, setParticipants] = useState<VoiceParticipant[]>([]);
  const [speakingIds, setSpeakingIds] = useState<Set<string>>(new Set());
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [microphoneBusy, setMicrophoneBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    const audioContainer = audioContainerRef.current;
    void import('livekit-client')
      .then((liveKitClient) => {
        if (cancelled) return;
        liveKitClientRef.current = liveKitClient;
        setSdkReady(true);
      })
      .catch((loadError: unknown) => {
        if (cancelled) return;
        const message = getErrorMessage(loadError);
        setSdkLoadError(message);
        setError(`Voice chat could not load: ${message}`);
      });
    return () => {
      cancelled = true;
      mountedRef.current = false;
      const activeRoom = roomRef.current;
      roomRef.current = null;
      if (activeRoom) {
        void disconnectRoom(activeRoom, audioContainer).catch((disconnectError: unknown) => {
          console.error('[VoiceChat] Failed to disconnect during cleanup:', disconnectError);
        });
      }
    };
  }, []);

  const joinVoice = useCallback(async () => {
    if (joiningRef.current || connectionState === 'connecting' || leaving) return;
    const liveKitClient = liveKitClientRef.current;
    if (!liveKitClient) {
      setError(sdkLoadError ?? 'Voice chat is still loading. Try again in a moment.');
      return;
    }

    joiningRef.current = true;
    setConnectionState('connecting');
    setError(null);
    setMicrophoneEnabled(false);

    let activeRoom: Room | null = null;
    try {
      const { ConnectionState, RoomEvent, Track } = liveKitClient;
      const liveKitRoom = new liveKitClient.Room();
      activeRoom = liveKitRoom;
      roomRef.current = liveKitRoom;
      const audioUnlock = liveKitRoom.startAudio();
      void audioUnlock.catch((audioError: unknown) => {
        console.warn('[VoiceChat] Could not unlock speaker audio on join:', audioError);
        if (mountedRef.current && roomRef.current === liveKitRoom) setPlaybackBlocked(true);
      });

      const credentials = await apiClient.getVoiceToken(roomCode);
      if (!mountedRef.current || roomRef.current !== liveKitRoom) return;

      const updateParticipants = (speakers: Participant[] = liveKitRoom.activeSpeakers) => {
        if (!mountedRef.current) return;
        const nextSpeakingIds = new Set(speakers.map((participant) => participant.identity));
        setSpeakingIds(nextSpeakingIds);
        setParticipants(
          [liveKitRoom.localParticipant, ...liveKitRoom.remoteParticipants.values()].map((participant) => {
            const isLocal = participant.isLocal || participant.identity === currentUserId;
            const player = players.find(
              (candidate) =>
                candidate.userId === participant.identity || candidate.id === participant.identity,
            );
            return {
              identity: participant.identity,
              displayName: isLocal
                ? currentDisplayName || participant.name || 'You'
                : player?.displayName || participant.name || participant.identity,
              avatarId: player?.avatarId || (isLocal ? currentAvatarId : undefined),
              isLocal,
              microphoneEnabled: participant.isMicrophoneEnabled,
              isSpeaking: nextSpeakingIds.has(participant.identity),
            };
          }),
        );
        setMicrophoneEnabled(liveKitRoom.localParticipant.isMicrophoneEnabled);
      };

      liveKitRoom.on(RoomEvent.ParticipantConnected, () => updateParticipants());
      liveKitRoom.on(RoomEvent.ParticipantDisconnected, () => updateParticipants());
      liveKitRoom.on(RoomEvent.TrackMuted, () => updateParticipants());
      liveKitRoom.on(RoomEvent.TrackUnmuted, () => updateParticipants());
      liveKitRoom.on(RoomEvent.ActiveSpeakersChanged, updateParticipants);
      liveKitRoom.on(RoomEvent.ConnectionStateChanged, (state) => {
        if (!mountedRef.current || roomRef.current !== liveKitRoom) return;
        if (state === ConnectionState.Connected) {
          setConnectionState('connected');
          setError(null);
        } else if (
          state === ConnectionState.Reconnecting ||
          state === ConnectionState.SignalReconnecting
        ) {
          setConnectionState('reconnecting');
        } else if (state === ConnectionState.Connecting) {
          setConnectionState('connecting');
        } else {
          setConnectionState('error');
          setError('Voice disconnected. You can try joining again.');
          setParticipants([]);
          setSpeakingIds(new Set());
          setMicrophoneEnabled(false);
          setPlaybackBlocked(false);
        }
      });
      liveKitRoom.on(RoomEvent.Disconnected, () => {
        if (!mountedRef.current || roomRef.current !== liveKitRoom) return;
        roomRef.current = null;
        setConnectionState('error');
        setError('Voice disconnected. You can try joining again.');
        setParticipants([]);
        setSpeakingIds(new Set());
        setMicrophoneEnabled(false);
        setPlaybackBlocked(false);
        void disconnectRoom(liveKitRoom, audioContainerRef.current).catch((disconnectError: unknown) => {
          console.error('[VoiceChat] Failed to clean up a disconnected room:', disconnectError);
        });
      });
      liveKitRoom.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== Track.Kind.Audio) return;
        const audioElement = track.attach();
        audioElement.autoplay = true;
        audioElement.setAttribute('playsinline', 'true');
        if (audioContainerRef.current) {
          audioContainerRef.current.appendChild(audioElement);
        } else {
          track.detach(audioElement);
        }
      });
      liveKitRoom.on(RoomEvent.TrackUnsubscribed, (track) => {
        track.detach().forEach((element) => element.remove());
      });
      liveKitRoom.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (mountedRef.current && roomRef.current === liveKitRoom) {
          setPlaybackBlocked(!liveKitRoom.canPlaybackAudio);
        }
      });

      await liveKitRoom.connect(credentials.url, credentials.token);
      if (!mountedRef.current || roomRef.current !== liveKitRoom) {
        await disconnectRoom(liveKitRoom, audioContainerRef.current);
        return;
      }
      updateParticipants();
      setConnectionState('connected');
      setExpanded(true);
      setMicrophoneBusy(true);
      try {
        await liveKitRoom.localParticipant.setMicrophoneEnabled(true);
        updateParticipants();
      } catch (microphoneError) {
        setMicrophoneEnabled(false);
        setError(`Joined voice, but the microphone could not be enabled: ${getErrorMessage(microphoneError)}`);
      } finally {
        if (mountedRef.current) setMicrophoneBusy(false);
      }

      try {
        await liveKitRoom.startAudio();
        setPlaybackBlocked(!liveKitRoom.canPlaybackAudio);
      } catch (audioError) {
        console.warn('[VoiceChat] Speaker playback needs user interaction:', audioError);
        setPlaybackBlocked(true);
      }
    } catch (joinError) {
      if (activeRoom) {
        if (roomRef.current === activeRoom) roomRef.current = null;
        try {
          await disconnectRoom(activeRoom, audioContainerRef.current);
        } catch (disconnectError) {
          console.error('[VoiceChat] Failed to clean up a failed connection:', disconnectError);
        }
      }
      if (mountedRef.current) {
        setConnectionState('error');
        setError(getErrorMessage(joinError));
      }
    } finally {
      joiningRef.current = false;
    }
  }, [connectionState, currentAvatarId, currentDisplayName, currentUserId, leaving, players, roomCode, sdkLoadError]);

  const toggleMicrophone = useCallback(async () => {
    const activeRoom = roomRef.current;
    if (!activeRoom || connectionState !== 'connected' || microphoneBusy) return;
    setMicrophoneBusy(true);
    setError(null);
    try {
      await activeRoom.localParticipant.setMicrophoneEnabled(!activeRoom.localParticipant.isMicrophoneEnabled);
      if (mountedRef.current && roomRef.current === activeRoom) {
        setMicrophoneEnabled(activeRoom.localParticipant.isMicrophoneEnabled);
        setParticipants((current) =>
          current.map((participant) =>
            participant.isLocal
              ? { ...participant, microphoneEnabled: activeRoom.localParticipant.isMicrophoneEnabled }
              : participant,
          ),
        );
      }
    } catch (microphoneError) {
      if (mountedRef.current) setError(getErrorMessage(microphoneError));
    } finally {
      if (mountedRef.current) setMicrophoneBusy(false);
    }
  }, [connectionState, microphoneBusy]);

  const leaveVoice = useCallback(async () => {
    if (leaving) return;
    const activeRoom = roomRef.current;
    roomRef.current = null;
    setConnectionState('idle');
    setMicrophoneEnabled(false);
    setParticipants([]);
    setSpeakingIds(new Set());
    setPlaybackBlocked(false);
    setExpanded(false);
    setError(null);
    if (!activeRoom) return;

    setLeaving(true);
    try {
      if (activeRoom.localParticipant.isMicrophoneEnabled) {
        await activeRoom.localParticipant.setMicrophoneEnabled(false);
      }
    } catch (microphoneError) {
      console.error('[VoiceChat] Failed to mute microphone before leaving:', microphoneError);
    } finally {
      try {
        await disconnectRoom(activeRoom, audioContainerRef.current);
      } catch (disconnectError) {
        console.error('[VoiceChat] Failed to leave voice room:', disconnectError);
        if (mountedRef.current) setError('Could not fully disconnect from voice chat.');
      }
      if (mountedRef.current) setLeaving(false);
    }
  }, [leaving]);

  const enableSpeakerAudio = useCallback(async () => {
    const activeRoom = roomRef.current;
    if (!activeRoom) return;
    setError(null);
    try {
      await activeRoom.startAudio();
      setPlaybackBlocked(!activeRoom.canPlaybackAudio);
      if (!activeRoom.canPlaybackAudio) {
        setError('Your browser is still blocking voice playback. Try tapping again.');
      }
    } catch (playbackError) {
      setError(getErrorMessage(playbackError));
    }
  }, []);

  const speakingCount = speakingIds.size;
  const isConnected = connectionState === 'connected' || connectionState === 'reconnecting';

  return (
    <div
      className="pointer-events-none absolute right-3 z-40"
      style={{ bottom: 'max(5.25rem, calc(env(safe-area-inset-bottom) + 1rem))' }}
      data-testid="voice-chat-widget"
      data-round-number={roundNumber}
    >
      {expanded ? (
        <section
          className="pointer-events-auto w-[min(20rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-[#c8b89a] bg-[#f5f0e8] shadow-xl"
          aria-label="Round voice chat"
        >
          <header className="flex items-center gap-2 border-b border-[#d4c9b0] px-3 py-2">
            <Users className="h-4 w-4 shrink-0 text-chalk-mark" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold font-hand text-chalk-board">Voice chat</p>
              <p className="truncate text-xs font-hand text-chalk-mark">
                {connectionState === 'connecting'
                  ? 'Connecting…'
                  : connectionState === 'reconnecting'
                    ? 'Reconnecting…'
                    : isConnected
                      ? `${participants.length} here${speakingCount ? ` · ${speakingCount} speaking` : ''}`
                      : 'Tap to join and speak'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              aria-label="Collapse voice chat"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-chalk-mark hover:bg-black/5"
            >
              <ChevronDown className="h-5 w-5" aria-hidden="true" />
            </button>
          </header>

          {connectionState === 'connecting' ? (
            <div className="flex items-center justify-center gap-2 px-3 py-5 text-sm font-hand text-chalk-mark">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Joining voice…
            </div>
          ) : isConnected ? (
            <>
              <ul className="max-h-36 space-y-1 overflow-y-auto px-2 py-2">
                {participants.map((participant) => (
                  <li
                    key={participant.identity}
                    className={`flex items-center gap-2 rounded-xl px-2 py-1 ${
                      participant.isSpeaking ? 'bg-emerald-900/10' : 'bg-white/50'
                    }`}
                  >
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bg-paper ${
                        participant.isSpeaking
                          ? 'border-emerald-700 ring-2 ring-emerald-600/50'
                          : 'border-paper-ruled'
                      }`}
                    >
                      <AvatarDisplay
                        avatarId={participant.avatarId}
                        fallbackId={participant.identity}
                        className="h-full w-full object-contain p-1 text-lg"
                        title={participant.displayName}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-bold font-hand text-ink-dark">
                      {participant.displayName}
                      {participant.isLocal && <span className="ml-1 font-normal text-chalk-mark">(you)</span>}
                    </span>
                    <span
                      className={`flex shrink-0 items-center gap-1 text-xs font-hand ${
                        participant.isSpeaking ? 'font-bold text-emerald-800' : 'text-chalk-mark'
                      }`}
                    >
                      {participant.microphoneEnabled ? (
                        <Mic className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <MicOff className="h-3 w-3" aria-hidden="true" />
                      )}
                      {participant.isSpeaking
                        ? 'Speaking'
                        : participant.microphoneEnabled
                          ? 'Mic on'
                          : participant.isLocal
                            ? 'Muted'
                            : 'Listening'}
                    </span>
                  </li>
                ))}
              </ul>

              {playbackBlocked && (
                <button
                  type="button"
                  onClick={() => void enableSpeakerAudio()}
                  className="mx-2 mb-2 flex min-h-9 w-[calc(100%-1rem)] items-center justify-center gap-2 rounded-xl border border-paper-ruled bg-white/70 px-3 text-xs font-bold text-chalk-board"
                >
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                  Tap to enable speaker audio
                </button>
              )}

              <div className="flex gap-2 border-t border-[#d4c9b0] p-2">
                <button
                  type="button"
                  onClick={() => void toggleMicrophone()}
                  disabled={connectionState !== 'connected' || microphoneBusy}
                  aria-label={microphoneEnabled ? 'Mute your microphone' : 'Turn your microphone on'}
                  className={`flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-bold disabled:opacity-50 ${
                    microphoneEnabled ? 'bg-[#6b4423] text-paper' : 'bg-white/70 text-chalk-board'
                  }`}
                >
                  {microphoneBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : microphoneEnabled ? (
                    <Mic className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <MicOff className="h-4 w-4" aria-hidden="true" />
                  )}
                  {microphoneEnabled ? 'Mute mic' : 'Turn mic on'}
                </button>
                <button
                  type="button"
                  onClick={() => void leaveVoice()}
                  aria-label="Leave voice chat"
                  className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-white/70 px-3 text-sm font-bold text-school-red"
                >
                  <PhoneOff className="h-4 w-4" aria-hidden="true" />
                  Leave
                </button>
              </div>
            </>
          ) : (
            <div className="p-2">
              <button
                type="button"
                onClick={() => void joinVoice()}
                disabled={!sdkReady || leaving}
                className="flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-chalk-board px-3 text-sm font-bold text-paper disabled:opacity-60"
              >
                {sdkReady ? <Mic className="h-4 w-4" aria-hidden="true" /> : <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {sdkReady ? 'Join and speak' : leaving ? 'Leaving…' : 'Preparing voice…'}
              </button>
            </div>
          )}

          {error && (
            <p className="border-t border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800" role="alert">
              {error}
            </p>
          )}
        </section>
      ) : (
        <button
          type="button"
          onClick={() => {
            setExpanded(true);
            if (!isConnected && connectionState !== 'connecting' && sdkReady) {
              void joinVoice();
            } else if (sdkLoadError) {
              setError(`Voice chat could not load: ${sdkLoadError}`);
            }
          }}
          disabled={connectionState === 'connecting' || leaving || (!sdkReady && !sdkLoadError)}
          aria-label={
            isConnected
              ? 'Open voice chat controls'
              : connectionState === 'connecting'
                ? 'Connecting to voice chat'
                : 'Join voice and speak'
          }
          title={isConnected ? 'Voice chat controls' : 'Join voice and speak'}
          className={`pointer-events-auto flex h-14 w-14 items-center justify-center rounded-full border-2 shadow-lg transition-transform active:scale-95 disabled:opacity-70 ${
            microphoneEnabled
              ? 'border-emerald-700 bg-emerald-700 text-white'
              : isConnected
                ? 'border-[#6b4423] bg-[#6b4423] text-paper'
                : 'border-[#c8b89a] bg-[#f5f0e8] text-chalk-board'
          }`}
        >
          {connectionState === 'connecting' || (!sdkReady && !sdkLoadError) ? (
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          ) : isConnected && !microphoneEnabled ? (
            <MicOff className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Mic className="h-5 w-5" aria-hidden="true" />
          )}
          {speakingCount > 0 && (
            <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-paper bg-emerald-400" aria-hidden="true" />
          )}
        </button>
      )}
      <div ref={audioContainerRef} className="hidden" aria-hidden="true" />
    </div>
  );
}
