# Great Wall Pose Rush · 长城穿墙秀

[English](#english) | [中文](#中文)

---

## English

**Great Wall Pose Rush** is a browser-based **3D webcam motion-tracking pose game** inspired by *Pose Rush*, reimagined along **The Great Wall of China**. Strike 24 dynamic full-body poses to slip through oncoming carved cutout walls — solo or head-to-head in **2-Player Split-Screen** using a single webcam!

- **Live Demo (HTTPS)**: https://dongxu.is-a.dev/pose-rush/
- **Version**: `v2.5` (Silent Always-On Deep CNN Face + Upper-Body Player Lock via MobileNetV3 ImageEmbedder & CIE-Lab Grid — Zero UI Clutter)

### Key Features

- **The Great Wall of China 3D Arena**
  - Crenellated stone battlements, red palace lanterns, ceremonial Paifang archways, watchtowers, Chinese mountain pines, rolling emerald hills, and rising Kongming sky lanterns.
  - 3-stage atmospheric sky progression (**Dawn → Sunset → Starlight Lantern Festival**) culminating in the **Golden Dragon Finale** with searchlights, sunburst, and fireworks.
  - 8 traditional Chinese wall skins (Crimson Clouds, Blue Porcelain, Jade Bamboo, Sunset Silk, Imperial Gate, Great Wall Brick, Festival Band, Golden Dragon), **Mystery Box reveal walls**, **Twin Mirror walls**, **Wooden Kite 6-star airdrop (catch stars with your hands)**, and **Great Wall Drum Parade**.

- **Dynamic Cutout Walls (2D Capsule SDF + Marching Squares)**
  - Real-time beveled double-door cutout geometry generated from 24 pose silhouettes; doors swing open on pass and fall backward on miss.
  - Per-limb glowing match feedback (Left Arm / Body / Right Arm) transitioning from emerald green to blazing gold, plus a radial floor Perfect countdown ring and **Early Hold Perfect `1.5×` speed haste**.

- **Responsive 33-Point Full-Body Hybrid Tracking + Magnetic Snap (`v2.3`)**
  - Powered by self-hosted **MediaPipe Pose Landmarker `Full` (9.4 MB, default) & `Lite` (5.8 MB, power-saving)** running in a dedicated ES Web Worker with adaptive **30 FPS GPU pacing** and Cache API persistent storage.
  - **Hybrid 33-Landmark Engine**: Tracks head, spine, arms, **palm-fused hands (17–22)**, **real hips (23–24)**, and **knees/ankles/feet (25–32)** — drives real 3D legs live when your lower body is in frame, and seamlessly falls back to upper-body mode when playing close to a desk!
  - **Zero-Lag Sensitivity**: Combines **One-Euro Adaptive Filtering** (rock-solid when still, zero lag on fast swings) with **3D metric `worldLandmarks`** arm matching (resisting 2D camera foreshortening) and a full 33-point glowing skeleton preview.
  - **Silent Always-On Deep CNN Player Lock (`v2.5`)**: Powered by self-hosted **MediaPipe `ImageEmbedder` (`mobilenet_v3_small.tflite`, 4.1 MB)** running inside the Pose Worker — freezes up to 4 reference keyframes (1024-D Face+Head embedding, 1024-D Upper-Body embedding, and 3×3 CIE-Lab color grid) on calibration with zero on-screen button clutter. Even if a bystander wearing similar dark clothes steps in while you grab water, they are strictly blocked (rendered as a subtle dashed gray ghost) and control seamlessly snaps back to you the moment you return!

- **1P Solo & 2P Split-Screen Simultaneous Versus + Endless Mode (`∞`)**
  - **Single webcam tracks both players simultaneously** (`numPoses: 2`, left half P1 vs right half P2).
  - Flexible durations: **60s / 90s / 120s** timed matches or **Unlimited (`∞`) Endless Mode** with continuous sky mood cycling and on-demand Finish & Scoreboard.
  - Deterministic seeded PRNG guarantees both players face the **exact same wall sequence** for fair competition, with live score lead banner and a Winner Podium summary.

- **5 Selectable Heroes + Custom `.glb` Character Studio**
  - **Classic Pose Hero (Default)**: High-contrast chunky arms & bright cuffs for crystal-clear pose readability.
  - **Terracotta Warrior (秦始皇兵马俑)**, **Sun Wukong (齐天大圣 · 孙悟空)**, **Ultraman (光之巨人 · 奥特曼)**, and **Iron Man Mark 85 (漫威钢铁侠)**.
  - **Optional Realistic PBR `.glb` & Custom Model Import**: Built-in `Michelle.glb` / `Soldier.glb` plus drag-and-drop **Blender / Mixamo `.glb`** support with full-body real-time 3D skeleton IK retargeting.

- **Interactive 24-Pose Beginner Tutorial & Rock-Solid Pose Recognition (`v2.1` / `v2.2`)**
  - Practice all 24 Great Wall poses one by one in a pressure-free stationary 3D arena with clear left/right Chinese coaching hints, real-time limb checkmarks, and a 24-step progress tracker before jumping straight into a live match.
  - **v2.2 Tracking Upgrade**: Decoupled standing baseline from shoulder-width scaling (eliminating false squat lockouts when stepping closer/farther), added automatic steady-standing height recovery, anatomical 90°-elbow recognition for `ROBOT DANCE` / `SUPERSTRONG`, and a 1-click **Recalibrate Posture (`重校站姿`, shortcut `R`)** button.
- **Account System & Endless Ranked Top 10 Leaderboard (`v2.0` / `v2.1`)**
  - **Local Account Register/Login** (PBKDF2-SHA256 salted password hashes, 30-day HttpOnly session cookie) + **Google / Gmail One-Click Sign-In** (Google Identity Services ID token verification).
  - Guests can jump right into timed 60s/90s/120s play; **Unlimited (`∞`) Ranked Mode** with webcam tracks your scores on the live **Homepage Top 10 Leaderboard** (switch between **Best Single Run** and **Cumulative Total Score**; in 2P Split-Screen, the higher score of the two players is automatically submitted!).
  - Powered by a zero-dependency Python 3 + SQLite WAL backend (`server/app.py`, ~20 MB RAM).

- **Guofeng EDM Soundtrack & Performance Mode**
  - Randomized-start, round-robin cycling Chinese traditional + EDM background music with boosted, compressed Web Audio procedural SFX.
  - 1-click **Turbo 60fps Mode (`极速流畅`)** (auto-enabled on macOS & auto-triggered if FPS dips) keeps older Macs and laptops running smoothly.

### Controls

| Mode | Camera Controls | Keyboard Quick-Play |
| :--- | :--- | :--- |
| **1P Solo** | Stand in frame & mirror the wall silhouette; cross hands overhead to pause | Hold `Space` to strike pose / catch stars · `W/A/S/D` or Arrow keys to jump/lean/squat · `P`/`Esc` pause |
| **2P Versus** | P1 stands on left half, P2 stands on right half of the same webcam | **P1**: `Space` + `W/A/S/D` · **P2**: `Enter` + `↑/←/↓/→` · `P`/`Esc` pause |

### Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite 6
- **3D Engine**: Three.js (custom curved-world & Fresnel shaders, SDF + Marching Squares wall generator, InstancedMesh arena, full-body GLTF skeleton IK)
- **Vision / AI**: `@mediapipe/tasks-vision` (`PoseLandmarker`, self-hosted WASM + `pose_landmarker_lite.task`, Cache API persistent storage)
- **Audio**: Web Audio API procedural pentatonic SFX + HTML5 Audio cycling BGM player

### Run Locally

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```

---

## 中文

**长城穿墙秀（Great Wall Pose Rush）** 是一款基于浏览器的 **3D 摄像头体感穿墙健身游戏**，以**中国万里长城**为核心主题，支持 **单人闯关（1P）** 与 **单摄像头双人分屏同时竞赛（2P）**，打开 Windows 或 macOS 浏览器即可零安装开玩。

- **在线体验（HTTPS）**：https://dongxu.is-a.dev/pose-rush/
- **版本**：`v2.5`（静默默认开启的 MobileNetV3 深度神经网络「刷脸 + 躯干 + Lab色彩」防抢号锁人，界面零冗余按钮）

### 核心特色

- **中国万里长城 3D 动态舞台**
  - 蜿蜒城垛、红金飞檐牌坊、烽火台、迎客松、连绵翠绿群山与冉冉升空的孔明灯。
  - 3 阶段天空光影演进（**晨曦长城 → 落日雄关 → 星空灯会**），终局触发 **金龙盛典**（探照灯、金色日芒与烟花彩带）。
  - 8 款国风墙面皮肤（朱红祥云、青花瓷、竹海青玉、晚霞绫罗、宫门金钉、长城青砖、鼓乐红绸、金龙腾飞），包含 **神秘锦盒拆封墙**、**孪生镜像墙**、**木鸢飞舟 6 星降落伞空投（伸手抓福星）** 与 **长城鼓乐仪仗队**。

- **24 套招式 + 实时 SDF 镂空对开门墙板**
  - 基于 2D 胶囊有向距离场（SDF）+ Marching Squares 动态切割出人体轮廓倒角双开门；过关时向两侧优雅弹开，失败时向后倾倒。
  - 左臂 / 身姿 / 右臂独立翠绿 → 鎏金发光反馈、脚底圆形 Perfect 蓄力倒计时环、以及 **提前锁定 Perfect 触发 `1.5×` 加速穿墙**。

- **33 点全身自适应高精度体感 + 零延迟灵敏度引擎（`v2.3`）**
  - 本地自托管 **MediaPipe `Full` 高精度模型（9.4 MB，默认）** 与 **`Lite` 轻量模型（5.8 MB，老 Mac 省电）**，支持一键切换；在独立 Web Worker 中按显卡性能动态解锁至 **30 FPS 实时采样**，配合 Cache API 磁盘缓存与大厅预热秒开。
  - **33 点全身混合追踪**：融合头颈脊柱、双臂、**手掌三角兜底（17–22 点）**、**真实骨盆深蹲判定（23–24 点）** 与 **大腿/小腿/双脚（25–32 点）** —— 拍到腿时真腿实时联动 3D 角色，桌面近距半身入画时无缝兼容，不强迫退很远。
  - **灵敏度倍增**：引入 VR/动捕行业标配 **One-Euro Filter（一欧元自适应滤波）** 实现静止不抖、快动作零拖影，并融合 **3D 真实米制 `worldLandmarks`** 抵抗镜头透视缩短，右下角实时渲染完整 33 点柔光骨架。
  - **静默默认「深度 CNN 刷脸+躯干」防抢号锁人（`v2.5`）**：在独立 Worker 内本地自托管 **MediaPipe `ImageEmbedder`（MobileNetV3，4.1 MB）**，校准完成瞬间自动冻结 4 帧 1024 维人脸+上半身深度特征向量与 3×3 CIE-Lab 色彩网格，**默认自动生效、不在屏幕堆砌按钮**。哪怕旁人穿同色深色外套闯入镜头也会被严格拦截（小窗仅显示淡灰虚线），你喝完水走回镜头即刻无缝接回控制权。

- **单人 / 双人分屏同台竞技 + 不限时无尽模式（`∞`）**
  - **单摄像头自动双人分区追踪**（`numPoses: 2`，左半屏 P1 vs 右半屏 P2）。
  - 支持 **60秒 / 90秒 / 120秒** 限时挑战与 **不限时（`∞`）无尽模式**（天色昼夜循环、随时点击「结束结算」查看完整战绩）。
  - 双方共享相同随机种子，迎击完全一致的墙面招式序列，顶部实时播报领先分差，局末展示双人冠亚军颁奖台。

- **5 款内置特色人物 + 自定义 `.glb` 角色工坊**
  - 默认采用 **原版体感健将**（手臂粗壮高对比、辨识度最高），可随时一键切换：**秦始皇兵马俑**、**齐天大圣 · 孙悟空**、**光之巨人 · 奥特曼**、**漫威钢铁侠 · Mk85**。
  - 额外内置写实骨骼模型（`Michelle.glb` / `Soldier.glb`）并支持拖拽导入自定义 **Blender / Mixamo `.glb`** 模型（全身实时 3D 骨骼 IK 联动）。

- **24 招沉浸式新手指引与高精度体感容错（`v2.1` / `v2.2`）**
  - 零时间压力的 3D 静态教学墙：逐招演示并附带明确区分左右手的中文动作要领，全部 24 招练对通关后一键无缝开启正式挑战（也支持单招跳过或随时直接开战）。
  - **v2.2 体感识别升级**：站姿基线与肩宽缩放解耦（彻底解决靠近/退后导致角色卡死深蹲、站姿永远不合格的问题），新增稳定站立自动回正、针对「机关木偶 / 大侠霸气」等屈肘招式的 90° 肘腕几何辅助识别，以及一键 **重校站姿（快捷键 `R`）** 按钮。
- **账号体系与不限时天梯积分榜 Top 10（`v2.0` / `v2.1`）**
  - 支持 **本地账号注册/登录**（PBKDF2-SHA256 加盐哈希 + 30 天 HttpOnly Cookie 免登录）以及 **Google / Gmail 一键登录**（服务端校验 Google ID Token）。
  - 游客可直接体验 60/90/120 秒限时模式；登录用户使用摄像头开启 **不限时 ∞ 天梯挑战**，结算成绩自动上报并实时登上首页 **Top 10 天梯榜**（支持切换「单局巅峰」与「累计总分」双榜；**双人分屏天梯自动取两人中更高分计入榜单**并标注「双人」徽章）。
  - 后端采用零第三方依赖的轻量 Python 3 + SQLite WAL（`server/app.py`，常驻仅占约 20 MB 内存）。

- **国风电音 BGM + 老电脑 60fps 极速模式**
  - 内置两首国风电音 BGM，每局随机抽选开场曲目并自动轮询循环播放，配合增强动态压缩的五声音阶交互音效。
  - 右上角提供一键 **⚡ 极速流畅模式**（macOS 默认开启，帧率偏低时也会自动触发），老 Mac 与核显笔记本同样稳跑 60 FPS。

### 操作说明

| 模式 | 摄像头体感操作 | 键盘快速试玩 |
| :--- | :--- | :--- |
| **单人闯关 (1P)** | 站入画面摆出墙面剪影即可穿墙；双手头顶交叉暂停 | 按住 `空格` 摆招/抓福星 · `W/A/S/D` 或方向键跳/侧倾/蹲 · `P`/`Esc` 暂停 |
| **双人竞赛 (2P)** | P1 站镜头左半区，P2 站镜头右半区同屏竞技 | **P1**：`空格` + `W/A/S/D` · **P2**：`回车` + `↑/←/↓/→` · `P`/`Esc` 暂停 |

### 本地运行

```bash
npm install
npm run dev
```

生产构建：

```bash
npm run build
```

### License

MIT
