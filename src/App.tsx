import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Award,
  Box,
  Camera,
  CheckCircle2,
  Crosshair,
  Flag,
  Flame,
  GraduationCap,
  Infinity as InfinityIcon,
  Keyboard,
  Lock,
  LogIn,
  LogOut,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  Trophy,
  Unlock,
  User,
  Users,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  type AuthUser,
  type LeaderboardResponse,
  type RunSubmitResponse,
  fetchLeaderboard,
  fetchMe,
  logoutUser,
  submitRankedRun,
} from './api/client';
import { AuthModal } from './components/AuthModal';
import { CameraOverlay } from './components/CameraOverlay';
import { CharacterModal } from './components/CharacterModal';
import { LeaderboardPanel } from './components/LeaderboardPanel';
import { BGM_TRACKS, GreatWallBgmPlayer } from './game/audio';
import { PoseRushGame } from './game/PoseRushGame';
import {
  PauseHoldDetector,
  PoseFramingAdvisor,
  UpperBodyPoseExtractor,
  assignTwoPlayerPoses,
  createEmptyBodyInput,
  drawPoseOverlay,
} from './pose/poseInput';
import { PlayerIdentityLocker } from './pose/playerLock';
import { PoseTracker } from './pose/poseTracker';
import type {
  CharacterInfo,
  CharacterPresetId,
  ControlMode,
  GamePhase,
  GameStats,
  NormalizedLandmark,
  PlayerBodyInput,
  PlayerCount,
  PoseModelTier,
  PoseTelemetry,
} from './types';

const INITIAL_STATS: GameStats = {
  score: 0,
  wallsCleared: 0,
  wallsTotal: 0,
  perfects: 0,
  perfectStreak: 0,
  starsCaught: 0,
  airdropActive: false,
  airdropCaught: 0,
  combo: 0,
  maxCombo: 0,
  hits: 0,
  calories: 0,
  elapsed: 0,
  duration: 90,
  stageLabel: '长城晨光 · DAWN',
  currentPoseName: '准备接招',
  currentPoseEn: 'GET READY',
  holdProgress: 0,
  verdict: { body: false, arms: [false, false], all: false },
  callout: null,
  tutorialIndex: 0,
  tutorialTotal: 24,
  tutorialHint: '',
  tutorialCompleted: false,
};

const INITIAL_TELEMETRY: PoseTelemetry = {
  p1: { calibrated: false, calibrationProgress: 0, advice: 'head', matched: false, trackedJoints: 0, fullBody: false },
  p2: { calibrated: false, calibrationProgress: 0, advice: 'head', matched: false, trackedJoints: 0, fullBody: false },
  pauseHoldProgress: 0,
  fps: 0,
  latencyMs: 0,
  backend: 'none',
  modelTier: 'full',
  lockStatus: { locked: false, present: false, bystanderCount: 0, statusText: 'unlocked' },
};

const DEFAULT_CHAR = (playerId: 1 | 2): CharacterInfo => ({
  id: `hero-classic-p${playerId}`,
  presetId: 'classic',
  name: playerId === 1 ? '原版体感健将 (P1)' : '原版体感健将 (P2)',
  isCustomGltf: false,
  hasHumanoidRig: true,
  detectedBones: ['Head', 'Torso', 'LeftArm', 'LeftForeArm', 'RightArm', 'RightForeArm', 'Legs'],
  facingOffsetY: 0,
  scaleMultiplier: 1,
});

function formatTime(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

export default function App() {
  const p1ContainerRef = useRef<HTMLDivElement | null>(null);
  const p2ContainerRef = useRef<HTMLDivElement | null>(null);
  const p1GameRef = useRef<PoseRushGame | null>(null);
  const p2GameRef = useRef<PoseRushGame | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const trackerRef = useRef<PoseTracker | null>(null);
  const bgmRef = useRef<GreatWallBgmPlayer | null>(null);

  const p1ExtractorRef = useRef(new UpperBodyPoseExtractor());
  const p2ExtractorRef = useRef(new UpperBodyPoseExtractor());
  const p1LockerRef = useRef(new PlayerIdentityLocker());
  const p1AdvisorRef = useRef(new PoseFramingAdvisor('full'));
  const p2AdvisorRef = useRef(new PoseFramingAdvisor('right'));
  const pauseDetectorRef = useRef(new PauseHoldDetector());

  const p1InputRef = useRef<PlayerBodyInput>(createEmptyBodyInput());
  const p2InputRef = useRef<PlayerBodyInput>(createEmptyBodyInput());
  const latestPosesRef = useRef<[NormalizedLandmark[] | null, NormalizedLandmark[] | null]>([null, null]);
  const latestRawPosesRef = useRef<NormalizedLandmark[][]>([]);

  const [playerCount, setPlayerCount] = useState<PlayerCount>(1);
  const [duration, setDuration] = useState<number>(90);
  const [phase, setPhase] = useState<GamePhase>('lobby');
  const [controlMode, setControlMode] = useState<ControlMode>('camera');
  const [countdownNum, setCountdownNum] = useState<number>(3);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [turboMode, setTurboMode] = useState<boolean>(() => {
    if (typeof navigator === 'undefined') return false;
    return /macintosh|mac os x/i.test(navigator.userAgent);
  });
  const [poseModelTier, setPoseModelTier] = useState<PoseModelTier>(() => {
    if (typeof navigator === 'undefined') return 'full';
    return /macintosh|mac os x/i.test(navigator.userAgent) ? 'lite' : 'full';
  });
  const [playerLockEnabled, setPlayerLockEnabled] = useState<boolean>(true);
  const [bgmIndex, setBgmIndex] = useState<number>(0);

  const [p1Stats, setP1Stats] = useState<GameStats>(INITIAL_STATS);
  const [p2Stats, setP2Stats] = useState<GameStats>(INITIAL_STATS);
  const [p1Char, setP1Char] = useState<CharacterInfo>(() => DEFAULT_CHAR(1));
  const [p2Char, setP2Char] = useState<CharacterInfo>(() => DEFAULT_CHAR(2));
  const [charModalOpen, setCharModalOpen] = useState(false);

  // Auth & Ranked Leaderboard state
  const [user, setUser] = useState<AuthUser | null>(null);
  const [googleClientId, setGoogleClientId] = useState<string>('');
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authReason, setAuthReason] = useState<string | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardResponse | null>(null);
  const [lbLoading, setLbLoading] = useState(false);
  const [rankSubmitResult, setRankSubmitResult] = useState<RunSubmitResponse | null>(null);
  const [rankSubmitNote, setRankSubmitNote] = useState<string | null>(null);
  const [rankSubmitWinnerLabel, setRankSubmitWinnerLabel] = useState<string | null>(null);
  const [tutorialDone, setTutorialDone] = useState<boolean>(() => {
    try {
      return localStorage.getItem('gw_tutorial_done') === '1';
    } catch {
      return false;
    }
  });
  const pendingCameraAfterAuthRef = useRef(false);
  const pendingTutorialAfterCalibRef = useRef(false);

  const [telemetry, setTelemetry] = useState<PoseTelemetry>(INITIAL_TELEMETRY);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Refs for fresh state inside callbacks/RAF
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const playerCountRef = useRef(playerCount);
  playerCountRef.current = playerCount;
  const controlModeRef = useRef(controlMode);
  controlModeRef.current = controlMode;
  const playerLockEnabledRef = useRef(playerLockEnabled);
  playerLockEnabledRef.current = playerLockEnabled;
  const p1VerdictAllRef = useRef(false);
  const p2VerdictAllRef = useRef(false);
  const lastTelemetryPushRef = useRef(0);
  const lastOverlayDrawRef = useRef(0);
  const endedFlagsRef = useRef<[boolean, boolean]>([false, false]);

  const syncAllAudioMute = useCallback((nextMuted: boolean) => {
    p1GameRef.current?.audio.setMuted(nextMuted);
    p2GameRef.current?.audio.setMuted(true); // P2 stays muted so audio doesn't double-echo in 2P!
    bgmRef.current?.setMuted(nextMuted);
  }, []);

  // Initialize shared randomized-start round-robin BGM player
  useEffect(() => {
    const bgm = new GreatWallBgmPlayer((idx) => setBgmIndex(idx));
    bgmRef.current = bgm;
    setBgmIndex(bgm.getCurrentIndex());
    return () => {
      bgm.dispose();
      bgmRef.current = null;
    };
  }, []);

  // Mount P1 Game once
  useEffect(() => {
    const el = p1ContainerRef.current;
    if (!el) return;
    const game = new PoseRushGame(
      el,
      {
        onStats: (s) => {
          p1VerdictAllRef.current = s.verdict.all;
          setP1Stats(s);
        },
        onCharacterChange: (info) => setP1Char(info),
        onRoundEnd: (s) => {
          setP1Stats(s);
          endedFlagsRef.current[0] = true;
          if (playerCountRef.current === 1 || endedFlagsRef.current[1]) {
            setPhase('ended');
          }
        },
      },
      { playerId: 1, maxPixelRatio: 1.4 },
    );
    p1GameRef.current = game;
    return () => {
      game.dispose();
      p1GameRef.current = null;
    };
  }, []);

  // Dynamically mount/unmount P2 Game when playerCount === 2
  useEffect(() => {
    if (playerCount !== 2) {
      p2GameRef.current?.dispose();
      p2GameRef.current = null;
      return;
    }
    const el = p2ContainerRef.current;
    if (!el) return;
    const game = new PoseRushGame(
      el,
      {
        onStats: (s) => {
          p2VerdictAllRef.current = s.verdict.all;
          setP2Stats(s);
        },
        onCharacterChange: (info) => setP2Char(info),
        onRoundEnd: (s) => {
          setP2Stats(s);
          endedFlagsRef.current[1] = true;
          if (endedFlagsRef.current[0]) {
            setPhase('ended');
          }
        },
      },
      { playerId: 2, maxPixelRatio: 1.25 },
    );
    game.audio.setMuted(true); // P1 carries shared soundtrack & cues
    game.setDuration(duration);
    p2GameRef.current = game;
    return () => {
      game.dispose();
      p2GameRef.current = null;
    };
  }, [playerCount, duration]);

  // Sync turbo performance mode into active game instances
  useEffect(() => {
    p1GameRef.current?.setPerformanceMode(turboMode);
    p2GameRef.current?.setPerformanceMode(turboMode);
  }, [turboMode, playerCount]);

  const refreshLeaderboard = useCallback(async () => {
    setLbLoading(true);
    try {
      const lb = await fetchLeaderboard();
      setLeaderboard(lb);
    } catch {
      // Offline / dev without API running: keep gracefully silent
    } finally {
      setLbLoading(false);
    }
  }, []);

  // Load auth session & Top 10 leaderboard on mount
  useEffect(() => {
    fetchMe()
      .then(({ user: u, googleClientId: cid }) => {
        setUser(u);
        setGoogleClientId(cid || '');
      })
      .catch(() => {});
    void refreshLeaderboard();
  }, [refreshLeaderboard]);

  // Silently pre-warm MediaPipe WASM + AI model in background 1.2s after opening Lobby
  // so clicking "开启摄像头" opens near-instantly!
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!trackerRef.current) {
        trackerRef.current = new PoseTracker();
      }
      trackerRef.current.initWorker(poseModelTier).catch(() => {});
    }, 1200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dynamically switch Full (33-point high precision) / Lite (power-saving) model tier in worker
  useEffect(() => {
    trackerRef.current?.setModelTier(poseModelTier);
  }, [poseModelTier]);

  // Keep MediaPipe numPoses synced with Player Lock (1P needs numPoses=2 so Zhang San can be seen even if Li Si stands in front!)
  useEffect(() => {
    const needed = playerCount === 2 ? 2 : playerLockEnabled ? 2 : 1;
    trackerRef.current?.setNumPoses(needed);
    if (!playerLockEnabled) {
      p1LockerRef.current.reset();
    }
  }, [playerLockEnabled, playerCount]);

  // Keep game durations & mute synced
  useEffect(() => {
    p1GameRef.current?.setDuration(duration);
    p2GameRef.current?.setDuration(duration);
  }, [duration]);

  useEffect(() => {
    syncAllAudioMute(muted);
  }, [muted, syncAllAudioMute]);

  // Persist tutorial completion badge once player finishes all 24 poses!
  useEffect(() => {
    if (phase === 'tutorial' && p1Stats.tutorialCompleted && !tutorialDone) {
      setTutorialDone(true);
      try {
        localStorage.setItem('gw_tutorial_done', '1');
      } catch {
        // ignore storage restrictions
      }
    }
  }, [phase, p1Stats.tutorialCompleted, tutorialDone]);

  // Sync phase into active game instances & BGM playback state
  useEffect(() => {
    p1GameRef.current?.setPhase(phase);
    p2GameRef.current?.setPhase(phase);
    const bgm = bgmRef.current;
    if (!bgm) return;
    if (phase === 'paused') {
      bgm.pause();
    } else if (phase === 'running' || phase === 'tutorial') {
      bgm.setDucked(phase === 'tutorial');
      bgm.resume();
    } else if (phase === 'ended') {
      bgm.setDucked(true);
    } else if (phase === 'lobby') {
      bgm.stop();
    }
  }, [phase]);

  // Stop webcam on unmount
  useEffect(() => {
    return () => {
      trackerRef.current?.dispose();
      trackerRef.current = null;
    };
  }, []);

  const stopCamera = useCallback(() => {
    trackerRef.current?.stop();
    setCameraReady(false);
    setCameraError(null);
    latestPosesRef.current = [null, null];
  }, []);

  const beginCountdown = useCallback(() => {
    const seed = Math.floor(Math.random() * 0x7fffffff) + 1;
    endedFlagsRef.current = [false, false];
    setRankSubmitResult(null);
    setRankSubmitNote(null);
    setRankSubmitWinnerLabel(null);
    p1GameRef.current?.setSeed(seed);
    p2GameRef.current?.setSeed(seed);
    p1GameRef.current?.setDuration(duration);
    p2GameRef.current?.setDuration(duration);
    p1GameRef.current?.audio.unlock();
    bgmRef.current?.startRandomRound();
    pauseDetectorRef.current.reset();
    setCountdownNum(3);
    setPhase('countdown');
  }, [duration]);

  // Countdown timer effect
  useEffect(() => {
    if (phase !== 'countdown') return;
    p1GameRef.current?.audio.playCountdown(false);
    const t1 = window.setTimeout(() => {
      setCountdownNum(2);
      p1GameRef.current?.audio.playCountdown(false);
    }, 850);
    const t2 = window.setTimeout(() => {
      setCountdownNum(1);
      p1GameRef.current?.audio.playCountdown(false);
    }, 1700);
    const t3 = window.setTimeout(() => {
      p1GameRef.current?.audio.playCountdown(true);
      setPhase('running');
    }, 2550);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [phase]);

  const launchCameraFlow = useCallback(async (forceSingle = false) => {
    const activeCount: PlayerCount = forceSingle ? 1 : playerCount;
    setControlMode('camera');
    setCameraError(null);
    setCameraReady(false);
    p1ExtractorRef.current.reset();
    p2ExtractorRef.current.reset();
    p1LockerRef.current.reset();
    p1AdvisorRef.current.setZone(activeCount === 2 ? 'left' : 'full');
    p1AdvisorRef.current.reset();
    p2AdvisorRef.current.setZone('right');
    p2AdvisorRef.current.reset();
    pauseDetectorRef.current.reset();
    setTelemetry(INITIAL_TELEMETRY);

    p1GameRef.current?.audio.unlock();
    bgmRef.current?.unlock();
    setPhase('calibrating');

    // Wait one tick so CameraOverlay mounts its <video>
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const video = videoRef.current;
    if (!video) return;

    if (!trackerRef.current) {
      trackerRef.current = new PoseTracker();
    }

    try {
      // In 1P mode with Player Lock ON, detect up to 2 poses simultaneously so when Zhang San returns
      // from drinking water while Li Si is still in frame, AI sees BOTH and immediately picks Zhang San!
      const detectCount = activeCount === 2 ? 2 : playerLockEnabledRef.current ? 2 : 1;
      await trackerRef.current.startCamera(
        video,
        detectCount,
        (poses, worldPoses, nowMs) => {
          const aspect = video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3;
          const isDual = playerCountRef.current === 2;
          const curPhase = phaseRef.current;
          latestRawPosesRef.current = poses;

          let p1Lm: NormalizedLandmark[] | null = null;
          let p2Lm: NormalizedLandmark[] | null = null;
          let p1World: NormalizedLandmark[] | null = null;
          let p2World: NormalizedLandmark[] | null = null;
          let ignoredPoses: NormalizedLandmark[][] = [];
          let lockStatus = {
            locked: false,
            present: poses.length > 0,
            bystanderCount: 0,
            statusText: 'unlocked' as 'locked' | 'waiting' | 'hijack-blocked' | 'unlocked',
          };

          if (isDual) {
            const assigned = assignTwoPlayerPoses(poses, worldPoses);
            [p1Lm, p2Lm] = assigned.screen;
            [p1World, p2World] = assigned.world;
          } else if (curPhase === 'calibrating') {
            p1Lm = poses[0] ?? null;
            p1World = worldPoses[0] ?? null;
            ignoredPoses = poses.slice(1);
          } else {
            const lockRes = p1LockerRef.current.matchFromVideo(
              video,
              poses,
              worldPoses,
              nowMs,
              playerLockEnabledRef.current,
            );
            p1Lm = lockRes.matchedLm;
            p1World = lockRes.matchedWorld;
            ignoredPoses = lockRes.ignoredPoses;
            lockStatus = {
              locked: lockRes.status.locked,
              present: lockRes.status.present,
              bystanderCount: lockRes.status.bystanderCount,
              statusText: lockRes.status.statusText,
            };
          }

          latestPosesRef.current = [p1Lm, p2Lm];

          const p1Adv = p1AdvisorRef.current.update(p1Lm, aspect, nowMs);
          const p2Adv = isDual ? p2AdvisorRef.current.update(p2Lm, aspect, nowMs) : null;

          let p1Prog = p1ExtractorRef.current.calibrated ? 1 : 0;
          let p2Prog = p2ExtractorRef.current.calibrated ? 1 : 0;

          if (curPhase === 'calibrating') {
            p1Prog = p1ExtractorRef.current.calibrate(p1Lm, aspect, p1Adv === null);
            p2Prog = isDual ? p2ExtractorRef.current.calibrate(p2Lm, aspect, p2Adv === null) : 1;

            // Accumulate Zhang San's clothing + proportion appearance signature during calibration!
            if (!isDual && playerLockEnabledRef.current && p1Lm && p1Adv === null) {
              p1LockerRef.current.enrollFromVideo(video, p1Lm, false);
            }

            // Count live joints during calibration for preview
            p1InputRef.current.visibleLandmarkCount = p1Lm
              ? p1Lm.filter((pt) => (pt.visibility ?? 1) >= 0.45 && pt.x >= 0 && pt.x <= 1 && pt.y >= 0 && pt.y <= 1).length
              : 0;

            const ready = isDual
              ? p1ExtractorRef.current.calibrated && p2ExtractorRef.current.calibrated
              : p1ExtractorRef.current.calibrated;
            if (ready) {
              if (!isDual && playerLockEnabledRef.current && p1Lm && !p1LockerRef.current.isLocked) {
                p1LockerRef.current.enrollFromVideo(video, p1Lm, true);
              }
              if (pendingTutorialAfterCalibRef.current) {
                pendingTutorialAfterCalibRef.current = false;
                setPhase('tutorial');
              } else {
                beginCountdown();
              }
            }
          } else if (curPhase === 'running' || curPhase === 'countdown' || curPhase === 'tutorial') {
            p1ExtractorRef.current.update(p1Lm, p1InputRef.current, aspect, nowMs, p1World);
            p1GameRef.current?.setInput(p1InputRef.current);
            if (isDual) {
              p2ExtractorRef.current.update(p2Lm, p2InputRef.current, aspect, nowMs, p2World);
              p2GameRef.current?.setInput(p2InputRef.current);
            }
          }

          const pauseProg = pauseDetectorRef.current.update(
            p1Lm,
            nowMs,
            curPhase === 'running' && controlModeRef.current === 'camera',
          );
          if (pauseProg >= 1 && curPhase === 'running') {
            pauseDetectorRef.current.reset();
            setPhase('paused');
          }

          if (canvasRef.current) {
            // Smooth ~20fps full-skeleton overlay during play & full rate during calibration
            const drawGap = curPhase === 'calibrating' ? 30 : 48;
            if (nowMs - lastOverlayDrawRef.current >= drawGap) {
              lastOverlayDrawRef.current = nowMs;
              drawPoseOverlay(
                canvasRef.current,
                video,
                p1Lm,
                curPhase === 'calibrating',
                p1Adv === null,
                isDual,
                p2Lm,
                p2Adv === null,
                ignoredPoses,
              );
            }
          }

          const telemetryGap = curPhase === 'calibrating' ? 110 : 250;
          if (nowMs - lastTelemetryPushRef.current > telemetryGap) {
            lastTelemetryPushRef.current = nowMs;
            const tr = trackerRef.current;
            setTelemetry({
              p1: {
                calibrated: p1ExtractorRef.current.calibrated,
                calibrationProgress: p1Prog,
                advice: p1Adv,
                matched: p1VerdictAllRef.current,
                trackedJoints: p1InputRef.current.visibleLandmarkCount,
                fullBody: p1InputRef.current.hasLowerBody,
              },
              p2: {
                calibrated: p2ExtractorRef.current.calibrated,
                calibrationProgress: p2Prog,
                advice: p2Adv,
                matched: p2VerdictAllRef.current,
                trackedJoints: p2InputRef.current.visibleLandmarkCount,
                fullBody: p2InputRef.current.hasLowerBody,
              },
              pauseHoldProgress: pauseProg,
              fps: tr?.fps ?? 0,
              latencyMs: tr?.latencyMs ?? 0,
              backend: tr?.backend ?? 'none',
              modelTier: tr?.modelTier ?? poseModelTier,
              lockStatus,
            });
          }
        },
        poseModelTier,
      );
      setCameraReady(true);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : '无法打开摄像头，请检查权限设置。');
    }
  }, [playerCount, beginCountdown, poseModelTier]);

  const startWithCamera = useCallback(() => {
    pendingTutorialAfterCalibRef.current = false;
    // Endless Ranked Mode requires sign-in before starting!
    if (duration === 0 && !user) {
      pendingCameraAfterAuthRef.current = true;
      setAuthReason('开启「不限时 ∞ 天梯挑战」需先登录账号，成绩将实时登上首页 Top 10！');
      setAuthModalOpen(true);
      return;
    }
    void launchCameraFlow();
  }, [duration, user, launchCameraFlow]);

  const startTutorialWithCamera = useCallback(() => {
    setPlayerCount(1);
    pendingTutorialAfterCalibRef.current = true;
    void launchCameraFlow(true);
  }, [launchCameraFlow]);

  const handleAuthenticated = useCallback(
    (authedUser: AuthUser) => {
      setUser(authedUser);
      setAuthModalOpen(false);
      setAuthReason(null);
      void refreshLeaderboard();
      if (pendingCameraAfterAuthRef.current) {
        pendingCameraAfterAuthRef.current = false;
        void launchCameraFlow();
      }
    },
    [refreshLeaderboard, launchCameraFlow],
  );

  const handleLogout = useCallback(async () => {
    try {
      await logoutUser();
    } catch {
      // ignore
    }
    setUser(null);
    void refreshLeaderboard();
  }, [refreshLeaderboard]);

  const handleForceStart = useCallback(() => {
    const video = videoRef.current;
    const aspect = video && video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3;
    const [p1Lm, p2Lm] = latestPosesRef.current;
    p1ExtractorRef.current.forceCalibrate(p1Lm, aspect);
    if (playerCount === 1 && playerLockEnabledRef.current && video && p1Lm) {
      p1LockerRef.current.enrollFromVideo(video, p1Lm, true);
    }
    if (playerCount === 2) p2ExtractorRef.current.forceCalibrate(p2Lm, aspect);
    if (pendingTutorialAfterCalibRef.current) {
      pendingTutorialAfterCalibRef.current = false;
      setPhase('tutorial');
    } else {
      beginCountdown();
    }
  }, [playerCount, beginCountdown]);

  const recalibrateStandingPose = useCallback(() => {
    const video = videoRef.current;
    const aspect = video && video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3;
    const [p1Lm, p2Lm] = latestPosesRef.current;
    p1ExtractorRef.current.forceCalibrate(p1Lm, aspect);
    if (playerCountRef.current === 2) p2ExtractorRef.current.forceCalibrate(p2Lm, aspect);
  }, []);

  /** Explicitly switch locked player ("换人重锁") to whoever is currently centered in front of the camera. */
  const relockCurrentPlayer = useCallback(() => {
    const video = videoRef.current;
    const raw = latestRawPosesRef.current;
    if (!video || raw.length === 0) {
      p1LockerRef.current.reset();
      return;
    }
    // Pick the person closest to the horizontal center of the camera
    let best = raw[0];
    let bestDist = Infinity;
    for (const lm of raw) {
      if (!lm[11] || !lm[12]) continue;
      const dist = Math.abs((lm[11].x + lm[12].x) / 2 - 0.5);
      if (dist < bestDist) {
        bestDist = dist;
        best = lm;
      }
    }
    p1LockerRef.current.enrollFromVideo(video, best, true);
    const aspect = video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3;
    p1ExtractorRef.current.forceCalibrate(best, aspect);
  }, []);

  const startWithKeyboard = useCallback(() => {
    stopCamera();
    bgmRef.current?.unlock();
    setControlMode('keyboard');
    p1InputRef.current = createEmptyBodyInput();
    p2InputRef.current = createEmptyBodyInput();
    p1GameRef.current?.setInput(p1InputRef.current);
    p2GameRef.current?.setInput(p2InputRef.current);
    if (pendingTutorialAfterCalibRef.current) {
      pendingTutorialAfterCalibRef.current = false;
      setPhase('tutorial');
    } else {
      beginCountdown();
    }
  }, [stopCamera, beginCountdown]);

  const returnToLobby = useCallback(() => {
    stopCamera();
    setPhase('lobby');
    void refreshLeaderboard();
  }, [stopCamera, refreshLeaderboard]);

  const finishEndlessNow = useCallback(() => {
    const p1Final = p1GameRef.current?.finishNow();
    const p2Final = playerCountRef.current === 2 ? p2GameRef.current?.finishNow() : undefined;
    setPhase('ended');

    if (duration !== 0) return;
    if (controlModeRef.current !== 'camera') {
      setRankSubmitNote('键盘试玩不计入天梯榜，开启摄像头体感即可冲击首页 Top 10！');
      return;
    }
    if (!user) {
      setRankSubmitNote('未登录状态成绩暂未上传，登录后即可参加天梯排名！');
      return;
    }

    // 2P Endless Ranked Mode: automatically pick the HIGHER score between P1 & P2!
    const isTwoPlayer = playerCountRef.current === 2 && !!p2Final;
    const p2Wins =
      isTwoPlayer &&
      !!p1Final &&
      (p2Final.score > p1Final.score ||
        (p2Final.score === p1Final.score && p2Final.wallsCleared > p1Final.wallsCleared));

    const bestFinal = p2Wins ? p2Final : p1Final;
    const bestHeroId = p2Wins ? p2Char.presetId ?? 'custom' : p1Char.presetId ?? 'custom';
    const winnerTag = isTwoPlayer ? (p2Wins ? 'P2 朱红' : 'P1 青玉') : null;
    setRankSubmitWinnerLabel(winnerTag);

    if (!bestFinal || bestFinal.elapsed < 5 || bestFinal.score <= 0) {
      setRankSubmitNote('本局有效游玩不足 5 秒或积分为 0，暂未计入天梯榜。');
      return;
    }

    setRankSubmitNote(isTwoPlayer ? `正在上传双人最高分（${winnerTag} · ${bestFinal.score} 分）...` : '正在上传天梯成绩...');
    submitRankedRun({
      controlMode: 'camera',
      duration: 0,
      score: bestFinal.score,
      wallsCleared: bestFinal.wallsCleared,
      wallsTotal: bestFinal.wallsTotal,
      perfects: bestFinal.perfects,
      starsCaught: bestFinal.starsCaught,
      maxCombo: bestFinal.maxCombo,
      elapsedSec: bestFinal.elapsed,
      calories: bestFinal.calories,
      heroId: bestHeroId,
      playerCount: playerCountRef.current,
    })
      .then((res) => {
        setRankSubmitResult(res);
        setRankSubmitNote(null);
        setLeaderboard(res.leaderboard);
      })
      .catch((err) => {
        setRankSubmitNote(err instanceof Error ? err.message : '天梯成绩提交失败');
      });
  }, [duration, user, p1Char.presetId, p2Char.presetId]);

  // Cross-browser Fullscreen support (Windows Chrome/Edge + macOS Chrome/Safari)
  const toggleFullscreen = useCallback(async () => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const root = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    try {
      if (doc.fullscreenElement || doc.webkitFullscreenElement) {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
      } else {
        if (root.requestFullscreen) await root.requestFullscreen();
        else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
      }
    } catch {
      // Ignore if browser rejects fullscreen gesture
    }
  }, []);

  useEffect(() => {
    const syncFs = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
      window.dispatchEvent(new Event('resize'));
    };
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
    };
  }, []);

  // Keyboard controls for 1P and 2P play + Pause toggle
  useEffect(() => {
    const keys = new Set<string>();

    const applyKeys = () => {
      if (controlModeRef.current !== 'keyboard') return;
      const isDual = playerCountRef.current === 2;

      const p1 = p1InputRef.current;
      p1.camera = false;
      p1.autoStrike = keys.has('Space');
      p1.keyCatch = keys.has('Space');
      p1.keyJump = isDual ? keys.has('KeyW') : keys.has('KeyW') || keys.has('ArrowUp');
      const p1Left = isDual ? keys.has('KeyA') : keys.has('KeyA') || keys.has('ArrowLeft');
      const p1Right = isDual ? keys.has('KeyD') : keys.has('KeyD') || keys.has('ArrowRight');
      const p1Down = isDual ? keys.has('KeyS') : keys.has('KeyS') || keys.has('ArrowDown');
      p1.lean = (p1Right ? 1 : 0) - (p1Left ? 1 : 0);
      p1.duck = p1Down ? 0.6 : 0;
      p1GameRef.current?.setInput({ ...p1 });

      if (isDual) {
        const p2 = p2InputRef.current;
        p2.camera = false;
        p2.autoStrike = keys.has('Enter') || keys.has('NumpadEnter') || keys.has('ShiftRight');
        p2.keyCatch = p2.autoStrike;
        p2.keyJump = keys.has('ArrowUp');
        p2.lean = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
        p2.duck = keys.has('ArrowDown') ? 0.6 : 0;
        p2GameRef.current?.setInput({ ...p2 });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (charModalOpen || authModalOpen) return;
      if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void toggleFullscreen();
        return;
      }
      if (
        e.code === 'KeyR' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        controlModeRef.current === 'camera' &&
        (phaseRef.current === 'running' || phaseRef.current === 'tutorial')
      ) {
        e.preventDefault();
        recalibrateStandingPose();
        return;
      }
      if (e.code === 'Escape' || e.code === 'KeyP') {
        if (phaseRef.current === 'running') {
          setPhase('paused');
          return;
        }
        if (phaseRef.current === 'paused') {
          setPhase('running');
          return;
        }
      }
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
      }
      keys.add(e.code);
      applyKeys();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keys.delete(e.code);
      applyKeys();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [charModalOpen, authModalOpen, toggleFullscreen, recalibrateStandingPose]);

  // Character Studio handlers
  const handleSelectPreset = async (player: 1 | 2, presetId: CharacterPresetId) => {
    const target = player === 1 ? p1GameRef.current : p2GameRef.current;
    if (!target) return;
    await target.loadPresetCharacter(presetId);
  };

  const handleUploadCharacter = async (player: 1 | 2, file: File) => {
    const target = player === 1 ? p1GameRef.current : p2GameRef.current;
    if (!target) return;
    await target.loadCustomGltfFile(file);
  };

  const handleResetCharacter = async (player: 1 | 2) => {
    const target = player === 1 ? p1GameRef.current : p2GameRef.current;
    if (!target) return;
    await target.resetDefaultAvatar();
  };

  const handleFacingChange = (player: 1 | 2, rad: number) => {
    const target = player === 1 ? p1GameRef.current : p2GameRef.current;
    target?.setAvatarFacing(rad);
  };

  const handleScaleChange = (player: 1 | 2, scale: number) => {
    const target = player === 1 ? p1GameRef.current : p2GameRef.current;
    target?.setAvatarScale(scale);
  };

  const isDual = playerCount === 2;
  const isEndless = duration === 0;
  const remainingSec = Math.max(0, p1Stats.duration - p1Stats.elapsed);
  const elapsedSec = Math.floor(p1Stats.elapsed);
  const scoreDiff = p1Stats.score - p2Stats.score;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-slate-950 select-none font-sans">
      {/* 3D Great Wall Viewport(s) */}
      <div className={`w-full h-full grid ${isDual ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <div className="relative w-full h-full overflow-hidden">
          <div ref={p1ContainerRef} className="w-full h-full" />
          {phase === 'running' && (
            <PlayerHudOverlay
              playerId={1}
              dual={isDual}
              stats={p1Stats}
              controlMode={controlMode}
            />
          )}
        </div>

        {isDual && (
          <div className="relative w-full h-full overflow-hidden border-l-2 border-amber-400/60">
            <div ref={p2ContainerRef} className="w-full h-full" />
            {phase === 'running' && (
              <PlayerHudOverlay
                playerId={2}
                dual={isDual}
                stats={p2Stats}
                controlMode={controlMode}
              />
            )}
          </div>
        )}
      </div>

      {/* Top-Right Global Utility Bar (Lobby / Running) */}
      <div className="fixed top-4 right-4 z-30 flex items-center gap-2">
        {!isDual && (
          <button
            type="button"
            onClick={() => setPlayerLockEnabled((v) => !v)}
            className={`flex items-center gap-1 px-2.5 py-2 rounded-xl border text-xs font-bold shadow-lg transition cursor-pointer ${
              playerLockEnabled
                ? 'bg-emerald-700/85 hover:bg-emerald-600 border-emerald-300/60 text-white'
                : 'bg-slate-950/80 hover:bg-slate-900 border-white/20 text-slate-300'
            }`}
            title="防抢号锁定：锁定当前玩家衣着与体型特征，中途离场喝水也不会被他人接管"
          >
            {playerLockEnabled ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
            <span className="hidden md:inline">{playerLockEnabled ? '锁定本人' : '未锁人'}</span>
          </button>
        )}
        {!isDual && playerLockEnabled && controlMode === 'camera' && (phase === 'running' || phase === 'tutorial') && (
          <button
            type="button"
            onClick={relockCurrentPlayer}
            className="flex items-center gap-1 px-2.5 py-2 rounded-xl bg-amber-600/85 hover:bg-amber-500 border border-amber-300/60 text-white text-xs font-bold shadow-lg transition cursor-pointer"
            title="手动换人：将锁定目标切换为当前站在镜头中央的玩家"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">换人重锁</span>
          </button>
        )}
        {controlMode === 'camera' && (phase === 'running' || phase === 'tutorial') && (
          <button
            type="button"
            onClick={recalibrateStandingPose}
            className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-teal-600/85 hover:bg-teal-500 border border-teal-300/60 text-white text-xs font-bold shadow-lg transition cursor-pointer"
            title="以当前自然站立高度立即重新校准（快捷键 R）"
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">重校站姿</span>
          </button>
        )}
        {phase !== 'lobby' && (
          <button
            type="button"
            onClick={() => bgmRef.current?.nextTrack()}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-amber-300/35 text-amber-100 text-xs font-bold shadow-lg transition cursor-pointer"
            title="切换下一首背景音乐（两首轮询播放）"
          >
            <Music className="w-3.5 h-3.5 text-amber-300" />
            <span className="hidden sm:inline">{BGM_TRACKS[bgmIndex]?.title}</span>
            <SkipForward className="w-3.5 h-3.5 text-amber-200/80" />
          </button>
        )}
        {phase === 'running' && isEndless && (
          <button
            type="button"
            onClick={finishEndlessNow}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500/85 hover:bg-amber-400 border border-amber-200/70 text-slate-950 text-xs font-extrabold shadow-lg transition cursor-pointer"
            title="结束无尽挑战并查看战绩"
          >
            <Flag className="w-3.5 h-3.5" />
            <span>结束结算</span>
          </button>
        )}
        {phase === 'running' && (
          <button
            type="button"
            onClick={() => setPhase('paused')}
            className="p-2.5 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-amber-300/35 text-amber-100 shadow-lg transition cursor-pointer"
            title="暂停 (P / Esc)"
          >
            <Pause className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setPoseModelTier((t) => (t === 'full' ? 'lite' : 'full'))}
          className={`flex items-center gap-1 px-2.5 py-2 rounded-xl border text-xs font-bold shadow-lg transition cursor-pointer ${
            poseModelTier === 'full'
              ? 'bg-sky-600/85 hover:bg-sky-500 border-sky-300/60 text-white'
              : 'bg-slate-950/80 hover:bg-slate-900 border-amber-300/35 text-amber-100'
          }`}
          title="切换 AI 体感识别精度：Full 高精度33点（更灵敏准确） / Lite 轻量省电（老电脑推荐）"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{poseModelTier === 'full' ? '高精度33点' : '轻量识别'}</span>
        </button>
        <button
          type="button"
          onClick={() => setTurboMode((v) => !v)}
          className={`flex items-center gap-1 px-2.5 py-2 rounded-xl border text-xs font-bold shadow-lg transition cursor-pointer ${
            turboMode
              ? 'bg-emerald-600/85 hover:bg-emerald-500 border-emerald-300/60 text-white'
              : 'bg-slate-950/80 hover:bg-slate-900 border-amber-300/35 text-amber-100'
          }`}
          title="切换极速流畅模式（关闭阴影与地面倒影，老电脑稳 60 帧）"
        >
          <Zap className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{turboMode ? '极速流畅' : '高画质'}</span>
        </button>
        <button
          type="button"
          onClick={() => void toggleFullscreen()}
          className="flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-amber-300/35 text-amber-100 text-xs font-bold shadow-lg transition cursor-pointer"
          title={isFullscreen ? '退出全屏 (F / Esc)' : '全屏沉浸体验 (快捷键 F)'}
        >
          {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{isFullscreen ? '退出全屏' : '全屏'}</span>
        </button>
        <button
          type="button"
          onClick={() => setMuted((m) => !m)}
          className="p-2.5 rounded-xl bg-slate-950/65 hover:bg-slate-900/90 border border-amber-300/35 text-amber-100 backdrop-blur-md shadow-lg transition cursor-pointer"
          title={muted ? '开启声音' : '静音'}
        >
          {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
        </button>
      </div>

      {/* Shared Top-Center Timer & Lead Pill (Running) */}
      {phase === 'running' && (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-1.5 pointer-events-none">
          <div className="flex items-center gap-3 px-4 py-1.5 rounded-full bg-slate-950/85 border border-amber-400/50 shadow-xl">
            <span className="text-[11px] font-bold tracking-wider text-amber-300">
              {p1Stats.stageLabel}
            </span>
            <span className="w-px h-3.5 bg-amber-300/30" />
            <span
              className={`inline-flex items-center gap-1 text-base font-black font-mono tabular-nums ${
                !isEndless && remainingSec <= 12
                  ? 'text-rose-400 animate-pulse'
                  : isEndless
                    ? 'text-emerald-300'
                    : 'text-white'
              }`}
            >
              {isEndless ? (
                <>
                  <InfinityIcon className="w-4 h-4 text-amber-300" />
                  {formatTime(elapsedSec)}
                </>
              ) : (
                formatTime(remainingSec)
              )}
            </span>
          </div>

          {isDual && (
            <div className="px-3 py-0.5 rounded-full bg-slate-950/80 border border-white/15 text-[11px] font-extrabold text-amber-200 shadow">
              {scoreDiff === 0
                ? '势均力敌 · 平分秋色'
                : scoreDiff > 0
                  ? `P1 青玉领先 +${scoreDiff}`
                  : `P2 朱红领先 +${Math.abs(scoreDiff)}`}
            </div>
          )}
        </div>
      )}

      {/* Lobby Overlay */}
      {phase === 'lobby' && (
        <div className="fixed inset-0 z-20 flex flex-col justify-between p-5 sm:p-8 pointer-events-none">
          {/* Top Brand Banner + Account Pill + Top 10 Leaderboard */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col items-start gap-2.5">
              <div className="pointer-events-auto rounded-3xl bg-slate-950/78 border border-amber-400/40 px-5 py-3.5 shadow-2xl">
                <div className="flex items-center gap-2 text-amber-300 text-xs font-extrabold tracking-widest uppercase">
                  <Sparkles className="w-3.5 h-3.5" />
                  THE GREAT WALL EDITION · 体感穿墙健身
                </div>
                <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-amber-200 via-yellow-300 to-red-400 drop-shadow">
                  长城穿墙秀
                </h1>
                <p className="text-xs text-amber-100/80 mt-0.5">
                  Great Wall Pose Rush · 实时 7 关节全身镜像 · 天梯 Top 10
                </p>
              </div>

              {/* Account Status Pill */}
              <div className="pointer-events-auto">
                {user ? (
                  <div className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-slate-950/85 border border-teal-400/45 shadow-xl">
                    {user.avatarUrl ? (
                      <img
                        src={user.avatarUrl}
                        alt=""
                        className="w-6 h-6 rounded-full object-cover border border-teal-300/60"
                      />
                    ) : (
                      <span className="w-6 h-6 rounded-full bg-teal-500/30 border border-teal-300/60 text-xs font-black text-teal-200 flex items-center justify-center">
                        {user.displayName.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <div className="text-xs leading-tight">
                      <div className="font-extrabold text-white">{user.displayName}</div>
                      <div className="text-[10px] text-teal-300">
                        {leaderboard?.me?.bestRank
                          ? `天梯第 ${leaderboard.me.bestRank} 名 · 最高 ${leaderboard.me.bestScore}`
                          : '已登录 · 可冲击不限时天梯'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-rose-300 transition cursor-pointer"
                      title="退出登录"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      pendingCameraAfterAuthRef.current = false;
                      setAuthReason(null);
                      setAuthModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl bg-slate-950/85 hover:bg-slate-900 border border-amber-400/50 text-amber-200 text-xs font-extrabold shadow-xl transition cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5 text-amber-300" />
                    登录 / 注册（解锁不限时天梯冲榜）
                  </button>
                )}
              </div>
            </div>

            {/* Right-side Homepage Top 10 Leaderboard (below top-right utility bar) */}
            <div className="mt-12 hidden md:block">
              <LeaderboardPanel
                data={leaderboard}
                loading={lbLoading}
                user={user}
                onRefresh={() => void refreshLeaderboard()}
                onOpenAuth={() => {
                  pendingCameraAfterAuthRef.current = false;
                  setAuthReason(null);
                  setAuthModalOpen(true);
                }}
              />
            </div>
          </div>

          {/* Bottom Control Deck */}
          <div className="pointer-events-auto mx-auto w-full max-w-2xl rounded-3xl bg-slate-950/85 border border-amber-400/35 p-5 shadow-2xl space-y-4">
            {/* Mode + Duration row */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* 1P / 2P Toggle */}
              <div className="inline-flex p-1 rounded-2xl bg-slate-900/90 border border-white/10">
                <button
                  type="button"
                  onClick={() => setPlayerCount(1)}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                    playerCount === 1
                      ? 'bg-gradient-to-r from-teal-500 to-emerald-600 text-white shadow'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <User className="w-3.5 h-3.5" />
                  单人闯关 (1P)
                </button>
                <button
                  type="button"
                  onClick={() => setPlayerCount(2)}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                    playerCount === 2
                      ? 'bg-gradient-to-r from-amber-500 to-red-600 text-white shadow'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  双人分屏竞赛 (2P)
                </button>
              </div>

              {/* Duration pills (60s / 90s / 120s / Unlimited) */}
              <div className="inline-flex items-center gap-1 p-1 rounded-2xl bg-slate-900/90 border border-white/10">
                {[60, 90, 120, 0].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setDuration(sec)}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                      duration === sec
                        ? 'bg-amber-400 text-slate-950 shadow'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {sec === 0 ? '不限时 ∞ 天梯' : `${sec}秒`}
                  </button>
                ))}
              </div>
            </div>

            {/* Action buttons */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => void startWithCamera()}
                className="sm:col-span-2 flex items-center justify-center gap-2.5 py-3.5 px-5 rounded-2xl bg-gradient-to-r from-red-600 via-amber-500 to-yellow-500 hover:from-red-500 hover:via-amber-400 hover:to-yellow-400 text-slate-950 font-black text-base shadow-xl shadow-red-900/40 transition transform hover:scale-[1.01] cursor-pointer"
              >
                <Camera className="w-5 h-5" />
                {isDual ? '开启单摄双人分屏竞赛' : '开启摄像头开始穿墙'}
              </button>

              <div className="grid grid-cols-2 sm:grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={startTutorialWithCamera}
                  className="relative flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-200 text-xs font-extrabold transition cursor-pointer"
                >
                  <GraduationCap className="w-4 h-4 text-emerald-300 shrink-0" />
                  <span>新手指引 (24招)</span>
                  {!tutorialDone && (
                    <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 text-[9px] font-black">
                      推荐
                    </span>
                  )}
                </button>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={startWithKeyboard}
                    className="flex items-center justify-center gap-1 py-2 px-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-[11px] font-bold transition cursor-pointer"
                  >
                    <Keyboard className="w-3.5 h-3.5 text-teal-300 shrink-0" />
                    <span className="truncate">键盘试玩</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCharModalOpen(true)}
                    className="flex items-center justify-center gap-1 py-2 px-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-200 text-[11px] font-bold transition cursor-pointer"
                    title={`当前角色：${p1Char.name}`}
                  >
                    <Box className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span className="truncate">换人物</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300/85 pt-0.5">
              <span>
                {isDual
                  ? '双人同墙公平种子 · 摄像头左右分站即可同台竞技'
                  : '摆出墙面剪影即可蓄满黄金光环触发 PERFECT 加速穿墙'}
              </span>
              <span className="text-amber-300/90 font-medium">
                {isDual
                  ? '键盘: P1 [空格+WASD] · P2 [回车+方向键]'
                  : '键盘: [空格] 摆招/抓福星 · [WASD/方向键] 跳/蹲/侧倾'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Camera Overlay (Calibrating Modal + Compact PiP during play) */}
      {controlMode === 'camera' && phase !== 'lobby' && phase !== 'ended' && (
        <CameraOverlay
          videoRef={videoRef}
          canvasRef={canvasRef}
          phase={phase}
          playerCount={playerCount}
          telemetry={telemetry}
          cameraError={cameraError}
          cameraReady={cameraReady}
          onForceStart={handleForceStart}
          onSwitchKeyboard={startWithKeyboard}
          onCancel={returnToLobby}
        />
      )}

      {/* Beginner Pose Tutorial HUD Overlay (All 24 Poses!) */}
      {phase === 'tutorial' && (
        <div className="fixed inset-0 z-20 pointer-events-none flex flex-col justify-between p-4 sm:p-6">
          {/* Top Tutorial Progress & Coaching Card */}
          <div className="pointer-events-auto mx-auto w-full max-w-xl rounded-3xl bg-slate-950/88 border border-emerald-400/45 px-5 py-4 shadow-2xl space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GraduationCap className="w-5 h-5 text-emerald-300" />
                <span className="text-sm font-black text-emerald-200">
                  新手指引 · 已掌握 {Math.min(p1Stats.tutorialIndex, p1Stats.tutorialTotal)} / {p1Stats.tutorialTotal} 招
                </span>
              </div>
              <div className="flex items-center gap-2">
                {controlMode === 'camera' && !p1Stats.tutorialCompleted && (
                  <button
                    type="button"
                    onClick={recalibrateStandingPose}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-500/25 hover:bg-teal-500/35 border border-teal-400/50 text-[11px] font-bold text-teal-200 transition cursor-pointer"
                    title="如果角色偏蹲或偏歪，站直后点此一键重校（快捷键 R）"
                  >
                    <Crosshair className="w-3 h-3" />
                    重校站姿
                  </button>
                )}
                {!p1Stats.tutorialCompleted && (
                  <button
                    type="button"
                    onClick={() => p1GameRef.current?.skipTutorialPose()}
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-bold text-slate-200 transition cursor-pointer"
                  >
                    跳过此招
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (duration === 0 && !user && controlMode === 'camera') {
                      setDuration(90);
                    }
                    beginCountdown();
                  }}
                  className="px-3 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-[11px] font-black text-slate-950 shadow transition cursor-pointer"
                >
                  直接开始实战
                </button>
                <button
                  type="button"
                  onClick={returnToLobby}
                  className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] font-semibold text-slate-300 transition cursor-pointer"
                >
                  返回大厅
                </button>
              </div>
            </div>

            {/* 24-Pose Progress Bar */}
            <div className="grid grid-cols-12 gap-1">
              {Array.from({ length: p1Stats.tutorialTotal }, (_, i) => (
                <div
                  key={i}
                  className={`h-1.5 rounded-full transition-all ${
                    i < p1Stats.tutorialIndex
                      ? 'bg-emerald-400'
                      : i === p1Stats.tutorialIndex && !p1Stats.tutorialCompleted
                        ? 'bg-amber-400 animate-pulse'
                        : 'bg-slate-800'
                  }`}
                />
              ))}
            </div>

            {!p1Stats.tutorialCompleted && (
              <div className="space-y-2 pt-0.5">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="text-lg font-black text-amber-200">
                    #{p1Stats.tutorialIndex + 1} {p1Stats.currentPoseName}
                  </div>
                  <div className="text-xs font-bold text-amber-300/75 uppercase">{p1Stats.currentPoseEn}</div>
                </div>
                <p className="text-xs font-semibold text-emerald-200/95">
                  动作要领：{p1Stats.tutorialHint}
                </p>

                {/* Hold progress bar */}
                <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden border border-white/10">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-400 to-yellow-300 transition-all duration-75"
                    style={{ width: `${Math.round(p1Stats.holdProgress * 100)}%` }}
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] font-bold">
                  <div className="flex items-center gap-2">
                    <LimbChip label="左臂" ok={p1Stats.verdict.arms[0]} />
                    <LimbChip label="身姿" ok={p1Stats.verdict.body} />
                    <LimbChip label="右臂" ok={p1Stats.verdict.arms[1]} />
                  </div>
                  <span className="text-slate-400">
                    {controlMode === 'keyboard' ? '按住 [空格] 快速模拟姿势' : '摆对并保持 0.5 秒自动通关'}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Center Callout during Tutorial */}
          {p1Stats.callout && !p1Stats.tutorialCompleted && (
            <div key={p1Stats.callout.id} className="mx-auto my-auto text-center animate-bounce">
              <div className="text-2xl sm:text-4xl font-black text-transparent bg-clip-text bg-gradient-to-r from-amber-300 via-yellow-200 to-emerald-300 drop-shadow-[0_4px_18px_rgba(0,0,0,0.85)]">
                {p1Stats.callout.text}
              </div>
            </div>
          )}

          {/* Tutorial All 24 Poses Completed Celebration Card */}
          {p1Stats.tutorialCompleted && (
            <div className="pointer-events-auto mx-auto my-auto w-full max-w-md rounded-3xl border border-amber-400/55 bg-slate-900/95 p-6 text-center space-y-4 shadow-2xl">
              <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
              <div>
                <h2 className="text-2xl font-black text-amber-200">24 招秘籍全部练成！</h2>
                <p className="text-xs text-slate-300 mt-1">
                  你已掌握长城穿墙秀的全部基础、进阶与终极招式，现在可以正式开启挑战了！
                </p>
              </div>
              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    if (duration === 0 && !user && controlMode === 'camera') {
                      pendingCameraAfterAuthRef.current = true;
                      setAuthReason('24 招已全部通关！登录后即可立即开启「不限时 ∞ 天梯挑战」！');
                      setAuthModalOpen(true);
                      return;
                    }
                    beginCountdown();
                  }}
                  className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-red-600 via-amber-500 to-yellow-500 hover:from-red-500 hover:to-yellow-400 text-slate-950 font-black text-base shadow-xl cursor-pointer"
                >
                  立即开始正式挑战！
                </button>
                <button
                  type="button"
                  onClick={returnToLobby}
                  className="w-full py-2.5 rounded-2xl bg-white/10 hover:bg-white/15 text-slate-200 font-bold text-sm cursor-pointer"
                >
                  返回大厅选模式 / 换人物
                </button>
              </div>
            </div>
          )}

          <div />
        </div>
      )}

      {/* Countdown Overlay */}
      {phase === 'countdown' && (
        <div className="fixed inset-0 z-30 flex flex-col items-center justify-center pointer-events-none">
          <div className="text-8xl sm:text-9xl font-black text-amber-300 drop-shadow-[0_8px_30px_rgba(220,38,38,0.85)] animate-bounce">
            {countdownNum}
          </div>
          <div className="mt-3 px-5 py-1.5 rounded-full bg-slate-950/75 border border-amber-400/45 text-amber-100 text-sm font-extrabold tracking-widest">
            {isDual ? '双人同屏准备 · 迎击第一道长城墙!' : '长城烽火燃起 · 准备接招!'}
          </div>
        </div>
      )}

      {/* Pause Overlay */}
      {phase === 'paused' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/70 backdrop-blur-md p-4">
          <div className="w-full max-w-sm rounded-3xl border border-amber-400/40 bg-slate-900/95 p-6 text-center space-y-5 shadow-2xl">
            <h2 className="text-2xl font-black text-amber-200">游戏暂停</h2>
            <p className="text-xs text-slate-300">稍作休整，准备继续挑战长城穿墙秀！</p>
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => setPhase('running')}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-red-600 text-white font-extrabold shadow-lg cursor-pointer"
              >
                <Play className="w-4 h-4" />
                继续挑战
              </button>
              {isEndless && (
                <button
                  type="button"
                  onClick={finishEndlessNow}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-emerald-600/90 hover:bg-emerald-500 text-white font-bold text-sm cursor-pointer"
                >
                  <Flag className="w-4 h-4" />
                  结束并查看战绩
                </button>
              )}
              <button
                type="button"
                onClick={() => beginCountdown()}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-2xl bg-white/10 hover:bg-white/15 text-slate-100 font-bold text-sm cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                重新开局
              </button>
              <button
                type="button"
                onClick={returnToLobby}
                className="w-full py-2.5 rounded-2xl bg-white/5 hover:bg-white/10 text-slate-300 font-semibold text-sm cursor-pointer"
              >
                返回大厅
              </button>
            </div>
          </div>
        </div>
      )}

      {/* End-of-Round Summary / 2P Winner Podium */}
      {phase === 'ended' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4">
          <div className="w-full max-w-2xl rounded-3xl border border-amber-400/45 bg-slate-900/95 shadow-2xl overflow-hidden text-slate-100">
            <div className="px-6 py-5 bg-gradient-to-r from-red-900/80 via-amber-900/60 to-red-900/80 border-b border-amber-400/30 text-center">
              <Trophy className="w-10 h-10 text-amber-300 mx-auto mb-1.5 drop-shadow" />
              <h2 className="text-2xl sm:text-3xl font-black text-amber-200">
                {!isDual
                  ? '长城通关大捷！'
                  : scoreDiff === 0
                    ? '双雄并列 · 平分秋色！'
                    : scoreDiff > 0
                      ? 'P1 青玉侠客 勇夺桂冠！'
                      : 'P2 朱红侠客 勇夺桂冠！'}
              </h2>
              <p className="text-xs text-amber-100/80 mt-1">
                金龙盛典烟花绽放 · 本轮长城体感挑战成绩单
              </p>
            </div>

            <div className="p-6 space-y-5">
              {/* Ranked Endless Result Banner */}
              {rankSubmitResult && (
                <div className="rounded-2xl bg-gradient-to-r from-amber-500/20 via-yellow-500/15 to-teal-500/20 border border-amber-400/55 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-black text-amber-200">
                    <Trophy className="w-5 h-5 text-yellow-300 shrink-0" />
                    <span>
                      {rankSubmitResult.isNewBest
                        ? `${rankSubmitWinnerLabel ? `双人天梯取高分入榜（${rankSubmitWinnerLabel}）· ` : ''}刷新个人天梯纪录！当前全服第 ${rankSubmitResult.bestRank ?? '-'} 名`
                        : `${rankSubmitWinnerLabel ? `双人天梯取高分入榜（${rankSubmitWinnerLabel}）· ` : ''}已计入长城天梯！当前全服第 ${rankSubmitResult.bestRank ?? '-'} 名`}
                    </span>
                  </div>
                  <span className="text-xs font-mono font-bold text-teal-200">
                    个人最高 {rankSubmitResult.bestScore} · 累计 {rankSubmitResult.totalScore}（第 {rankSubmitResult.totalRank ?? '-'} 名）
                  </span>
                </div>
              )}
              {!rankSubmitResult && rankSubmitNote && (
                <div className="rounded-xl bg-slate-950/75 border border-white/15 px-4 py-2.5 text-xs text-amber-200/90 text-center">
                  {rankSubmitNote}
                </div>
              )}
              {!isDual ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <StatTile label="总积分" value={`${p1Stats.score}`} accent="text-amber-300" />
                  <StatTile
                    label="成功穿墙"
                    value={`${p1Stats.wallsCleared} / ${p1Stats.wallsTotal}`}
                    accent="text-emerald-300"
                  />
                  <StatTile label="完美 PERFECT" value={`${p1Stats.perfects}`} accent="text-yellow-300" />
                  <StatTile label="木鸢福星" value={`${p1Stats.starsCaught}`} accent="text-sky-300" />
                  <StatTile label="最高连击" value={`${p1Stats.maxCombo}×`} accent="text-rose-300" />
                  <StatTile
                    label="估算消耗"
                    value={`${p1Stats.calories.toFixed(1)} kcal`}
                    accent="text-teal-300"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4">
                  <PlayerSummaryCard
                    title="P1 青玉侠客"
                    stats={p1Stats}
                    winner={scoreDiff >= 0}
                    accentClass="border-teal-400/50 bg-teal-950/35"
                    titleClass="text-teal-300"
                  />
                  <PlayerSummaryCard
                    title="P2 朱红侠客"
                    stats={p2Stats}
                    winner={scoreDiff <= 0}
                    accentClass="border-amber-400/50 bg-rose-950/35"
                    titleClass="text-amber-300"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => beginCountdown()}
                  className="flex items-center gap-2 px-6 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-red-600 hover:from-amber-400 hover:to-red-500 text-white font-black shadow-lg transition cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  {isDual ? '再来一局双人赛' : '再来一局'}
                </button>
                <button
                  type="button"
                  onClick={returnToLobby}
                  className="px-5 py-3 rounded-2xl bg-white/10 hover:bg-white/15 text-slate-200 font-bold transition cursor-pointer"
                >
                  返回大厅
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Auth Modal (Local + Google / Gmail Sign-In) */}
      <AuthModal
        open={authModalOpen}
        reason={authReason}
        googleClientId={googleClientId}
        onClose={() => {
          pendingCameraAfterAuthRef.current = false;
          setAuthModalOpen(false);
          setAuthReason(null);
        }}
        onAuthenticated={handleAuthenticated}
      />

      {/* Character Studio Modal */}
      <CharacterModal
        open={charModalOpen}
        playerCount={playerCount}
        p1Info={p1Char}
        p2Info={p2Char}
        onClose={() => setCharModalOpen(false)}
        onSelectPreset={handleSelectPreset}
        onUploadFile={handleUploadCharacter}
        onResetDefault={handleResetCharacter}
        onFacingChange={handleFacingChange}
        onScaleChange={handleScaleChange}
      />
    </div>
  );
}

const PlayerHudOverlay: React.FC<{
  playerId: 1 | 2;
  dual: boolean;
  stats: GameStats;
  controlMode: ControlMode;
}> = ({ playerId, dual, stats, controlMode }) => {
  const isP1 = playerId === 1;
  const badgeColor = isP1
    ? 'border-teal-400/50 bg-teal-950/65 text-teal-200'
    : 'border-rose-400/50 bg-rose-950/65 text-amber-200';

  const toneClass =
    stats.callout?.tone === 'gold'
      ? 'from-amber-300 via-yellow-200 to-orange-400'
      : stats.callout?.tone === 'green'
        ? 'from-emerald-300 via-teal-200 to-green-400'
        : stats.callout?.tone === 'sky'
          ? 'from-sky-300 via-cyan-200 to-blue-400'
          : 'from-rose-400 via-red-300 to-orange-400';

  return (
    <div className="absolute inset-0 pointer-events-none flex flex-col justify-between p-3 sm:p-4">
      {/* Top Row: Score + Pose Target Pill */}
      <div className={`flex items-start justify-between gap-2 ${dual ? 'mt-16' : 'mt-0'}`}>
        <div
          className={`rounded-2xl border px-3.5 py-2 shadow-lg ${badgeColor}`}
        >
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-extrabold tracking-wide">
              {isP1 ? (dual ? 'P1 青玉' : '长城积分') : 'P2 朱红'}
            </span>
            {stats.combo >= 2 && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-400/25 text-amber-200 text-[10px] font-black">
                <Flame className="w-3 h-3" />
                {stats.combo}连击
              </span>
            )}
          </div>
          <div className="text-2xl font-black text-white tabular-nums leading-tight">
            {stats.score}
          </div>
          <div className="text-[10px] text-white/75 flex items-center gap-2">
            <span>穿墙 {stats.wallsCleared}</span>
            <span>完美 {stats.perfects}</span>
            {stats.starsCaught > 0 && <span>福星 {stats.starsCaught}</span>}
          </div>
        </div>

        {/* Pose Nameplate & Per-Limb Match Indicator */}
        <div
          className={`rounded-2xl bg-slate-950/82 border border-amber-300/40 px-3.5 py-2 shadow-xl ${
            dual ? 'max-w-[200px]' : 'mx-auto mt-10 min-w-[230px]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-black text-amber-100 truncate">
              {stats.currentPoseName}
            </span>
            <span className="text-[10px] font-bold text-amber-300/80 uppercase">
              {stats.currentPoseEn}
            </span>
          </div>

          {/* Early Hold Perfect progress bar */}
          <div className="mt-1.5 h-2 w-full rounded-full bg-slate-800 overflow-hidden border border-white/10">
            <div
              className={`h-full transition-all duration-75 ${
                stats.holdProgress >= 0.99
                  ? 'bg-gradient-to-r from-yellow-300 to-amber-400'
                  : 'bg-gradient-to-r from-emerald-400 to-teal-300'
              }`}
              style={{ width: `${Math.round(stats.holdProgress * 100)}%` }}
            />
          </div>

          {/* Per-limb match dots */}
          <div className="mt-1.5 flex items-center justify-between text-[10px] font-bold">
            <LimbChip label="左臂" ok={stats.verdict.arms[0]} />
            <LimbChip label="身姿" ok={stats.verdict.body} />
            <LimbChip label="右臂" ok={stats.verdict.arms[1]} />
          </div>

          {/* Live 6-Star Airdrop Tracker Pill */}
          {stats.airdropActive && (
            <div className="mt-2 pt-1.5 border-t border-amber-400/35 space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[10px] font-black text-amber-300">磁吸福星</span>
                <div className="flex items-center gap-0.5 text-sm leading-none">
                  {[0, 1, 2, 3, 4, 5].map((idx) => (
                    <span
                      key={idx}
                      className={
                        idx < stats.airdropCaught
                          ? 'text-yellow-300 drop-shadow-[0_0_6px_rgba(253,224,71,0.95)] scale-115 transition'
                          : 'text-slate-600'
                      }
                    >
                      ★
                    </span>
                  ))}
                </div>
                <span className="text-[10px] font-mono font-bold text-amber-200">
                  {stats.airdropCaught}/6
                </span>
              </div>
              <div className="text-[10px] text-emerald-300 font-bold text-center">
                抬手/挥向星星即可自动磁吸飞入手中！
              </div>
            </div>
          )}
        </div>

        {!dual && <div className="w-24" />}
      </div>

      {/* Center Callout Banner */}
      {stats.callout && (
        <div key={stats.callout.id} className="mx-auto my-auto text-center animate-bounce">
          <div
            className={`text-2xl sm:text-4xl font-black text-transparent bg-clip-text bg-gradient-to-r ${toneClass} drop-shadow-[0_4px_18px_rgba(0,0,0,0.85)]`}
          >
            {stats.callout.text}
          </div>
        </div>
      )}

      {/* Keyboard Controls Hint at Bottom */}
      {controlMode === 'keyboard' && (
        <div className="mx-auto px-3 py-1 rounded-full bg-slate-950/65 border border-white/10 text-[11px] text-amber-100/85 font-semibold">
          {dual
            ? isP1
              ? 'P1: 按住 [空格] 摆招/抓福星 · [W] 跳 · [A/D] 侧倾 · [S] 下蹲'
              : 'P2: 按住 [回车] 摆招/抓福星 · [↑] 跳 · [←/→] 侧倾 · [↓] 下蹲'
            : '按住 [空格] 自动摆出墙面招式/抓福星 · [W/↑] 跳 · [A/D] 侧倾 · [S/↓] 蹲'}
        </div>
      )}
    </div>
  );
};

const LimbChip: React.FC<{ label: string; ok: boolean }> = ({ label, ok }) => (
  <span
    className={`px-1.5 py-0.5 rounded-md border transition ${
      ok
        ? 'bg-emerald-500/30 border-emerald-300/70 text-emerald-200'
        : 'bg-white/5 border-white/10 text-slate-400'
    }`}
  >
    {ok ? '✓ ' : ''}
    {label}
  </span>
);

const StatTile: React.FC<{ label: string; value: string; accent: string }> = ({
  label,
  value,
  accent,
}) => (
  <div className="rounded-2xl bg-slate-950/75 border border-white/10 p-3.5 text-center">
    <div className="text-[11px] text-slate-400 font-semibold">{label}</div>
    <div className={`text-2xl font-black mt-1 tabular-nums ${accent}`}>{value}</div>
  </div>
);

const PlayerSummaryCard: React.FC<{
  title: string;
  stats: GameStats;
  winner: boolean;
  accentClass: string;
  titleClass: string;
}> = ({ title, stats, winner, accentClass, titleClass }) => (
  <div className={`rounded-2xl border p-4 space-y-2.5 ${accentClass}`}>
    <div className="flex items-center justify-between">
      <span className={`text-base font-black ${titleClass}`}>{title}</span>
      {winner && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black">
          <Award className="w-3 h-3" />
          WINNER
        </span>
      )}
    </div>
    <div className="text-3xl font-black text-white tabular-nums">{stats.score}</div>
    <div className="grid grid-cols-2 gap-1.5 text-xs text-slate-200 pt-1 border-t border-white/10">
      <span>穿墙：{stats.wallsCleared}/{stats.wallsTotal}</span>
      <span>完美：{stats.perfects}</span>
      <span>福星：{stats.starsCaught}</span>
      <span>连击：{stats.maxCombo}×</span>
    </div>
  </div>
);
