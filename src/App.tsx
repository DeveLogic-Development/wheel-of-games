import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';

type WheelOption = 'Repo' | 'RepoMods' | 'Phasmophobia';
type Screen = 'start' | 'game';

type Player = {
  sessionId: string;
  browserId: string;
  name: string;
};

type SpinRecord = {
  id: number;
  player: string;
  option: WheelOption;
  time: string;
};

type ActiveSpin = {
  spinId: number;
  spinnerSessionId: string;
  winnerIndex: number;
  extraTurns: number;
  spinDurationMs: number;
  startedAt: number;
};

type RoomState = {
  roomId: string;
  players: Player[];
  currentPlayerIndex: number;
  spinHistory: SpinRecord[];
  latestResult: SpinRecord | null;
  segments: WheelOption[];
  isSpinning: boolean;
  activeSpin: ActiveSpin | null;
};

type JoinResponse = {
  sessionId: string;
  state: RoomState;
};

type StateResponse = {
  state: RoomState;
};

type ApiError = {
  message: string;
};

const BASE_OPTIONS: WheelOption[] = ['Repo', 'RepoMods', 'Phasmophobia'];
const WHEEL_SIZE = 700;
const CENTER = WHEEL_SIZE / 2;
const OUTER_RADIUS = 330;
const LABEL_RADIUS = 250;
const DEFAULT_ROOM = 'main-room';
const POLL_INTERVAL_MS = 1500;
const BROWSER_ID_KEY = 'wheel_of_games_browser_id';

const RAW_API_BASE_URL = import.meta.env.VITE_API_URL?.trim() ?? '';
const API_BASE_URL = RAW_API_BASE_URL.replace(/\/$/, '');

const PALETTE: Record<WheelOption, [string, string]> = {
  Repo: ['#22d3ee', '#06b6d4'],
  RepoMods: ['#f59e0b', '#d97706'],
  Phasmophobia: ['#34d399', '#10b981'],
};

function apiUrl(path: string): string {
  if (!API_BASE_URL) {
    return path;
  }
  return `${API_BASE_URL}${path}`;
}

function getOrCreateBrowserId(): string {
  const existing = window.localStorage.getItem(BROWSER_ID_KEY);
  if (existing) {
    return existing;
  }

  const created = crypto.randomUUID();
  window.localStorage.setItem(BROWSER_ID_KEY, created);
  return created;
}

function normalizeAngle(angle: number): number {
  return ((angle % 360) + 360) % 360;
}

function sanitizeRoomId(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-_]/g, '');

  return normalized || DEFAULT_ROOM;
}

function polarToCartesian(cx: number, cy: number, radius: number, angleDegrees: number) {
  const radians = (Math.PI / 180) * angleDegrees;
  return {
    x: cx + radius * Math.cos(radians),
    y: cy + radius * Math.sin(radians),
  };
}

function arcPath(startAngle: number, endAngle: number): string {
  const start = polarToCartesian(CENTER, CENTER, OUTER_RADIUS, startAngle);
  const end = polarToCartesian(CENTER, CENTER, OUTER_RADIUS, endAngle);
  const largeArcFlag = endAngle - startAngle > 180 ? 1 : 0;

  return [
    `M ${CENTER} ${CENTER}`,
    `L ${start.x} ${start.y}`,
    `A ${OUTER_RADIUS} ${OUTER_RADIUS} 0 ${largeArcFlag} 1 ${end.x} ${end.y}`,
    'Z',
  ].join(' ');
}

async function parseJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export default function App() {
  const [screen, setScreen] = useState<Screen>('start');
  const [nameInput, setNameInput] = useState('');
  const [roomInput, setRoomInput] = useState(DEFAULT_ROOM);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<'disconnected' | 'connecting' | 'connected'>(
    'disconnected'
  );

  const [rotation, setRotation] = useState(0);
  const [isAnimatingSpin, setIsAnimatingSpin] = useState(false);
  const [spinTransitionMs, setSpinTransitionMs] = useState(5600);

  const browserIdRef = useRef<string>(getOrCreateBrowserId());
  const animationTimeoutRef = useRef<number | null>(null);
  const rotationRef = useRef(0);
  const sessionIdRef = useRef<string | null>(null);
  const roomStateRef = useRef<RoomState | null>(null);
  const lastAnimatedSpinIdRef = useRef<number | null>(null);

  useEffect(() => {
    rotationRef.current = rotation;
  }, [rotation]);

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    roomStateRef.current = roomState;
  }, [roomState]);

  const clearAnimationTimer = () => {
    if (animationTimeoutRef.current) {
      window.clearTimeout(animationTimeoutRef.current);
      animationTimeoutRef.current = null;
    }
  };

  const resetClientSession = () => {
    clearAnimationTimer();
    lastAnimatedSpinIdRef.current = null;
    setSessionId(null);
    setRoomState(null);
    setScreen('start');
    setConnectionStatus('disconnected');
    setJoinError(null);
    setIsAnimatingSpin(false);
    setRotation(0);
    setSpinTransitionMs(5600);
  };

  const notifyLeave = (activeSessionId: string) => {
    void fetch(apiUrl('/api/leave'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sessionId: activeSessionId }),
      keepalive: true,
    }).catch(() => undefined);
  };

  const leaveSession = () => {
    const activeSessionId = sessionIdRef.current;
    if (activeSessionId) {
      notifyLeave(activeSessionId);
    }
    resetClientSession();
  };

  const joinRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const cleanName = nameInput.trim().replace(/\s+/g, ' ').slice(0, 32);
    const cleanRoomId = sanitizeRoomId(roomInput);

    if (!cleanName) {
      setJoinError('Please enter your name.');
      return;
    }

    setJoinError(null);
    setConnectionStatus('connecting');

    const response = await fetch(apiUrl('/api/join'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: cleanName,
        roomId: cleanRoomId,
        browserId: browserIdRef.current,
      }),
    }).catch(() => null);

    if (!response) {
      setConnectionStatus('disconnected');
      setJoinError('Cannot reach the game API. Check your Vercel deployment.');
      return;
    }

    if (!response.ok) {
      const apiError = await parseJson<ApiError>(response);
      setConnectionStatus('disconnected');
      setJoinError(apiError?.message ?? 'Unable to join the room.');
      return;
    }

    const joined = await parseJson<JoinResponse>(response);
    if (!joined) {
      setConnectionStatus('disconnected');
      setJoinError('Unexpected server response.');
      return;
    }

    setNameInput(cleanName);
    setRoomInput(cleanRoomId);
    setSessionId(joined.sessionId);
    setRoomState(joined.state);
    setScreen('game');
    setConnectionStatus('connected');
    setJoinError(null);
  };

  const requestSpin = async () => {
    const activeSessionId = sessionIdRef.current;
    const activeRoomId = roomStateRef.current?.roomId;

    if (!activeSessionId || !activeRoomId) {
      return;
    }

    const response = await fetch(apiUrl('/api/spin'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        roomId: activeRoomId,
        sessionId: activeSessionId,
      }),
    }).catch(() => null);

    if (!response) {
      setJoinError('Failed to send spin request.');
      setConnectionStatus('disconnected');
      return;
    }

    if (!response.ok) {
      const apiError = await parseJson<ApiError>(response);
      setJoinError(apiError?.message ?? 'Spin request failed.');
      return;
    }

    setJoinError(null);
  };

  useEffect(() => {
    const activeSessionId = sessionId;
    const activeRoomId = roomState?.roomId;

    if (!activeSessionId || !activeRoomId) {
      return;
    }

    let disposed = false;

    const pollState = async () => {
      const response = await fetch(
        apiUrl(
          `/api/state?roomId=${encodeURIComponent(activeRoomId)}&sessionId=${encodeURIComponent(activeSessionId)}`
        )
      ).catch(() => null);

      if (disposed) {
        return;
      }

      if (!response) {
        setConnectionStatus('disconnected');
        return;
      }

      if (!response.ok) {
        const apiError = await parseJson<ApiError>(response);

        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setJoinError(apiError?.message ?? 'Session ended. Please rejoin.');
          resetClientSession();
          return;
        }

        setConnectionStatus('disconnected');
        return;
      }

      const payload = await parseJson<StateResponse>(response);
      if (!payload) {
        setConnectionStatus('disconnected');
        return;
      }

      setRoomState(payload.state);
      setConnectionStatus('connected');
    };

    void pollState();
    const intervalId = window.setInterval(() => {
      void pollState();
    }, POLL_INTERVAL_MS);

    return () => {
      disposed = true;
      window.clearInterval(intervalId);
    };
  }, [sessionId, roomState?.roomId]);

  useEffect(() => {
    const activeSpin = roomState?.activeSpin;
    const segments = roomState?.segments;

    if (!activeSpin || !segments || segments.length === 0) {
      return;
    }

    if (lastAnimatedSpinIdRef.current === activeSpin.spinId) {
      return;
    }

    lastAnimatedSpinIdRef.current = activeSpin.spinId;

    const segmentAngle = 360 / segments.length;
    const targetAngle = normalizeAngle(-(activeSpin.winnerIndex * segmentAngle + segmentAngle / 2));
    const currentAngle = normalizeAngle(rotationRef.current);
    const delta = normalizeAngle(targetAngle - currentAngle);
    const nextRotation = rotationRef.current + activeSpin.extraTurns * 360 + delta;

    const elapsed = Date.now() - activeSpin.startedAt;
    const remaining = Math.max(450, activeSpin.spinDurationMs - elapsed);

    clearAnimationTimer();
    setSpinTransitionMs(remaining);
    setIsAnimatingSpin(true);
    setRotation(nextRotation);

    animationTimeoutRef.current = window.setTimeout(() => {
      setIsAnimatingSpin(false);
      animationTimeoutRef.current = null;
    }, remaining + 60);
  }, [roomState?.activeSpin, roomState?.segments]);

  useEffect(() => {
    const onBeforeUnload = () => {
      const activeSessionId = sessionIdRef.current;
      if (activeSessionId) {
        notifyLeave(activeSessionId);
      }
    };

    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      clearAnimationTimer();
    };
  }, []);

  const currentPlayer = roomState?.players[roomState.currentPlayerIndex] ?? null;
  const isMyTurn = Boolean(currentPlayer && sessionId && currentPlayer.sessionId === sessionId);

  const optionTotals = useMemo(() => {
    const totals: Record<WheelOption, number> = {
      Repo: 0,
      RepoMods: 0,
      Phasmophobia: 0,
    };

    for (const record of roomState?.spinHistory ?? []) {
      totals[record.option] += 1;
    }

    return totals;
  }, [roomState?.spinHistory]);

  const orderedHistory = useMemo(() => {
    return [...(roomState?.spinHistory ?? [])].reverse();
  }, [roomState?.spinHistory]);

  if (screen === 'start') {
    return (
      <main className="min-h-screen px-3 py-6 font-display text-slate-100 sm:px-8 sm:py-10">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 sm:gap-8">
          <section className="relative overflow-hidden rounded-[28px] border border-white/20 bg-slate-900/55 p-5 shadow-glow backdrop-blur sm:p-8">
            <div className="absolute -left-20 top-10 h-56 w-56 rounded-full bg-cyan-400/30 blur-3xl" />
            <div className="absolute -right-16 bottom-0 h-72 w-72 rounded-full bg-emerald-500/25 blur-3xl" />

            <div className="relative grid gap-6 sm:gap-8 lg:grid-cols-[1fr_340px] lg:items-start">
              <div>
                <p className="text-xs uppercase tracking-[0.28em] text-slate-300 sm:text-sm sm:tracking-[0.35em]">
                  Wheel of Games
                </p>
                <h1 className="mt-2 text-3xl font-bold leading-tight sm:mt-3 sm:text-5xl">Join the shared room</h1>
                <p className="mt-3 max-w-xl text-sm text-slate-200/90 sm:mt-4 sm:text-base">
                  One browser equals one player. Join a room from different browsers and spin together live.
                </p>

                <form onSubmit={joinRoom} className="mt-6 grid gap-3 sm:mt-8 sm:grid-cols-2">
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(event) => setNameInput(event.target.value)}
                    placeholder="Your name"
                    className="min-h-12 w-full rounded-full border border-white/20 bg-slate-800/50 px-5 py-3 text-base text-white placeholder:text-slate-400 focus:border-cyan-300/60 focus:outline-none sm:text-sm"
                  />
                  <input
                    type="text"
                    value={roomInput}
                    onChange={(event) => setRoomInput(event.target.value)}
                    placeholder="Room code"
                    className="min-h-12 w-full rounded-full border border-white/20 bg-slate-800/50 px-5 py-3 text-base text-white placeholder:text-slate-400 focus:border-cyan-300/60 focus:outline-none sm:text-sm"
                  />
                  <button
                    type="submit"
                    className="min-h-12 w-full rounded-full border border-cyan-200/30 bg-cyan-300/20 px-6 py-3 text-sm font-semibold uppercase tracking-[0.2em] text-cyan-50 transition hover:bg-cyan-300/35 sm:col-span-2"
                  >
                    Join Room
                  </button>
                </form>

                {joinError ? <p className="mt-4 text-sm text-rose-300">{joinError}</p> : null}
              </div>

              <div className="rounded-2xl border border-white/20 bg-slate-900/50 p-4 sm:p-5">
                <h2 className="text-lg font-semibold">How this works</h2>
                <ol className="mt-3 space-y-2 text-sm text-slate-200/90">
                  <li>1. Each browser joins with exactly one name.</li>
                  <li>2. Everyone uses the same room code.</li>
                  <li>3. Spins and results sync live for all players.</li>
                </ol>
                <p className="mt-4 text-xs text-slate-300">Default room: {DEFAULT_ROOM}</p>
              </div>
            </div>
          </section>
        </div>
      </main>
    );
  }

  const segments = roomState?.segments ?? [];
  const segmentAngle = segments.length > 0 ? 360 / segments.length : 0;

  return (
    <main className="min-h-screen px-3 py-6 font-display text-slate-100 sm:px-8 sm:py-10">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 sm:gap-6">
        <section className="relative overflow-hidden rounded-[28px] border border-white/20 bg-slate-900/55 p-5 shadow-glow backdrop-blur sm:p-8">
          <div className="absolute -left-20 top-10 h-56 w-56 rounded-full bg-cyan-400/30 blur-3xl" />
          <div className="absolute -right-20 bottom-0 h-72 w-72 rounded-full bg-amber-400/25 blur-3xl" />

          <div className="relative grid gap-6 sm:gap-8 lg:grid-cols-[1fr_360px] lg:items-center">
            <div className="order-2 lg:order-1">
              <p className="text-xs uppercase tracking-[0.28em] text-slate-300 sm:text-sm sm:tracking-[0.35em]">
                Live Multiplayer Session
              </p>
              <h1 className="mt-2 text-3xl font-bold leading-tight sm:mt-3 sm:text-5xl">
                Spin together across browsers
              </h1>

              <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-200 sm:mt-5 sm:text-sm">
                <span className="rounded-full border border-white/20 bg-slate-800/50 px-3 py-1">
                  Room: {roomState?.roomId}
                </span>
                <span className="rounded-full border border-white/20 bg-slate-800/50 px-3 py-1">
                  Connection: {connectionStatus}
                </span>
              </div>

              <div className="mt-4 flex gap-2 overflow-x-auto pb-1 sm:mt-5 sm:flex-wrap sm:overflow-visible sm:pb-0">
                {roomState?.players.map((player, index) => {
                  const isActive = index === roomState.currentPlayerIndex;
                  const isMe = player.sessionId === sessionId;

                  return (
                    <span
                      key={player.sessionId}
                      className={`shrink-0 rounded-full border px-4 py-2 text-sm ${
                        isActive
                          ? 'border-cyan-200/50 bg-cyan-300/25 text-cyan-50'
                          : 'border-white/20 bg-slate-800/50 text-slate-200'
                      }`}
                    >
                      {player.name}
                      {isMe ? ' (You)' : ''}
                    </span>
                  );
                })}
              </div>

              <p className="mt-4 text-slate-200/90">
                Current player: <span className="font-semibold text-cyan-200">{currentPlayer?.name ?? '-'}</span>
              </p>

              <div className="mt-6 grid gap-3 sm:mt-7 sm:flex sm:flex-wrap">
                <button
                  type="button"
                  onClick={requestSpin}
                  disabled={!isMyTurn || roomState?.isSpinning || connectionStatus !== 'connected'}
                  className="min-h-12 w-full rounded-full border border-cyan-200/30 bg-cyan-300/20 px-7 py-3 text-sm font-semibold uppercase tracking-[0.2em] text-cyan-50 transition hover:bg-cyan-300/35 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                >
                  {roomState?.isSpinning
                    ? 'Spinning...'
                    : isMyTurn
                      ? 'Spin Wheel'
                      : 'Wait for your turn'}
                </button>
                <button
                  type="button"
                  onClick={leaveSession}
                  className="min-h-12 w-full rounded-full border border-white/25 bg-slate-800/40 px-6 py-3 text-sm font-semibold uppercase tracking-[0.2em] text-slate-100 transition hover:bg-slate-700/60 sm:w-auto"
                >
                  Leave Room
                </button>
              </div>

              <div className="mt-4 rounded-2xl border border-white/20 bg-slate-800/40 px-4 py-3 text-sm leading-relaxed text-slate-100 sm:mt-5 sm:rounded-full sm:px-5">
                Last result:{' '}
                <span className="font-semibold text-white">
                  {roomState?.latestResult
                    ? `${roomState.latestResult.player} -> ${roomState.latestResult.option}`
                    : 'Waiting for first spin'}
                </span>
              </div>

              <div className="mt-4 flex flex-wrap gap-2 text-xs sm:text-sm">
                {BASE_OPTIONS.map((option) => (
                  <div
                    key={option}
                    className="rounded-full border border-white/20 bg-slate-800/40 px-3 py-1 text-slate-200"
                  >
                    {option}: <span className="font-semibold text-white">{optionTotals[option]}</span>
                  </div>
                ))}
              </div>

              {joinError ? <p className="mt-4 text-sm text-rose-300">{joinError}</p> : null}
            </div>

            <div className="order-1 relative mx-auto w-full max-w-[320px] sm:max-w-[360px] lg:order-2">
              <div className="pointer-events-none absolute left-1/2 top-0 z-10 h-0 w-0 -translate-x-1/2 border-l-[13px] border-r-[13px] border-t-[24px] border-l-transparent border-r-transparent border-t-white drop-shadow-[0_6px_12px_rgba(0,0,0,0.35)] sm:border-l-[16px] sm:border-r-[16px] sm:border-t-[30px]" />

              <svg
                viewBox={`0 0 ${WHEEL_SIZE} ${WHEEL_SIZE}`}
                className="aspect-square w-full select-none touch-none rounded-full border border-white/25 bg-slate-950/70 shadow-[0_24px_50px_rgba(2,6,23,0.55)]"
                role="img"
                aria-label="Game selection wheel"
              >
                <g
                  style={{
                    transformOrigin: '50% 50%',
                    transform: `rotate(${rotation}deg)`,
                    transition: isAnimatingSpin
                      ? `transform ${spinTransitionMs}ms cubic-bezier(0.08, 0.93, 0.17, 1)`
                      : 'none',
                  }}
                >
                  {segments.map((segment, index) => {
                    const startAngle = -90 + index * segmentAngle;
                    const endAngle = startAngle + segmentAngle;
                    const midAngle = (startAngle + endAngle) / 2;
                    const normalizedMidAngle = normalizeAngle(midAngle);
                    const radialTextRotation =
                      normalizedMidAngle > 90 && normalizedMidAngle < 270
                        ? midAngle + 180
                        : midAngle;
                    const labelPoint = polarToCartesian(CENTER, CENTER, LABEL_RADIUS, midAngle);
                    const [a, b] = PALETTE[segment];
                    const fill = index % 2 === 0 ? a : b;
                    const path = arcPath(startAngle, endAngle);

                    return (
                      <g key={`${segment}-${index}`}>
                        <path d={path} fill={fill} stroke="rgba(255,255,255,0.3)" strokeWidth={1} />
                        <text
                          x={labelPoint.x}
                          y={labelPoint.y}
                          fill="white"
                          fontSize="16"
                          fontWeight={700}
                          textAnchor="middle"
                          dominantBaseline="middle"
                          transform={`rotate(${radialTextRotation} ${labelPoint.x} ${labelPoint.y})`}
                        >
                          {segment}
                        </text>
                      </g>
                    );
                  })}
                </g>

                <circle
                  cx={CENTER}
                  cy={CENTER}
                  r={60}
                  fill="rgba(15,23,42,0.88)"
                  stroke="rgba(255,255,255,0.5)"
                  strokeWidth={4}
                />
                <text
                  x={CENTER}
                  y={CENTER}
                  fill="white"
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize="28"
                  fontWeight={800}
                  letterSpacing="2"
                >
                  SPIN
                </text>
              </svg>
            </div>
          </div>
        </section>

        <section className="rounded-[28px] border border-white/20 bg-slate-900/45 p-5 shadow-glow backdrop-blur sm:p-6">
          <h2 className="text-xl font-semibold">Spin History</h2>
          {orderedHistory.length === 0 ? (
            <p className="mt-3 text-sm text-slate-300">No spins yet. Start spinning to track results.</p>
          ) : (
            <>
              <div className="mt-4 grid gap-3 md:hidden">
                {orderedHistory.map((record) => (
                  <article
                    key={record.id}
                    className="rounded-2xl border border-white/15 bg-slate-900/40 px-4 py-3 text-sm"
                  >
                    <div className="flex items-center justify-between text-xs text-slate-300">
                      <span>Spin #{record.id}</span>
                      <span>{record.time}</span>
                    </div>
                    <p className="mt-2 text-base font-semibold text-white">{record.option}</p>
                    <p className="mt-1 text-sm text-slate-200">{record.player}</p>
                  </article>
                ))}
              </div>

              <div className="mt-4 hidden overflow-x-auto md:block">
                <table className="min-w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-white/15 text-slate-300">
                      <th className="px-3 py-2 font-medium">#</th>
                      <th className="px-3 py-2 font-medium">Player</th>
                      <th className="px-3 py-2 font-medium">Result</th>
                      <th className="px-3 py-2 font-medium">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orderedHistory.map((record) => (
                      <tr key={record.id} className="border-b border-white/10 text-slate-100">
                        <td className="px-3 py-2">{record.id}</td>
                        <td className="px-3 py-2">{record.player}</td>
                        <td className="px-3 py-2 font-semibold">{record.option}</td>
                        <td className="px-3 py-2 text-slate-300">{record.time}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
