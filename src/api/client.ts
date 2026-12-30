export interface AuthUser {
  id: number;
  username: string;
  email: string;
  displayName: string;
  avatarUrl: string;
  provider: 'local' | 'google';
}

export interface BestLeaderboardEntry {
  rank: number;
  userId: number;
  displayName: string;
  avatarUrl: string;
  provider: string;
  bestScore: number;
  totalScore: number;
  runCount: number;
  wallsCleared: number;
  perfects: number;
  starsCaught: number;
  maxCombo: number;
  elapsedSec: number;
  heroId: string;
  playerCount?: number;
  achievedAt: number;
}

export interface TotalLeaderboardEntry {
  rank: number;
  userId: number;
  displayName: string;
  avatarUrl: string;
  provider: string;
  totalScore: number;
  bestScore: number;
  runCount: number;
  totalWalls: number;
  totalElapsedSec: number;
  heroId: string;
}

export interface MyRankSummary {
  bestRank: number | null;
  bestScore: number;
  totalRank: number | null;
  totalScore: number;
  runCount: number;
}

export interface LeaderboardResponse {
  bestTop10: BestLeaderboardEntry[];
  totalTop10: TotalLeaderboardEntry[];
  totalPlayers: number;
  me: MyRankSummary | null;
}

export interface RunSubmitPayload {
  controlMode: 'camera' | 'keyboard';
  duration: number;
  score: number;
  wallsCleared: number;
  wallsTotal: number;
  perfects: number;
  starsCaught: number;
  maxCombo: number;
  elapsedSec: number;
  calories: number;
  heroId: string;
  playerCount: 1 | 2;
}

export interface RunSubmitResponse {
  runId: number;
  isNewBest: boolean;
  prevBestScore: number;
  bestRank: number | null;
  bestScore: number;
  totalRank: number | null;
  totalScore: number;
  leaderboard: LeaderboardResponse;
}

const API_BASE = `${import.meta.env.BASE_URL}api`;

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await resp.json().catch(() => ({}))) as T & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

export function fetchMe(): Promise<{ user: AuthUser | null; googleClientId: string }> {
  return requestJson('/auth/me');
}

export function registerLocal(params: {
  username: string;
  displayName?: string;
  email?: string;
  password: string;
}): Promise<{ user: AuthUser }> {
  return requestJson('/auth/register', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export function loginLocal(params: { account: string; password: string }): Promise<{ user: AuthUser }> {
  return requestJson('/auth/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export function loginWithGoogle(credential: string): Promise<{ user: AuthUser }> {
  return requestJson('/auth/google', {
    method: 'POST',
    body: JSON.stringify({ credential }),
  });
}

export function logoutUser(): Promise<{ ok: boolean }> {
  return requestJson('/auth/logout', { method: 'POST', body: '{}' });
}

export function updateProfileName(displayName: string): Promise<{ user: AuthUser }> {
  return requestJson('/auth/profile', {
    method: 'POST',
    body: JSON.stringify({ displayName }),
  });
}

export function fetchLeaderboard(): Promise<LeaderboardResponse> {
  return requestJson('/leaderboard');
}

export function submitRankedRun(payload: RunSubmitPayload): Promise<RunSubmitResponse> {
  return requestJson('/runs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
