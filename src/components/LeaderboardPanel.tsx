import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Crown, Flame, LogIn, RefreshCw, Trophy } from 'lucide-react';
import type { AuthUser, LeaderboardResponse } from '../api/client';

interface LeaderboardPanelProps {
  data: LeaderboardResponse | null;
  loading: boolean;
  user: AuthUser | null;
  onRefresh: () => void;
  onOpenAuth: () => void;
}

const HERO_TAG: Record<string, string> = {
  classic: '健将',
  terracotta: '兵马俑',
  wukong: '悟空',
  ultraman: '奥特曼',
  ironman: '钢铁侠',
  michelle: '写实',
  soldier: '铁甲',
};

function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

export const LeaderboardPanel: React.FC<LeaderboardPanelProps> = ({
  data,
  loading,
  user,
  onRefresh,
  onOpenAuth,
}) => {
  const [mode, setMode] = useState<'best' | 'total'>('best');
  const [collapsed, setCollapsed] = useState(false);

  const bestList = data?.bestTop10 ?? [];
  const totalList = data?.totalTop10 ?? [];
  const activeList = mode === 'best' ? bestList : totalList;

  return (
    <div className="pointer-events-auto w-72 sm:w-80 rounded-3xl bg-slate-950/85 border border-amber-400/40 shadow-2xl overflow-hidden text-slate-100">
      {/* Header */}
      <div className="px-4 py-3 bg-gradient-to-r from-red-950/90 via-amber-950/60 to-slate-950 border-b border-amber-400/25 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trophy className="w-4 h-4 text-amber-300 shrink-0" />
          <div>
            <div className="text-xs font-black tracking-wide text-amber-200">长城天梯 Top 10</div>
            <div className="text-[10px] text-amber-100/70">不限时体感专属 · 共 {data?.totalPlayers ?? 0} 位侠客</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="p-1.5 rounded-lg hover:bg-white/10 text-amber-200/80 hover:text-amber-100 transition cursor-pointer"
            title="刷新榜单"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white transition cursor-pointer"
            title={collapsed ? '展开天梯榜' : '收起天梯榜'}
          >
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="p-3 space-y-2.5">
          {/* Best / Total Tabs */}
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-900 border border-white/10">
            <button
              type="button"
              onClick={() => setMode('best')}
              className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] font-extrabold transition cursor-pointer ${
                mode === 'best' ? 'bg-amber-400 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }`}
            >
              <Crown className="w-3 h-3" />
              单局巅峰
            </button>
            <button
              type="button"
              onClick={() => setMode('total')}
              className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] font-extrabold transition cursor-pointer ${
                mode === 'total' ? 'bg-teal-400 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }`}
            >
              <Flame className="w-3 h-3" />
              累计总分
            </button>
          </div>

          {/* Top 10 List */}
          <div className="max-h-60 overflow-y-auto space-y-1 pr-0.5">
            {activeList.length === 0 ? (
              <div className="py-7 text-center space-y-1">
                <div className="text-xs font-bold text-amber-200/90">虚位以待 · 尚无天梯纪录</div>
                <div className="text-[11px] text-slate-400">登录并用摄像头开启「不限时 ∞」争夺榜首！</div>
              </div>
            ) : (
              activeList.map((entry) => {
                const isMe = user && entry.userId === user.id;
                const medal =
                  entry.rank === 1
                    ? 'text-yellow-300'
                    : entry.rank === 2
                      ? 'text-slate-200'
                      : entry.rank === 3
                        ? 'text-amber-500'
                        : 'text-slate-400';
                const heroLabel = HERO_TAG[entry.heroId] ?? '侠客';
                const primaryScore = mode === 'best' ? entry.bestScore : entry.totalScore;
                const subText =
                  mode === 'best' && 'wallsCleared' in entry
                    ? `穿墙 ${entry.wallsCleared} · ${fmtDuration(entry.elapsedSec)} · ${heroLabel}${entry.playerCount === 2 ? ' · 双人' : ''}`
                    : `${entry.runCount} 局 · 最高 ${entry.bestScore}`;

                return (
                  <div
                    key={`${mode}-${entry.userId}`}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-xs ${
                      isMe
                        ? 'bg-teal-500/20 border-teal-400/60'
                        : entry.rank <= 3
                          ? 'bg-amber-500/10 border-amber-400/25'
                          : 'bg-white/5 border-white/5'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`w-5 text-center font-black tabular-nums ${medal}`}>
                        {entry.rank <= 3 ? ['🥇', '🥈', '🥉'][entry.rank - 1] : `#${entry.rank}`}
                      </span>
                      {entry.avatarUrl ? (
                        <img
                          src={entry.avatarUrl}
                          alt=""
                          className="w-5 h-5 rounded-full object-cover border border-white/20 shrink-0"
                        />
                      ) : (
                        <span className="w-5 h-5 rounded-full bg-amber-500/25 border border-amber-300/40 text-[10px] font-black text-amber-200 flex items-center justify-center shrink-0">
                          {entry.displayName.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="font-bold text-white truncate flex items-center gap-1">
                          <span className="truncate">{entry.displayName}</span>
                          {isMe && (
                            <span className="px-1 rounded bg-teal-400 text-slate-950 text-[9px] font-black shrink-0">
                              我
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">{subText}</div>
                      </div>
                    </div>
                    <div className="font-black font-mono tabular-nums text-amber-300 shrink-0">
                      {primaryScore.toLocaleString()}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* My Rank Footer */}
          <div className="pt-2 border-t border-white/10">
            {user ? (
              <div className="flex items-center justify-between text-[11px] px-1">
                <span className="text-slate-300 font-semibold truncate">
                  我的排名：
                  <strong className="text-amber-300">
                    {mode === 'best'
                      ? data?.me?.bestRank
                        ? `第 ${data.me.bestRank} 名`
                        : '暂未上榜'
                      : data?.me?.totalRank
                        ? `第 ${data.me.totalRank} 名`
                        : '暂未上榜'}
                  </strong>
                </span>
                <span className="font-mono font-bold text-teal-300">
                  {mode === 'best'
                    ? `最高 ${data?.me?.bestScore ?? 0}`
                    : `累计 ${data?.me?.totalScore ?? 0}`}
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-extrabold transition cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                登录参加不限时天梯挑战
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
