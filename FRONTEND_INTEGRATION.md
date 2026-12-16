# Naija Categories Game — Frontend Integration Guide

## Overview

This document covers everything needed to build a frontend client for the Naija Categories Game backend. The backend exposes:
- **REST API** (Express) for auth, room management, categories, and leaderboards
- **WebSocket layer** (Socket.io) for real-time gameplay

Base URL: `http://localhost:4000` (configurable via `PORT` env)

---

## 1. Authentication

All authenticated endpoints require: `Authorization: Bearer <token>`

### Guest Login (instant play, no signup)

```
POST /api/auth/guest
Content-Type: application/json

{
  "deviceId": "550e8400-e29b-41d4-a716-446655440000"  // UUID v4
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "token": "eyJhbGciOi...",
    "guestId": "clx..."
  }
}
```

Generate a UUID on first app launch, persist it locally (localStorage/AsyncStorage). Same deviceId = same guest account.

### Google OAuth

```
POST /api/auth/google
Content-Type: application/json

{
  "code": "<google_authorization_code>"
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "token": "eyJhbGciOi...",
    "user": {
      "id": "clx...",
      "email": "user@gmail.com",
      "displayName": "John"
    }
  }
}
```

Frontend must handle the Google OAuth consent flow and pass the resulting authorization code.

### Get Current User

```
GET /api/auth/me
Authorization: Bearer <token>
```

**Response:**
```json
{
  "success": true,
  "data": {
    "user": {
      "id": "clx...",
      "type": "GUEST",
      "email": null,
      "displayName": null,
      "totalScore": 0,
      "weeklyScore": 0,
      "createdAt": "2024-01-01T00:00:00.000Z"
    }
  }
}
```

---

## 2. Category Packs

### List All Packs

```
GET /api/categories/packs
Authorization: Bearer <token>
```

### Get Single Pack

```
GET /api/categories/packs/:id
Authorization: Bearer <token>
```

---

## 3. Room Management (REST)

### Create Room (becomes host)

```
POST /api/rooms
Authorization: Bearer <token>
Content-Type: application/json

{
  "categoryPackId": "clx...",
  "roundDuration": 60,       // choose 60, 90, or 120 seconds (default 90)
  "totalRounds": 5,          // 1–10 rounds
  "displayName": "PlayerName" // 1–30 chars
}
```

**Response includes:** `roomCode` (6-char uppercase string), room details.

### Join Room

```
POST /api/rooms/:code/join
Authorization: Bearer <token>
Content-Type: application/json

{
  "roomCode": "ABC123",
  "displayName": "PlayerName"
}
```

### Get Room State

```
GET /api/rooms/:code
Authorization: Bearer <token>
```

---

## 4. Leaderboard

```
GET /api/leaderboard/all-time?page=1&limit=20
GET /api/leaderboard/weekly?page=1&limit=20
```

No auth required (optional auth to highlight current user's position).

---

## 5. WebSocket Connection (Socket.io)

### Connecting

```javascript
import { io } from "socket.io-client";

const socket = io("http://localhost:4000", {
  auth: {
    token: "<jwt_token>"  // Same token from REST auth
  }
});

socket.on("connect", () => {
  console.log("Connected:", socket.id);
});

socket.on("connect_error", (err) => {
  // err.message === "AUTH_FAILED" if token is invalid/expired
  console.error("Connection failed:", err.message);
});
```

### Client → Server Events

| Event | Payload | When to emit |
|-------|---------|--------------|
| `join-room` | `{ roomCode: "ABC123" }` | After REST join, to enter the live room |
| `start-game` | `{ roomCode: "ABC123" }` | Host only, from lobby |
| `answer-submit` | `{ roomCode: "ABC123", category: "Food", answer: "Nkwobi" }` | During active round |
| `stop-round` | `{ roomCode: "ABC123" }` | Player finished early, triggers grace timer |
| `time-sync` | `{ roomCode: "ABC123" }` | Request server time for clock drift correction |
| `contest-answer` | `{ roomCode, roundNumber, category, proposedSeverity }` | Contest your own AI-judged answer; one contest per player per round |
| `vote-answer-contest` | `{ roomCode, contestId, agree }` | Cast one agree/disagree vote on another player's contest |

### Server → Client Events

| Event | Payload | Description |
|-------|---------|-------------|
| `state-snapshot` | Full room state (see below) | Received on join/reconnect |
| `player-connected` | `{ playerId, displayName }` | Someone joined the room |
| `player-disconnected` | `{ playerId, displayName }` | Someone lost connection |
| `player-reconnected` | `{ playerId, displayName }` | Someone came back |
| `global-online-user-count` | `{ count }` | Number of distinct authenticated users currently connected across the site; broadcast to all sockets after connect/disconnect |
| `player-eliminated` | `{ playerId, displayName }` | Player missed reconnect window |
| `round-start` | `{ roundNumber, letter, categories, endTimestamp }` | New round begins |
| `answer-ack` | `{ category, timestamp }` | Server confirmed your answer was saved |
| `grace-started` | `{ triggeredBy: { playerId, displayName }, graceEndTimestamp }` | Someone hit stop; grace lasts up to 15s, limited by the round time remaining |
| `round-locked` | `{ roundNumber }` | No more submissions accepted |
| `round-validation-status` | `{ roomCode, roundNumber, status, attempt, message }` | AI validation is running or retrying; keep showing the scoring state |
| `round-results` | Provisional scoring breakdown, including `summaryEndTimestamp` and `isFinal: false` | Results appear immediately; scores may change during the contest window |
| `round-contest-voting-started` | `{ roundNumber, summaryEndTimestamp }` | Contest submissions closed; the 120-second voting phase started |
| `answer-contest-updated` | Contest details, proposed severity, vote counts, and deadline | A contest was opened or received a vote |
| `round-results-final` | Final scoring breakdown, including `summaryEndTimestamp` and `isFinal: true` | Contest window closed; final scores are applied before the next round |
| `match-summary` | Final results with podium | All rounds done |
| `room-closed` | `{ roomCode }` | Room lifecycle ended |
| `state-transition` | `{ from, to, metadata }` | Room state machine changed |
| `time-sync-response` | `{ serverTime }` | Server UTC timestamp (ms) |
| `error` | `{ code, message, event? }` | Something went wrong |
| `validation-error` | `{ event, errors }` | Payload validation failed |

`round-validation-status.status` is either `"validating"` or `"retrying"`. The backend
keeps the room in `ROUND_SCORING` and retries failed AI validation with increasing
delays. Show the provisional results immediately when `round-results` arrives.

The round summary starts with a **30-second contest submission window**. The initial
`round-results` payload includes `contestSubmissionEndTimestamp` and
`summaryPhase: "CONTEST_SUBMISSION"`. Players can contest one of their own answers
during that phase; votes are not accepted yet. If one or more contests were submitted,
`round-contest-voting-started` announces the next phase and its deadline, giving players
a full **120 seconds to vote**. The current `summaryPhase` and
`summaryEndTimestamp` are included in `round-results` snapshots on reconnect.
Players can vote once on each contest, except the player who opened it. If more votes
agree than disagree, the proposed severity is applied; ties and zero votes keep the AI
verdict. Once every eligible player has voted on every contest, the server finalizes
immediately; otherwise the 120-second deadline is the fallback. With no contests,
results are finalized after the initial 30 seconds. Treat `round-results-final` as
authoritative: apply its final scores and disable contest controls immediately without
waiting for the countdown. The client countdown is display-only; the server decides when
to close voting and start the next round.
On join or reconnect during `ROUND_SUMMARY`, the server replays the current results and
contests, including that player's vote state.

---

## 6. Complete Game Flow (Screen by Screen)

### Screen 1: Home / Landing

**Purpose:** Auth + entry point

```javascript
// On app load, check for existing token
const token = localStorage.getItem("token");
if (!token) {
  // First time user — create guest account
  const deviceId = localStorage.getItem("deviceId") || crypto.randomUUID();
  localStorage.setItem("deviceId", deviceId);

  const res = await fetch("http://localhost:4000/api/auth/guest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId }),
  });
  const { data } = await res.json();
  localStorage.setItem("token", data.token);
}

// Show two options: "Create Room" or "Join Room"
```

### Screen 2: Create Room

**Purpose:** Host picks settings and creates a room

```javascript
// 1. Fetch available category packs
const res = await fetch("http://localhost:4000/api/categories/packs", {
  headers: { Authorization: `Bearer ${token}` },
});
const { data } = await res.json();
// data.packs = [{ id, name, description, categories }, ...]

// 2. Host picks a pack, sets duration + rounds, enters display name
// UI: Pack selector, duration choices (60/90/120s), rounds (1-10), name input

// 3. Create the room
const createRes = await fetch("http://localhost:4000/api/rooms", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    categoryPackId: selectedPack.id,
    roundDuration: 60,
    totalRounds: 5,
    displayName: "HostName",
  }),
});
const { data: roomData } = await createRes.json();
// roomData = { id, code: "ABC123", status: "LOBBY", ... }

// 4. Navigate to Lobby screen with roomData.code
```

### Screen 3: Join Room

**Purpose:** Player enters a room code shared by the host

```javascript
// 1. Player enters 6-character room code + their display name
// UI: Text input for code, text input for name

// 2. Join via REST
const res = await fetch(`http://localhost:4000/api/rooms/${roomCode}/join`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    roomCode: "ABC123",
    displayName: "PlayerName",
  }),
});

// 3. Navigate to Lobby screen with the room code
```

### Screen 4: Lobby (Waiting Room)

**Purpose:** All players wait here. Host starts the game.

```javascript
import { io } from "socket.io-client";

// 1. Connect socket
const socket = io("http://localhost:4000", {
  auth: { token },
});

// 2. Join the socket room
socket.emit("join-room", { roomCode: "ABC123" });

// 3. Receive full state on join
socket.on("state-snapshot", (snapshot) => {
  // snapshot.room.hostId — compare with your userId to know if you're host
  // snapshot.players — render player list
  // snapshot.room.status — should be "LOBBY"
  setPlayers(snapshot.players);
  setIsHost(snapshot.room.hostId === myUserId);
});

// 4. Listen for others joining/leaving
socket.on("player-connected", ({ playerId, displayName }) => {
  // Add to player list UI
});
socket.on("player-disconnected", ({ playerId, displayName }) => {
  // Mark as disconnected or remove from UI
});

// 5. Host starts the game (button click)
function handleStartGame() {
  socket.emit("start-game", { roomCode: "ABC123" });
}

// 6. Listen for round-start (game has begun!)
socket.on("round-start", (payload) => {
  // Navigate to Active Round screen
  // payload = { roundNumber, letter, categories, endTimestamp }
});

// 7. Handle errors
socket.on("error", ({ code, message }) => {
  if (code === "PERMISSION_DENIED") alert("Only the host can start");
  if (code === "NOT_A_MEMBER") alert("You need to join this room first");
});
```

### Screen 5: Active Round (Gameplay)

**Purpose:** Players type answers for each category

```javascript
// State from round-start event:
// { roundNumber: 1, letter: "N", categories: ["Food","Animals","Cities","Names","Movies"], endTimestamp: 1706000060000 }

// 1. Start countdown
const remaining = endTimestamp - Date.now(); // e.g., 60000ms
startCountdownTimer(remaining);

// 2. Render one input per category
// UI: Letter displayed prominently, 5 text inputs labeled with categories

// 3. On each input change (debounced ~300ms), emit answer
function handleAnswerChange(category, answer) {
  socket.emit("answer-submit", {
    roomCode: "ABC123",
    category,    // e.g., "Food"
    answer,      // e.g., "Nkwobi"
  });
}

// 4. Listen for answer-ack (shows checkmark/saved indicator)
socket.on("answer-ack", ({ category, timestamp }) => {
  // Show "saved" indicator next to that category's input
  markCategorySaved(category);
});

// 5. Player finished early — trigger stop (optional)
function handleStopRound() {
  socket.emit("stop-round", { roomCode: "ABC123" });
}

// 6. Grace timer started by someone
socket.on("grace-started", ({ triggeredBy, graceEndTimestamp }) => {
  // Show: "{triggeredBy.displayName} stopped! 10s remaining..."
  // Switch countdown to: graceEndTimestamp - Date.now()
  const graceRemaining = graceEndTimestamp - Date.now();
  startGraceCountdown(graceRemaining);
});

// 7. Round locked — disable all inputs
socket.on("round-locked", ({ roundNumber }) => {
  disableAllInputs();
  showMessage("Time's up! Scoring...");
});

// Keep showing a validation state while the backend retries AI validation.
socket.on("round-validation-status", ({ roundNumber, status, attempt, message }) => {
  if (roundNumber !== currentRound) return;
  showMessage(status === "retrying"
    ? `Validation unavailable; retrying (attempt ${attempt})...`
    : message);
});

// 8. Show provisional results immediately; scores are final after the summary window.
socket.on("round-results", (results) => {
  clearValidationStatus();
  navigateToResults(results);
  setSummaryPhase(results.summaryPhase);
  startSummaryCountdown(results.summaryEndTimestamp - Date.now());
});

socket.on("round-contest-voting-started", ({ summaryEndTimestamp }) => {
  setSummaryPhase("CONTEST_VOTING");
  startSummaryCountdown(summaryEndTimestamp - Date.now());
});

socket.on("answer-contest-updated", (contest) => {
  updateContestAndVoteCounts(contest);
});

socket.on("round-results-final", (results) => {
  showFinalScores(results);
});
```

### Screen 6: Round Results

**Purpose:** Show provisional scores and allow answer contests; finalize at the server deadline

```javascript
// Received from "round-results" event:
// { roundNumber, letter, categories, players: [{ playerId, displayName, roundScore, totalScore, answers: [...] }] }

// UI: Show each player's answers with scores
// - Green: valid (10/9/7 pts)
// - Yellow: duplicate (5 pts)
// - Red: invalid (0 pts)
// - Show severity badges: "exact", "minor typo", "major typo"

// The player may challenge one of their own answers with a proposed verdict:
socket.emit("contest-answer", {
  roomCode: "ABC123",
  roundNumber: results.roundNumber,
  category: "Food",
  proposedSeverity: "exact_match", // exact_match, minor_typo, or major_typo
});

// Other players vote once per contest:
socket.emit("vote-answer-contest", {
  roomCode: "ABC123",
  contestId,
  agree: true,
});

// A contest passes only when agreeVotes > disagreeVotes.
// Ties and contests with no votes preserve the AI verdict.
// The server advances at the latest summaryEndTimestamp; listen for:
socket.on("round-results-final", (results) => {
  showFinalScores(results);
});

socket.on("round-start", (payload) => {
  // Next round! Navigate back to Active Round screen
});

socket.on("match-summary", (payload) => {
  // Game over! Navigate to Match Summary screen
});

// round-results is provisional; round-results-final contains the final scores.
```

### Screen 7: Match Summary (Game Over)

**Purpose:** Final rankings, podium, share

```javascript
// Received from "match-summary" event:
// {
//   podium: [{ rank: 1, playerId, displayName, totalScore }, ...],  // top 3
//   allPlayers: [{ playerId, displayName, totalScore }, ...],       // all ranked
//   totalDuration: 300000,  // 5 min match
//   shareCardUrl: "/api/rooms/ABC123/share-card" // PNG share image in a 9:16 card layout with the game logo and winner details
// }

// UI: Show podium (1st, 2nd, 3rd), full leaderboard, "Share" button, "Play Again"

// Listen for room closed
socket.on("room-closed", ({ roomCode }) => {
  // Room is done. "Play Again" navigates back to Home.
  // Disconnect socket or leave it for reuse.
});
```

---

## 7. Complete Socket.io Event Lifecycle Diagram

```
HOST                          SERVER                        PLAYER 2
 |                               |                              |
 |-- POST /api/rooms ----------->|                              |
 |<-- { code: "ABC123" } --------|                              |
 |                               |                              |
 |                               |<-- POST /rooms/ABC123/join --|
 |                               |-- { success } -------------->|
 |                               |                              |
 |== Socket.io connect =========>|<===== Socket.io connect =====|
 |                               |                              |
 |-- emit "join-room" --------->|<---- emit "join-room" --------|
 |<-- "state-snapshot" ---------|--- "state-snapshot" --------->|
 |<-- "player-connected" -------|                              |
 |                               |                              |
 |-- emit "start-game" -------->|                              |
 |<-- "round-start" ------------|--- "round-start" ----------->|
 |   { letter:"N", categories,  |                              |
 |     endTimestamp }            |                              |
 |                               |                              |
 |-- emit "answer-submit" ----->|<-- emit "answer-submit" -----|
 |<-- "answer-ack" -------------|--- "answer-ack" ------------>|
 |                               |                              |
 |                               |<-- emit "stop-round" --------|
 |<-- "grace-started" ----------|--- "grace-started" --------->|
 |   { triggeredBy, graceEnd }  |                              |
 |                               |                              |
 |        ... 10 seconds pass ...|                              |
 |                               |                              |
 |<-- "round-locked" -----------|--- "round-locked" ---------->|
 |                               |                              |
 |        ... scoring pipeline ..|                              |
 |                               |                              |
 |<-- "round-results" ----------|--- "round-results" --------->|
 |                               |                              |
 |      ... 30 seconds, then 120s voting if contested ...|       |
 |<-- "round-results-final" ----|--- "round-results-final" ---->|
 |                               |                              |
 |                               |                              |
 |<-- "round-start" (round 2) --|--- "round-start" ---------->|
 |        ... repeat ...         |                              |
 |                               |                              |
 |<-- "match-summary" ----------|--- "match-summary" --------->|
 |<-- "room-closed" ------------|--- "room-closed" ----------->|
```

---

## 8. Key Payload Shapes

### state-snapshot

```typescript
{
  room: {
    code: string;
    status: "LOBBY" | "IN_PROGRESS" | "ROUND_SCORING" | "ROUND_SUMMARY" | "MATCH_SUMMARY" | "CLOSED";
    hostId: string;
    roundDuration: number;
    totalRounds: number;
    currentRound: number;
    currentLetter: string | null;
  };
  players: {
    id: string;
    userId: string;
    displayName: string;
    status: "CONNECTED" | "DISCONNECTED" | "ELIMINATED";
    totalScore: number;
  }[];
  currentRound: {
    roundNumber: number;
    letter: string;
    categories: string[];
    endTimestamp: number | null;   // absolute UTC ms
    graceEndTimestamp: number | null;
    summaryEndTimestamp: number | null; // absolute UTC ms; set during ROUND_SUMMARY
    isLocked: boolean;
  } | null;
  myAnswers: Record<string, string>;  // category → answer (restored on reconnect)
}
```

For the round-results payload, `summaryEndTimestamp` is the absolute UTC epoch
millisecond deadline for the summary screen. The client may animate a countdown
from it, but only the server advances the match.

### round-results

```typescript
{
  roundNumber: number;
  letter: string;
  categories: string[];
  players: {
    playerId: string;
    userId: string;
    displayName: string;
    roundScore: number;
    totalScore: number;
    answers: {
      category: string;
      rawAnswer: string;
      normalizedForm: string | null;
      isValid: boolean;
      severity: "exact_match" | "minor_typo" | "major_typo" | "invalid";
      score: number;        // 10, 9, 7, 5 (duplicate), or 0
      isDuplicate: boolean;
      reason?: string;
    }[];
  }[];
  isFinal: boolean;
  summaryEndTimestamp: number;
  contestSubmissionEndTimestamp: number;
  summaryPhase: "CONTEST_SUBMISSION" | "CONTEST_VOTING" | "FINALIZED";
}
```

### answer-contest-updated

```typescript
{
  contestId: string;
  roundNumber: number;
  playerId: string;
  displayName: string;
  category: string;
  rawAnswer: string;
  proposedSeverity: "exact_match" | "minor_typo" | "major_typo";
  agreeVotes: number;
  disagreeVotes: number;
  status: "PENDING" | "ACCEPTED" | "REJECTED";
  summaryEndTimestamp: number;
  myVote?: boolean | "agree" | "disagree" | null; // Included for the receiving player when available
}
```

`round-contest-voting-started` carries `{ roundNumber, summaryEndTimestamp }`.
Use that server deadline for the 120-second voting countdown; the initial
`round-results.summaryEndTimestamp` and `contestSubmissionEndTimestamp` define the
30-second submission phase. Do not start voting unless
`summaryPhase === "CONTEST_VOTING"`. The server emits `round-results-final` with
`summaryPhase: "FINALIZED"` once the round is complete. A round with no contests
skips voting and finalizes after the submission phase.

The client should handle these contest-related `error` codes without enabling a
rejected action: `VOTING_NOT_STARTED`, `CONTEST_WINDOW_CLOSED`,
`CANNOT_VOTE_OWN_CONTEST`, and `ALREADY_VOTED`.

### match-summary

```typescript
{
  podium: { rank: number; playerId: string; displayName: string; totalScore: number }[];
  allPlayers: { playerId: string; displayName: string; totalScore: number }[];
  totalDuration: number;  // ms
  shareCardUrl: string;  // Public PNG at GET /api/rooms/:code/share-card (9:16 share card with logo)
}
```

---

## 8. Timer Handling

All timers are server-authoritative. The server sends absolute UTC timestamps:

```javascript
// On "round-start"
const remaining = payload.endTimestamp - Date.now();
startCountdown(remaining);

// On "grace-started"  
const graceRemaining = payload.graceEndTimestamp - Date.now();
startGraceCountdown(graceRemaining);
```

For clock drift correction, periodically emit `time-sync` and use the response to calculate offset:

```javascript
socket.emit("time-sync", { roomCode });
socket.on("time-sync-response", ({ serverTime }) => {
  const offset = serverTime - Date.now();
  // Apply offset when calculating countdowns
});
```

---

## 9. Error Codes

| Code | Meaning |
|------|---------|
| `AUTH_FAILED` | Invalid/expired JWT on socket connect |
| `NOT_IN_ROOM` | Socket hasn't joined the target room |
| `NOT_A_MEMBER` | Player not in room's player list (didn't REST join) |
| `PERMISSION_DENIED` | Non-host tried host action |
| `ROUND_LOCKED` | Submitted answer after timer expired |
| `INVALID_STATE` | Action not valid for current room state |
| `ROOM_NOT_FOUND` | Room code doesn't exist |
| `PLAYER_ELIMINATED` | Eliminated player tried to submit |

---

## 10. Reconnection

Socket.io handles transport-level reconnection automatically. On reconnect:

1. Socket.io re-establishes connection (auth token is re-verified)
2. Frontend re-emits `join-room` with the room code
3. Server detects it's a reconnection (player was DISCONNECTED)
4. Server sends fresh `state-snapshot` including `myAnswers` (previously submitted answers)
5. Frontend restores UI from snapshot

**Grace window:** If the player reconnects before the next round starts, they're back in the game. If they miss the start of a new round, they're eliminated (but keep their earned points).

---

## 11. Throttling & Limits

- `answer-submit`: max 2 per second (excess silently dropped)
- `stop-round`: max 1 per player per round
- Global: 30+ events/sec → socket forcibly disconnected
- Room code: exactly 6 uppercase characters
- Display name: 1–30 characters
- Answer text: max 100 characters
- Round duration: choose 60, 90, or 120 seconds (default 90)
- Total rounds: 1–10
- Max players per room: limited by category pack (typically 2–8)

---

## 12. Scoring System

| Condition | Points |
|-----------|--------|
| Exact match (valid, correct) | 10 |
| Minor typo | 9 |
| Major typo | 7 |
| Duplicate answer (same as another player) | 5 |
| Fallback (AI timeout) | 5 |
| Invalid / wrong letter / empty | 0 |

The AI judge understands Nigerian English, Pidgin, and local dialects. "Suya" for food starting with S is valid. Answers are normalized (lowercased, trimmed) before duplicate comparison. Duplicate scoring applies both when different players submit the same answer for the same category and when one player reuses the same answer across categories in a round; every affected answer scores 5 points and is marked `isDuplicate: true`.

---

## 13. Suggested Tech Stack (Frontend)

- **Framework:** React / Next.js or React Native (mobile)
- **Socket.io client:** `socket.io-client` v4
- **State management:** Zustand or React Context (game state from snapshots)
- **HTTP client:** fetch or axios
- **Timer display:** Use `requestAnimationFrame` or `setInterval` with server offset correction
- **UUID generation:** `crypto.randomUUID()` (browser) or `uuid` package

---

## 14. Environment

```
VITE_API_URL=http://localhost:4000
VITE_GOOGLE_CLIENT_ID=<your-google-client-id>
```

The backend CORS is configured to accept requests from the origin specified in `CORS_ORIGIN` (currently `http://localhost:3000`). Update backend `.env` if your frontend runs on a different port.

## 15. Friends

All endpoints require the user's Bearer token. The authenticated user ID is taken from that token.

### Paginated friend and request lists

All list/search calls below require the user's Bearer token. `limit` defaults to 20 and is capped at 50. The first request omits `cursor`; pass the returned `nextCursor` to fetch the next page. A `null` cursor means there are no more results.

- `GET /api/friends?limit=20&cursor=<cursor>` returns a page of accepted friends.
- `GET /api/friends?query=ada&limit=20&cursor=<cursor>` searches only accepted friends by username, exact user ID, or case-insensitive display name.
- `GET /api/friends/requests?direction=incoming&limit=20&cursor=<cursor>` returns incoming requests.
- `GET /api/friends/requests?direction=outgoing&limit=20&cursor=<cursor>` returns outgoing requests.
- `GET /api/friends/users/search?query=ada&limit=20&cursor=<cursor>` discovers users who are not the authenticated user. This searches all users by username, exact ID, or display name; it is distinct from searching the friends list.

Example friend page:

```json
{
  "success": true,
  "data": {
    "friends": [{ "id": "...", "displayName": "Ada", "avatarId": "default", "isOnline": true }],
    "nextCursor": "friendship_cuid_or_null"
  }
}
```

Search returns the same `friends` array and `nextCursor`. Request endpoints return `{ "requests": [{ "id": "...", "createdAt": "...", "user": { "id": "...", "username": "bola_22", "displayName": "Bola", "avatarId": "default" } }], "nextCursor": null }`. User discovery returns `{ "items": [{ "id": "...", "username": "chidi", "displayName": "Chidi", "avatarId": "default" }], "nextCursor": null }`. Only minimal public profile fields are returned.

### Usernames

Usernames are optional while existing users claim one. They are case-insensitive, normalized to lowercase, and must be 3–20 characters: start with a letter, contain only letters, numbers, and underscores, and end with a letter or number. Reserved names such as `admin`, `support`, and `api` are unavailable. Display names remain non-unique.

- Check availability: `GET /api/auth/usernames/availability?username=naija_king7`. Authentication is optional. Response: `{ "success": true, "data": { "username": "naija_king7", "available": true } }`. If authenticated, the current user's own username is reported as available.
- Claim or change a username: `PATCH /api/auth/profile` with `{ "username": "naija_king7" }`. This endpoint also accepts `displayName` and `avatarId`. A taken username returns `409 USERNAME_TAKEN`.
- Read the current username from `GET /api/auth/me` or the profile update response. Friend and user search results include `username` (nullable until claimed).
- Friend and user search match usernames and display names case-insensitively. The frontend can suggest usernames, check availability, then save the selected name through the profile endpoint.

### Request lifecycle

- `POST /api/friends/requests` with `{ "userId": "<target-user-id>" }` sends a request.
- `POST /api/friends/requests/:id/accept` accepts an incoming request.
- `POST /api/friends/requests/:id/decline` declines an incoming request.
- `DELETE /api/friends/:userId` removes an accepted friendship. Removing an absent friendship succeeds.

Sending a request to yourself returns `SELF_REQUEST`; an existing accepted friendship returns `ALREADY_FRIENDS`; duplicate pending requests return `REQUEST_PENDING`. Sending a request while the other user has a pending request automatically accepts that request. A declined pair may send a new request later. Request creation is limited to 20 attempts per user per hour.

Connected clients may receive `friend-request-received` (`{ friendshipId, requesterId }`), `friend-request-updated` (`{ friendshipId, status }`), `friendship-removed` (`{ userId }`), `friend-online` (`{ userId }`), or `friend-offline` (`{ userId }`). Treat these as notifications and fetch the relevant paginated endpoint on reconnect. Presence reflects app socket connectivity, not active gameplay.

### Room invites

- `POST /api/rooms/:roomCode/invites` with `{ "inviteeId": "<friend-user-id>" }` sends an invite. Only the host can invite an accepted friend to a lobby room. A pending duplicate returns `409 INVITE_PENDING` with the existing `inviteId` in error details.
- `GET /api/room-invites` returns the authenticated user's pending, unexpired invites for lobby rooms.
- `POST /api/room-invites/:id/accept` accepts and joins the room. The response includes the joined room; the client should then connect through the existing `join-room` Socket.IO event to receive live room state.
- `POST /api/room-invites/:id/decline` declines an invite.
- `DELETE /api/room-invites/:id` lets the inviter cancel a pending invite.

Invites expire after 24 hours. Expired or non-lobby room invites are marked expired by background cleanup and omitted from the inbox. Accepting rechecks friendship, invite state, expiry, room state, and capacity in a serializable transaction; a failed join leaves the invite pending. Room invite events are `room-invite-received` (`{ inviteId, roomCode, inviter, expiresAt }`) and `room-invite-updated` (`{ inviteId, status }`). They are best-effort notifications; fetch the REST inbox after reconnecting.
