import { randomInt, randomUUID } from 'node:crypto';
import { HttpError } from './http.mjs';

const BASE_OPTIONS = ['Repo', 'RepoMods', 'Phasmophobia'];
const REPEAT_COUNT = 8;
const SPIN_DURATION_MS = 5600;
const EXTRA_TURNS_BASE = 7;
const EXTRA_TURNS_RANGE = 5;
const ROOM_TTL_SECONDS = 60 * 60 * 24;
const SESSION_TTL_SECONDS = 60 * 60 * 24;
const STALE_SESSION_MS = 45_000;
const MAX_HISTORY = 30;

function roomKey(roomId) {
  return `wog:room:${roomId}`;
}

function sessionKey(sessionId) {
  return `wog:session:${sessionId}`;
}

function lockKey(roomId) {
  return `wog:lock:${roomId}`;
}

function formatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function sanitizeRoomId(value) {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-_]/g, '');

  return normalized || 'main-room';
}

function sanitizeName(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 32);
}

function assertKvConfigured() {
  if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) {
    throw new HttpError(
      500,
      'Missing KV config. Set KV_REST_API_URL and KV_REST_API_TOKEN in Vercel environment variables.'
    );
  }
}

async function kvCommand(...parts) {
  assertKvConfigured();

  const baseUrl = process.env.KV_REST_API_URL.replace(/\/$/, '');
  const authHeader = {
    Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
  };

  // Prefer command body form to avoid URL length limits for large JSON values.
  let response = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      ...authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(parts),
  });

  // Fallback to path form for compatibility with KV REST variants.
  if (!response.ok) {
    const encodedParts = parts.map((part) => encodeURIComponent(String(part)));
    const endpoint = `${baseUrl}/${encodedParts.join('/')}`;
    response = await fetch(endpoint, {
      method: 'POST',
      headers: authHeader,
    });
  }

  if (!response.ok) {
    throw new HttpError(502, `KV command failed with status ${response.status}.`);
  }

  const payload = await response.json();

  if (payload?.error) {
    throw new HttpError(502, `KV error: ${payload.error}`);
  }

  return payload?.result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRoomLock(roomId, callback) {
  const key = lockKey(roomId);
  const token = randomUUID();
  let acquired = false;

  for (let attempt = 0; attempt < 35; attempt += 1) {
    const result = await kvCommand('SET', key, token, 'NX', 'PX', 5000);
    if (result === 'OK') {
      acquired = true;
      break;
    }

    await sleep(40 + randomInt(30));
  }

  if (!acquired) {
    throw new HttpError(503, 'Room is busy, please retry.');
  }

  try {
    return await callback();
  } finally {
    const currentToken = await kvCommand('GET', key);
    if (currentToken === token) {
      await kvCommand('DEL', key);
    }
  }
}

function buildWheelData() {
  const values = Array.from({ length: REPEAT_COUNT }, () => BASE_OPTIONS).flat();

  for (let index = values.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [values[index], values[swapIndex]] = [values[swapIndex], values[index]];
  }

  return values;
}

function createRoom(roomId) {
  return {
    roomId,
    players: [],
    currentPlayerIndex: 0,
    spinHistory: [],
    latestResult: null,
    segments: buildWheelData(),
    spinCounter: 0,
    activeSpin: null,
  };
}

function normalizeRoom(room, roomId) {
  return {
    roomId,
    players: Array.isArray(room?.players) ? room.players : [],
    currentPlayerIndex:
      typeof room?.currentPlayerIndex === 'number' && Number.isFinite(room.currentPlayerIndex)
        ? room.currentPlayerIndex
        : 0,
    spinHistory: Array.isArray(room?.spinHistory) ? room.spinHistory : [],
    latestResult: room?.latestResult ?? null,
    segments: Array.isArray(room?.segments) && room.segments.length > 0 ? room.segments : buildWheelData(),
    spinCounter:
      typeof room?.spinCounter === 'number' && Number.isFinite(room.spinCounter) ? room.spinCounter : 0,
    activeSpin: room?.activeSpin ?? null,
  };
}

function toClientState(room) {
  return {
    roomId: room.roomId,
    players: room.players.map((player) => ({
      sessionId: player.sessionId,
      browserId: player.browserId,
      name: player.name,
    })),
    currentPlayerIndex: room.currentPlayerIndex,
    spinHistory: room.spinHistory,
    latestResult: room.latestResult,
    segments: room.segments,
    isSpinning: Boolean(room.activeSpin),
    activeSpin: room.activeSpin
      ? {
          spinId: room.activeSpin.spinId,
          spinnerSessionId: room.activeSpin.spinnerSessionId,
          winnerIndex: room.activeSpin.winnerIndex,
          extraTurns: room.activeSpin.extraTurns,
          spinDurationMs: room.activeSpin.spinDurationMs,
          startedAt: room.activeSpin.startedAt,
        }
      : null,
  };
}

function normalizeCurrentPlayerIndex(room) {
  if (room.players.length === 0) {
    room.currentPlayerIndex = 0;
    return;
  }

  room.currentPlayerIndex =
    ((room.currentPlayerIndex % room.players.length) + room.players.length) % room.players.length;
}

function materializeRoom(room, now) {
  const removedSessionIds = [];
  let changed = false;

  room.players = room.players.filter((player) => {
    if (!player || typeof player.sessionId !== 'string') {
      changed = true;
      return false;
    }

    const lastSeen = typeof player.lastSeen === 'number' ? player.lastSeen : 0;
    if (now - lastSeen > STALE_SESSION_MS) {
      removedSessionIds.push(player.sessionId);
      changed = true;
      return false;
    }

    return true;
  });

  if (room.activeSpin) {
    const spin = room.activeSpin;
    const spinEnded = now - spin.startedAt >= spin.spinDurationMs + 60;

    if (spinEnded) {
      const winnerIndex =
        ((spin.winnerIndex % room.segments.length) + room.segments.length) % room.segments.length;
      const selectedOption = room.segments[winnerIndex];
      const recordId = Number.isInteger(spin.spinId) ? spin.spinId : room.spinCounter + 1;

      room.spinCounter = Math.max(room.spinCounter, recordId);

      const newRecord = {
        id: recordId,
        player: spin.spinnerName,
        option: selectedOption,
        time: formatTime(now),
      };

      room.spinHistory.push(newRecord);
      room.spinHistory = room.spinHistory.slice(-MAX_HISTORY);
      room.latestResult = newRecord;
      room.activeSpin = null;

      if (room.players.length > 0) {
        const spinnerIndex = room.players.findIndex((player) => player.sessionId === spin.spinnerSessionId);
        if (spinnerIndex >= 0) {
          room.currentPlayerIndex = (spinnerIndex + 1) % room.players.length;
        }
      }

      changed = true;
    }
  }

  normalizeCurrentPlayerIndex(room);
  return { changed, removedSessionIds };
}

async function getRoom(roomId) {
  const serialized = await kvCommand('GET', roomKey(roomId));
  if (!serialized) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    return null;
  }

  return normalizeRoom(parsed, roomId);
}

async function saveRoom(room) {
  if (room.players.length === 0 && !room.activeSpin) {
    await kvCommand('DEL', roomKey(room.roomId));
    return;
  }

  await kvCommand('SET', roomKey(room.roomId), JSON.stringify(room), 'EX', ROOM_TTL_SECONDS);
}

async function getSessionRoomId(sessionId) {
  return kvCommand('GET', sessionKey(sessionId));
}

async function setSessionRoomId(sessionId, roomId) {
  await kvCommand('SET', sessionKey(sessionId), roomId, 'EX', SESSION_TTL_SECONDS);
}

async function deleteSessionRoomId(sessionId) {
  await kvCommand('DEL', sessionKey(sessionId));
}

async function cleanupSessionMappings(sessionIds) {
  await Promise.all(sessionIds.map((sessionId) => deleteSessionRoomId(sessionId)));
}

export async function joinRoom({ roomId, name, browserId }) {
  const cleanRoomId = sanitizeRoomId(roomId);
  const cleanName = sanitizeName(name);
  const cleanBrowserId = String(browserId ?? '').trim();

  if (!cleanBrowserId) {
    throw new HttpError(400, 'Browser id is required.');
  }
  if (!cleanName) {
    throw new HttpError(400, 'Name is required.');
  }

  return withRoomLock(cleanRoomId, async () => {
    const now = Date.now();
    const room = (await getRoom(cleanRoomId)) ?? createRoom(cleanRoomId);

    const { removedSessionIds } = materializeRoom(room, now);
    await cleanupSessionMappings(removedSessionIds);

    const nextSessionId = randomUUID();
    const existingPlayer = room.players.find((player) => player.browserId === cleanBrowserId);

    if (existingPlayer) {
      const previousSessionId = existingPlayer.sessionId;
      existingPlayer.sessionId = nextSessionId;
      existingPlayer.name = cleanName;
      existingPlayer.lastSeen = now;
      await deleteSessionRoomId(previousSessionId);
    } else {
      room.players.push({
        sessionId: nextSessionId,
        browserId: cleanBrowserId,
        name: cleanName,
        lastSeen: now,
      });
    }

    normalizeCurrentPlayerIndex(room);

    await setSessionRoomId(nextSessionId, cleanRoomId);
    await saveRoom(room);

    return {
      sessionId: nextSessionId,
      state: toClientState(room),
    };
  });
}

export async function leaveBySessionId(sessionId) {
  const cleanSessionId = String(sessionId ?? '').trim();
  if (!cleanSessionId) {
    return;
  }

  const roomId = await getSessionRoomId(cleanSessionId);
  if (!roomId) {
    return;
  }

  await withRoomLock(roomId, async () => {
    const room = await getRoom(roomId);

    await deleteSessionRoomId(cleanSessionId);

    if (!room) {
      return;
    }

    const now = Date.now();
    const { removedSessionIds } = materializeRoom(room, now);
    await cleanupSessionMappings(removedSessionIds);

    const playerIndex = room.players.findIndex((player) => player.sessionId === cleanSessionId);
    if (playerIndex >= 0) {
      room.players.splice(playerIndex, 1);

      if (playerIndex < room.currentPlayerIndex) {
        room.currentPlayerIndex -= 1;
      }
    }

    normalizeCurrentPlayerIndex(room);
    await saveRoom(room);
  });
}

export async function getState({ roomId, sessionId }) {
  const cleanRoomId = sanitizeRoomId(roomId);
  const cleanSessionId = String(sessionId ?? '').trim();

  if (!cleanSessionId) {
    throw new HttpError(400, 'Session id is required.');
  }

  return withRoomLock(cleanRoomId, async () => {
    const room = await getRoom(cleanRoomId);
    if (!room) {
      throw new HttpError(404, 'Room not found.');
    }

    const now = Date.now();
    const { changed, removedSessionIds } = materializeRoom(room, now);
    await cleanupSessionMappings(removedSessionIds);

    const player = room.players.find((item) => item.sessionId === cleanSessionId);
    if (!player) {
      if (changed) {
        await saveRoom(room);
      }
      throw new HttpError(403, 'Session not found in room.');
    }

    let shouldPersist = changed;

    if (now - player.lastSeen > 10_000) {
      player.lastSeen = now;
      shouldPersist = true;
    }

    await setSessionRoomId(cleanSessionId, cleanRoomId);

    if (shouldPersist) {
      await saveRoom(room);
    }

    return {
      state: toClientState(room),
    };
  });
}

export async function spin({ roomId, sessionId }) {
  const cleanRoomId = sanitizeRoomId(roomId);
  const cleanSessionId = String(sessionId ?? '').trim();

  if (!cleanSessionId) {
    throw new HttpError(400, 'Session id is required.');
  }

  return withRoomLock(cleanRoomId, async () => {
    const room = await getRoom(cleanRoomId);
    if (!room) {
      throw new HttpError(404, 'Room not found.');
    }

    const now = Date.now();
    const { changed, removedSessionIds } = materializeRoom(room, now);
    await cleanupSessionMappings(removedSessionIds);

    const player = room.players.find((item) => item.sessionId === cleanSessionId);
    if (!player) {
      if (changed) {
        await saveRoom(room);
      }
      throw new HttpError(403, 'Session not found in room.');
    }

    if (room.activeSpin) {
      if (changed) {
        await saveRoom(room);
      }
      throw new HttpError(409, 'A spin is already in progress.');
    }

    if (room.players.length === 0) {
      throw new HttpError(409, 'No players in the room.');
    }

    normalizeCurrentPlayerIndex(room);

    const currentPlayer = room.players[room.currentPlayerIndex];
    if (!currentPlayer || currentPlayer.sessionId !== cleanSessionId) {
      throw new HttpError(403, 'It is not your turn to spin.');
    }

    const winnerIndex = randomInt(room.segments.length);
    const extraTurns = EXTRA_TURNS_BASE + randomInt(EXTRA_TURNS_RANGE);
    const nextSpinId = room.spinCounter + 1;

    room.activeSpin = {
      spinId: nextSpinId,
      spinnerSessionId: cleanSessionId,
      spinnerName: currentPlayer.name,
      winnerIndex,
      extraTurns,
      spinDurationMs: SPIN_DURATION_MS,
      startedAt: now,
    };

    currentPlayer.lastSeen = now;

    await setSessionRoomId(cleanSessionId, cleanRoomId);
    await saveRoom(room);

    return {
      ok: true,
      state: toClientState(room),
    };
  });
}
