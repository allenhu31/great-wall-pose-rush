import React from 'react';
import { Camera, Keyboard, Lock, ShieldAlert, Sparkles, Users } from 'lucide-react';
import type { FramingAdvice, GamePhase, PlayerCount, PoseTelemetry } from '../types';

interface CameraOverlayProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  phase: GamePhase;
  playerCount: PlayerCount;
  telemetry: PoseTelemetry;
  cameraError: string | null;
  cameraReady: boolean;
  onForceStart: () => void;
  onSwitchKeyboard: () => void;
  onCancel: () => void;
}

const ADVICE_TEXT: Record<Exclude<FramingAdvice, null>, string> = {
  head: '请站入镜头内，露出头部与双肩',
  back: '离镜头太近了，请后退半步',
  closer: '离镜头有点远，请靠近半步',
  up: '头顶快出画了，请稍微后退或调高镜头',
  down: '站位偏低，请稍微站直或调低镜头',
  left: '请向屏幕左侧移动一点',
  right: '请向屏幕右侧移动一点',
  hands: '请让双手自然露出画面内',
  lower: '请先放下双手自然站立',
};

function adviceLabel(advice: FramingAdvice, calibrated: boolean): string {
  if (calibrated) return '已就位 · 保持放松';
  if (!advice) return '站姿很棒！保持 1 秒自动锁定...';
  return ADVICE_TEXT[advice];
}

export const CameraOverlay: React.FC<CameraOverlayProps> = ({
  videoRef,
  canvasRef,
  phase,
  playerCount,
  telemetry,
  cameraError,
  cameraReady,
  onForceStart,
  onSwitchKeyboard,
  onCancel,
}) => {
  const isCalibrating = phase === 'calibrating';
  const isDual = playerCount === 2;

  return (
    <div
      className={
        isCalibrating
          ? 'fixed inset-0 z-40 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4'
          : isDual
            ? 'fixed bottom-3 left-1/2 -translate-x-1/2 z-30 w-64 sm:w-80 pointer-events-none'
            : 'fixed bottom-4 right-4 z-30 w-52 sm:w-64 pointer-events-none'
      }
    >
      <div
        className={
          isCalibrating
            ? 'w-full max-w-3xl rounded-3xl border border-amber-400/35 bg-slate-900/90 shadow-2xl overflow-hidden'
            : 'rounded-2xl border-2 border-amber-300/60 bg-slate-950/80 shadow-xl overflow-hidden'
        }
      >
        {isCalibrating && (
          <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-gradient-to-r from-red-950/80 via-slate-900 to-amber-950/50">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300">
                {isDual ? <Users className="w-5 h-5" /> : <Camera className="w-5 h-5" />}
              </div>
              <div>
                <h2 className="text-lg font-extrabold tracking-wide text-amber-100">
                  {isDual ? '双人同屏体感校准 (P1 左 · P2 右)' : '长城穿墙秀 · 摄像头校准'}
                </h2>
                <p className="text-xs text-amber-200/75">
                  33 点全身自适应识别（半身/全身均自动兼容），站稳 1 秒自动开局
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer"
            >
              返回大厅
            </button>
          </div>
        )}

        <div className="relative aspect-[4/3] w-full bg-slate-950 overflow-hidden">
          <video
            ref={videoRef}
            muted
            playsInline
            className="w-full h-full object-cover scale-x-[-1]"
          />
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full object-cover scale-x-[-1] pointer-events-none"
          />

          {/* Loading or Error state */}
          {!cameraReady && !cameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/80 text-amber-100 gap-2">
              <div className="w-8 h-8 rounded-full border-2 border-amber-400 border-t-transparent animate-spin" />
              <span className="text-sm font-medium">正在加载 MediaPipe 姿态引擎...</span>
            </div>
          )}

          {cameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/90 p-5 text-center gap-3">
              <Camera className="w-8 h-8 text-rose-400" />
              <p className="text-sm font-semibold text-rose-200 max-w-md">{cameraError}</p>
              <button
                type="button"
                onClick={onSwitchKeyboard}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition cursor-pointer"
              >
                改用键盘快速试玩
              </button>
            </div>
          )}

          {/* Player Lock Status Pill (1P top banner in PiP) */}
          {!isDual && !isCalibrating && cameraReady && telemetry.lockStatus.locked && (
            <div className="absolute top-1.5 inset-x-2 flex items-center justify-between gap-1 pointer-events-none">
              {telemetry.lockStatus.statusText === 'hijack-blocked' ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-600/92 border border-rose-200/70 text-white text-[10px] font-extrabold shadow animate-pulse">
                  <ShieldAlert className="w-3 h-3 shrink-0" />
                  已拦截他人 · 等待本人返回
                </span>
              ) : telemetry.lockStatus.statusText === 'waiting' ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/90 border border-amber-200/70 text-slate-950 text-[10px] font-extrabold shadow">
                  <Lock className="w-3 h-3 shrink-0" />
                  等待已锁定玩家返回...
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950/75 border border-emerald-400/50 text-emerald-200 text-[10px] font-bold shadow">
                  <Lock className="w-2.5 h-2.5 shrink-0 text-emerald-400" />
                  已锁定本人
                  {telemetry.lockStatus.bystanderCount > 0 && (
                    <span className="text-rose-300 ml-0.5">· 已忽略{telemetry.lockStatus.bystanderCount}人</span>
                  )}
                </span>
              )}
            </div>
          )}

          {/* Dual mode top badges */}
          {isDual && cameraReady && (
            <div className="absolute top-2 inset-x-2 flex justify-between pointer-events-none">
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                  telemetry.p1.matched || telemetry.p1.calibrated
                    ? 'bg-emerald-500/85 border-emerald-200 text-white'
                    : 'bg-slate-900/80 border-teal-400/50 text-teal-200'
                }`}
              >
                P1 青玉 {telemetry.p1.matched ? '✓ 匹配' : ''}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                  telemetry.p2.matched || telemetry.p2.calibrated
                    ? 'bg-amber-500/90 border-amber-100 text-slate-950'
                    : 'bg-slate-900/80 border-rose-400/50 text-rose-200'
                }`}
              >
                P2 朱红 {telemetry.p2.matched ? '✓ 匹配' : ''}
              </span>
            </div>
          )}

          {/* Compact PiP Telemetry Bar */}
          {!isCalibrating && cameraReady && (
            <div className="absolute bottom-1.5 inset-x-2 flex items-center justify-between gap-1 text-[10px] font-semibold">
              <span className="px-2 py-0.5 rounded-full bg-slate-950/80 text-amber-200/95 border border-white/10">
                {telemetry.fps} FPS · {Math.round(telemetry.latencyMs)}ms ·{' '}
                {telemetry.modelTier === 'full' ? 'Full' : 'Lite'}
              </span>
              {!isDual && (
                <span
                  className={`px-2 py-0.5 rounded-full font-bold shadow ${
                    telemetry.p1.matched
                      ? 'bg-emerald-500 text-white animate-pulse'
                      : telemetry.p1.fullBody
                        ? 'bg-teal-600/85 text-white border border-teal-300/40'
                        : 'bg-slate-950/80 text-sky-200 border border-white/10'
                  }`}
                >
                  {telemetry.p1.matched
                    ? '姿态锁定!'
                    : telemetry.p1.fullBody
                      ? `全身 ${telemetry.p1.trackedJoints}/33`
                      : `半身 ${telemetry.p1.trackedJoints}/33`}
                </span>
              )}
            </div>
          )}

          {/* Pause hold progress indicator */}
          {!isCalibrating && telemetry.pauseHoldProgress > 0.05 && (
            <div className="absolute inset-0 bg-slate-950/55 flex flex-col items-center justify-center gap-1.5">
              <span className="text-xs font-bold text-amber-200">双手头顶交叉 · 暂停中</span>
              <div className="w-28 h-2 rounded-full bg-white/20 overflow-hidden">
                <div
                  className="h-full bg-amber-400 transition-all duration-75"
                  style={{ width: `${Math.round(telemetry.pauseHoldProgress * 100)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Calibration Footer */}
        {isCalibrating && (
          <div className="p-5 space-y-4 bg-slate-900/95">
            {!isDual ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-bold text-amber-100">
                    {adviceLabel(telemetry.p1.advice, telemetry.p1.calibrated)}
                  </span>
                  <span className="text-xs font-mono text-emerald-300">
                    {Math.round(telemetry.p1.calibrationProgress * 100)}%
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden border border-white/10">
                  <div
                    className="h-full bg-gradient-to-r from-teal-400 to-emerald-400 transition-all duration-100"
                    style={{ width: `${Math.round(telemetry.p1.calibrationProgress * 100)}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5 rounded-xl bg-teal-950/40 border border-teal-500/30 p-3">
                  <div className="flex items-center justify-between text-xs font-bold text-teal-200">
                    <span>P1 青玉侠客 (左半屏)</span>
                    <span>{Math.round(telemetry.p1.calibrationProgress * 100)}%</span>
                  </div>
                  <p className="text-xs text-slate-200 truncate">
                    {adviceLabel(telemetry.p1.advice, telemetry.p1.calibrated)}
                  </p>
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-teal-400 transition-all duration-100"
                      style={{ width: `${Math.round(telemetry.p1.calibrationProgress * 100)}%` }}
                    />
                  </div>
                </div>

                <div className="space-y-1.5 rounded-xl bg-rose-950/40 border border-rose-500/30 p-3">
                  <div className="flex items-center justify-between text-xs font-bold text-amber-200">
                    <span>P2 朱红侠客 (右半屏)</span>
                    <span>{Math.round(telemetry.p2.calibrationProgress * 100)}%</span>
                  </div>
                  <p className="text-xs text-slate-200 truncate">
                    {adviceLabel(telemetry.p2.advice, telemetry.p2.calibrated)}
                  </p>
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-amber-400 transition-all duration-100"
                      style={{ width: `${Math.round(telemetry.p2.calibrationProgress * 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-xs text-slate-400">
                引擎：<span className="text-amber-300 font-semibold">{telemetry.modelTier === 'full' ? 'Full 高精度33点' : 'Lite 轻量省电'}</span> ·{' '}
                <span className="text-slate-300">{telemetry.backend}</span> · {telemetry.fps} FPS ·{' '}
                <span className="text-emerald-300">{telemetry.p1.trackedJoints}/33 点</span>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={onSwitchKeyboard}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-slate-200 text-xs font-semibold transition cursor-pointer"
                >
                  <Keyboard className="w-3.5 h-3.5" />
                  改用键盘试玩
                </button>
                <button
                  type="button"
                  onClick={onForceStart}
                  disabled={!cameraReady}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-red-600 hover:from-amber-400 hover:to-red-500 disabled:opacity-40 text-white text-xs font-extrabold shadow-lg transition cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  以当前姿态立即开始
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
