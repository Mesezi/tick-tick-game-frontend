import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Mic, MicOff, PhoneOff, Volume2, Users } from 'lucide-react';
import { apiClient } from '../api/client';
import { AvatarDisplay } from './AvatarDisplay';
import type { PlayerInfo } from '../types';

type Participant = import('livekit-client').Participant;
type Room = import('livekit-client').Room;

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
  const mountedRef = useRef(false);
  const joiningRef = useRef(false);
  const audioContainerRef = useRef<HTMLDivElement>(null);
  const [connectionState, setConnectionState] = useState<VoiceConnectionState>('idle');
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
    const audioContainer = audioContainerRef.current;
    return () => {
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
    joiningRef.current = true;
    setConnectionState('connecting');
    setError(null);
    setMicrophoneEnabled(false);

    let activeRoom: Room | null = null;
    try {
      const { ConnectionState, Room: LiveKitRoom, RoomEvent, Track } = await import('livekit-client');
      const credentials = await apiClient.getVoiceToken(roomCode);
      if (!mountedRef.current) return;

      const liveKitRoom = new LiveKitRoom();
      activeRoom = liveKitRoom;
      roomRef.current = liveKitRoom;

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
      setPlaybackBlocked(!liveKitRoom.canPlaybackAudio);
      setConnectionState('connected');
      setExpanded(true);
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
  }, [connectionState, currentAvatarId, currentDisplayName, currentUserId, leaving, players, roomCode]);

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
      className="pointer-events-none absolute inset-x-3 z-40 flex justify-end"
      style={{ bottom: 'max(5.25rem, calc(env(safe-area-inset-bottom) + 1rem))' }}
      data-testid="voice-chat-widget"
      data-round-number={roundNumber}
    >
      <section
        className="pointer-events-auto w-full max-w-sm overflow-hidden rounded-2xl border border-[#c8b89a] bg-[#f5f0e8] shadow-xl"
        aria-label="Round voice chat"
      >
        {!isConnected ? (
          <div className="flex items-center gap-3 p-3">
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 font-bold font-hand text-chalk-board">
                {connectionState === 'connecting' ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                {connectionState === 'connecting' ? 'Joining voice…' : 'Voice for this round'}
              </p>
              <p className="mt-0.5 text-xs font-hand text-chalk-mark">
                Join muted. Turn your mic on only when you’re ready.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void joinVoice()}
              disabled={connectionState === 'connecting' || leaving}
              className="min-h-11 shrink-0 rounded-xl bg-chalk-board px-4 text-sm font-bold text-paper disabled:opacity-60"
            >
              {connectionState === 'connecting'
                ? 'Joining…'
                : leaving
                  ? 'Leaving…'
                  : 'Join voice'}
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-1 p-2">
              <button
                type="button"
                onClick={() => setExpanded((value) => !value)}
                aria-expanded={expanded}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl px-2 text-left text-chalk-board"
              >
                <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-sm font-bold font-hand">
                  {connectionState === 'reconnecting'
                    ? 'Reconnecting…'
                    : `In voice · ${participants.length}`}
                  {speakingCount > 0 && ` · ${speakingCount} speaking`}
                </span>
                {expanded ? (
                  <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void toggleMicrophone()}
                disabled={connectionState !== 'connected' || microphoneBusy}
                aria-label={microphoneEnabled ? 'Mute your microphone' : 'Turn your microphone on'}
                title={microphoneEnabled ? 'Mute your microphone' : 'Turn your microphone on'}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl disabled:opacity-50 ${
                  microphoneEnabled ? 'bg-[#6b4423] text-paper' : 'bg-white/70 text-chalk-board'
                }`}
              >
                {microphoneBusy ? (
                  <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                ) : microphoneEnabled ? (
                  <Mic className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <MicOff className="h-5 w-5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void leaveVoice()}
                aria-label="Leave voice chat"
                title="Leave voice chat"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/70 text-school-red"
              >
                <PhoneOff className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {expanded && (
              <div className="max-h-[40dvh] overflow-y-auto border-t border-[#d4c9b0] px-3 pb-3 pt-2">
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-chalk-mark">
                  In this conversation
                </p>
                <ul className="space-y-1.5">
                  {participants.map((participant) => (
                    <li
                      key={participant.identity}
                      className={`flex items-center gap-2 rounded-xl px-2 py-1.5 ${
                        participant.isSpeaking ? 'bg-emerald-900/10' : 'bg-white/50'
                      }`}
                    >
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border bg-paper ${
                          participant.isSpeaking
                            ? 'border-emerald-700 ring-2 ring-emerald-600/50'
                            : 'border-paper-ruled'
                        }`}
                      >
                        <AvatarDisplay
                          avatarId={participant.avatarId}
                          fallbackId={participant.identity}
                          className="h-full w-full object-contain p-1 text-xl"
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
                          <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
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
                    className="mt-2 flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-paper-ruled bg-white/70 px-3 text-sm font-bold text-chalk-board"
                  >
                    <Volume2 className="h-4 w-4" aria-hidden="true" />
                    Enable speaker audio
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {error && (
          <p className="border-t border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800" role="alert">
            {error}
          </p>
        )}
        <div ref={audioContainerRef} className="hidden" aria-hidden="true" />
      </section>
    </div>
  );
}
