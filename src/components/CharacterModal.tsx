import React, { useRef, useState } from 'react';
import { Box, CheckCircle2, FlipHorizontal2, RotateCcw, Sparkles, Upload, X } from 'lucide-react';
import { BUILTIN_CHARACTER_PRESETS } from '../game/character/PoseAvatar';
import type { CharacterInfo, CharacterPresetId, PlayerCount } from '../types';

interface CharacterModalProps {
  open: boolean;
  playerCount: PlayerCount;
  p1Info: CharacterInfo;
  p2Info: CharacterInfo;
  onClose: () => void;
  onSelectPreset: (player: 1 | 2, presetId: CharacterPresetId) => Promise<void>;
  onUploadFile: (player: 1 | 2, file: File) => Promise<void>;
  onResetDefault: (player: 1 | 2) => Promise<void>;
  onFacingChange: (player: 1 | 2, rad: number) => void;
  onScaleChange: (player: 1 | 2, scale: number) => void;
}

const HERO_BADGE_STYLE: Record<string, string> = {
  classic: 'from-teal-500/30 to-emerald-600/20 border-teal-400/40',
  terracotta: 'from-amber-700/35 to-orange-900/25 border-amber-500/40',
  wukong: 'from-yellow-500/30 to-red-700/25 border-yellow-400/45',
  ultraman: 'from-slate-300/25 to-red-600/25 border-sky-300/45',
  ironman: 'from-red-600/35 to-amber-500/25 border-red-400/50',
};

export const CharacterModal: React.FC<CharacterModalProps> = ({
  open,
  playerCount,
  p1Info,
  p2Info,
  onClose,
  onSelectPreset,
  onUploadFile,
  onResetDefault,
  onFacingChange,
  onScaleChange,
}) => {
  const [selectedPlayer, setSelectedPlayer] = useState<1 | 2>(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const activePlayer: 1 | 2 = playerCount === 2 ? selectedPlayer : 1;
  const info = activePlayer === 1 ? p1Info : p2Info;

  const coreHeroes = BUILTIN_CHARACTER_PRESETS.filter((p) => p.category === 'hero');
  const realisticExtras = BUILTIN_CHARACTER_PRESETS.filter((p) => p.category === 'realistic');

  const handlePreset = async (presetId: CharacterPresetId) => {
    setError(null);
    setLoading(true);
    try {
      await onSelectPreset(activePlayer, presetId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '人物切换失败');
    } finally {
      setLoading(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.(glb|gltf)$/i.test(file.name)) {
      setError('请选择 .glb 或 .gltf 格式的 3D 模型文件（推荐 Mixamo / Blender 导出）。');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await onUploadFile(activePlayer, file);
    } catch (err) {
      setError(err instanceof Error ? err.message : '模型加载失败，请检查文件是否完整。');
    } finally {
      setLoading(false);
    }
  };

  const isFlipped = Math.abs(info.facingOffsetY) > 1.5;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl border border-amber-400/35 bg-slate-900/95 shadow-2xl text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-gradient-to-r from-red-950/70 via-slate-900 to-amber-950/50 sticky top-0 z-10 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300">
              <Box className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-amber-100">可选人物角色 · Character Select</h2>
              <p className="text-xs text-amber-200/75">
                默认使用原版体感健将（手臂最醒目），需要时可一键切换特色英雄或导入 `.glb`
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-white/10 text-slate-300 hover:text-white transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* P1 / P2 Switcher in 2P mode */}
          {playerCount === 2 && (
            <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-slate-950/80 border border-white/10">
              <button
                type="button"
                onClick={() => setSelectedPlayer(1)}
                className={`py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                  activePlayer === 1 ? 'bg-teal-600 text-white shadow' : 'text-slate-400 hover:text-white'
                }`}
              >
                P1 左侧玩家：{p1Info.name}
              </button>
              <button
                type="button"
                onClick={() => setSelectedPlayer(2)}
                className={`py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                  activePlayer === 2 ? 'bg-rose-600 text-white shadow' : 'text-slate-400 hover:text-white'
                }`}
              >
                P2 右侧玩家：{p2Info.name}
              </button>
            </div>
          )}

          {/* 5 Core Selectable Heroes */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-amber-200">
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              经典与特色人物（手臂粗壮高对比 · 实时绿/金磁吸发光）
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {coreHeroes.map((preset) => {
                const active = info.presetId === preset.id;
                const tint = HERO_BADGE_STYLE[preset.id] ?? 'from-slate-800 to-slate-900 border-white/10';
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={loading}
                    onClick={() => void handlePreset(preset.id)}
                    className={`rounded-2xl p-3.5 text-left border bg-gradient-to-br transition cursor-pointer ${tint} ${
                      active
                        ? 'ring-2 ring-amber-400 shadow-lg shadow-amber-900/40 scale-[1.01]'
                        : 'opacity-85 hover:opacity-100 hover:border-amber-300/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-sm font-black text-white">{preset.label}</span>
                      {active ? (
                        <CheckCircle2 className="w-4 h-4 text-amber-300 shrink-0" />
                      ) : preset.badge ? (
                        <span className="px-1.5 py-0.5 rounded bg-teal-400/25 text-[10px] font-bold text-teal-200">
                          {preset.badge}
                        </span>
                      ) : null}
                    </div>
                    <div className="text-[11px] text-slate-200/80 mt-1 leading-snug">{preset.subtitle}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Optional External / Realistic GLB Section */}
          <div className="space-y-2.5 pt-2 border-t border-white/10">
            <div className="text-xs font-bold text-slate-400">可选扩展：写实骨骼模型 / 自定义导入 `.glb`</div>
            <div className="grid grid-cols-2 gap-2.5">
              {realisticExtras.map((preset) => {
                const active = info.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={loading}
                    onClick={() => void handlePreset(preset.id)}
                    className={`rounded-xl p-2.5 text-left border transition cursor-pointer ${
                      active
                        ? 'border-amber-400 bg-amber-500/20'
                        : 'border-white/10 bg-slate-950/60 hover:border-white/30'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-100">{preset.label}</span>
                      {active && <CheckCircle2 className="w-3.5 h-3.5 text-amber-300" />}
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5">{preset.subtitle}</div>
                  </button>
                );
              })}
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleFile(e.dataTransfer.files?.[0]);
              }}
              onClick={() => fileRef.current?.click()}
              className={`rounded-2xl border-2 border-dashed p-4 text-center transition cursor-pointer ${
                dragOver
                  ? 'border-amber-400 bg-amber-500/10'
                  : 'border-white/15 hover:border-amber-400/50 bg-slate-950/40'
              }`}
            >
              <input
                ref={fileRef}
                type="file"
                accept=".glb,.gltf"
                className="hidden"
                onChange={(e) => {
                  void handleFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <div className="flex items-center justify-center gap-2 text-xs font-bold text-slate-200">
                <Upload className="w-4 h-4 text-amber-300" />
                {loading ? '正在加载 3D 模型...' : '拖拽或点击导入 Blender / Mixamo .glb 模型'}
              </div>
            </div>
          </div>

          {error && (
            <div className="rounded-xl bg-rose-950/70 border border-rose-500/40 px-4 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          {/* Scale & Facing */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => onFacingChange(activePlayer, isFlipped ? 0 : Math.PI)}
              className="flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-xs font-bold text-slate-100 transition cursor-pointer"
            >
              <FlipHorizontal2 className="w-4 h-4 text-amber-300" />
              朝向翻转 ({isFlipped ? '180°' : '0°'})
            </button>

            <div className="rounded-xl bg-white/5 border border-white/15 px-3.5 py-2 flex items-center gap-3">
              <span className="text-xs font-semibold text-slate-300 whitespace-nowrap">
                体型缩放 {info.scaleMultiplier.toFixed(2)}×
              </span>
              <input
                type="range"
                min={0.75}
                max={1.45}
                step={0.05}
                value={info.scaleMultiplier}
                onChange={(e) => onScaleChange(activePlayer, Number(e.target.value))}
                className="w-full accent-amber-400 cursor-pointer"
              />
            </div>
          </div>

          {/* Footer actions */}
          <div className="flex items-center justify-between pt-2 border-t border-white/10">
            <button
              type="button"
              disabled={loading}
              onClick={() => void onResetDefault(activePlayer)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-200 transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              恢复默认（原版健将）
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-red-600 hover:from-amber-400 hover:to-red-500 text-white text-xs font-extrabold shadow-lg transition cursor-pointer"
            >
              确定并返回
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
