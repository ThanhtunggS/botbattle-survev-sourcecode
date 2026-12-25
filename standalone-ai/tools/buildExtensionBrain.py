#!/usr/bin/env python3
"""
Standalone Extension Brain Builder
Reads the exact untouched AI & assist modules from ~/survev_freefireaim_extension
and emits a per-bot isolated factory module:
  standalone-ai/ai/extensionBrainFactory.mjs
Zero modifications to ~/survev_freefireaim_extension or server/src/game/bots/*.
"""

import os
import re
import sys

EXT_ROOT = os.path.abspath("/home/tung/survev_freefireaim_extension")
OUT_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "ai", "extensionBrainFactory.mjs")
)

CORE_MODULES = [
    "src/guards.js",
    "src/math/geometry.js",
    "src/math/hitboxes.js",
    "src/config/config.js",
    "src/core/state.js",
    "src/data/weapons.js",
    "src/data/obstaclesData.js",
    "src/data/structuresData.js",
    "src/core/hooks.js",
    "src/core/kinematics.js",
    "src/core/obstacles.js",
    "src/sole_hunter/soleHunter.js",
    "src/ballistics/intercept.js",
    "src/ricochet/segments.js",
    "src/ricochet/analytical.js",
    "src/ricochet/sectorSweep.js",
    "src/ricochet/predictor.js",
    "src/aim/smoothing.js",
    "src/aim/controller.js",
    "src/aim/autoFire.js",
    "src/aim/fullAssist.js",
    "src/aim/enemySight.js",
    "src/ai/sense.js",
    "src/ai/worldMemory.js",
    "src/ai/utilityScale.js",
    "src/ai/priorityMatrix.js",
    "src/ai/tourPlanner.js",
    "src/ai/navigator.js",
    "src/ai/movementController.js",
    "src/ai/actionController.js",
    "src/ai/brain.js",
    "src/loot/autoLoot.js",
    "src/bot_interaction/emote_interaction.js",
    "src/bot_interaction/ping_interaction.js",
    "src/bot_interaction/bot_interaction.js",
    "src/render/trajectory.js",
    "src/ui/autoReload.js",
]

COMPANION_SCRIPTS = [
    "survev_melee_assist.js",
    "survev_frag_assist.js",
]


def strip_module_syntax(code: str) -> str:
    code = re.sub(
        r"^\s*import\s+(?:[\s\S]*?\s+from\s+)?['\"][^'\"]+['\"];?\s*$",
        "",
        code,
        flags=re.MULTILINE,
    )
    code = re.sub(
        r"^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)",
        "",
        code,
        flags=re.MULTILINE,
    )
    code = re.sub(r"^\s*export\s+default\s+", "", code, flags=re.MULTILINE)
    return code


def validate_syntax_balance(code: str, label: str) -> bool:
    counts = {"{": 0, "}": 0, "(": 0, ")": 0, "[": 0, "]": 0}
    in_str = None
    in_line_comment = False
    in_block_comment = False
    escape = False
    i = 0
    n = len(code)
    while i < n:
        ch = code[i]
        nxt = code[i + 1] if i + 1 < n else ""
        if in_line_comment:
            if ch == "\n":
                in_line_comment = False
        elif in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 1
        elif in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == in_str:
                in_str = None
        else:
            if ch == "/" and nxt == "/":
                in_line_comment = True
                i += 1
            elif ch == "/" and nxt == "*":
                in_block_comment = True
                i += 1
            elif ch in ("'", '"', "`"):
                in_str = ch
            elif ch in counts:
                counts[ch] += 1
        i += 1
    ok = (
        counts["{"] == counts["}"]
        and counts["("] == counts[")"]
        and counts["["] == counts["]"]
    )
    status = "OK" if ok else "MISMATCH"
    print(
        f"Syntax Balance for {label:<28}: {status} "
        f"({{}}: {counts['{']}/{counts['}']}, "
        f"(): {counts['(']}/{counts[')']}, "
        f"[]: {counts['[']}/{counts[']']})"
    )
    return ok


def main():
    if not os.path.isdir(EXT_ROOT):
        print(f"ERROR: Extension directory not found: {EXT_ROOT}", file=sys.stderr)
        sys.exit(1)

    chunks = []
    included = 0
    total_lines = 0
    for rel in CORE_MODULES:
        full = os.path.join(EXT_ROOT, rel)
        if not os.path.exists(full):
            print(f"ERROR: Missing required module {full}", file=sys.stderr)
            sys.exit(1)
        with open(full, "r", encoding="utf-8") as f:
            raw = f.read()
        lines = raw.count("\n") + 1
        total_lines += lines
        included += 1
        cleaned = strip_module_syntax(raw)
        chunks.append(f"\n// ==================== {rel} ====================\n{cleaned}\n")

    companion_chunks = []
    for rel in COMPANION_SCRIPTS:
        full = os.path.join(EXT_ROOT, rel)
        if not os.path.exists(full):
            print(f"ERROR: Missing companion script {full}", file=sys.stderr)
            sys.exit(1)
        with open(full, "r", encoding="utf-8") as f:
            raw = f.read()
        lines = raw.count("\n") + 1
        total_lines += lines
        included += 1
        companion_chunks.append(f"\n// ==================== {rel} ====================\n{raw}\n")

    header = """// Auto-generated by standalone-ai/tools/buildExtensionBrain.py
// Source: /home/tung/survev_freefireaim_extension (untouched original AI & assist suite)
// Runs every bot's complete extension AI (37 core modules + melee/frag assist) in an isolated closure.

export function createExtensionBotBrain(hostEnv = {}) {
  const rafQueue = [];
  let disposed = false;

  const baseWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: (el) => (el && el.style) || { display: 'none', visibility: 'hidden', opacity: '0' },
  };
  const window = hostEnv.window ? Object.assign(baseWindow, hostEnv.window) : baseWindow;

  const document = hostEnv.document || {
    body: null,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({ style: {} }),
  };

  const localStorage = hostEnv.localStorage || {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };

  function requestAnimationFrame(cb) {
    if (!disposed && typeof cb === 'function') {
      rafQueue.push(cb);
    }
    return rafQueue.length;
  }

  function showToast() {}
  function refreshDrawerToggles() {}
"""

    api_exposure = """
// ==================== Expose __SURVEV_AIM_ASSIST_API__ for companion modules ====================
window.__SURVEV_AIM_ASSIST_API__ = {
  state,
  config,
  saveConfig,
  setCombatMode,
  SURVEV_MELEE_DB,
  SURVEV_THROWABLE_DB,
  getMeleeDef,
  getThrowableDef,
  getCameraMetrics,
  worldToScreen,
  screenToWorld,
  scaleToScreen,
  getActivePlayer,
  readPlayerNet,
  readActiveLocal,
  getObstaclesList,
  getObstacleBounds,
  segmentIntersectsCollider,
  isSameLayer,
  checkBulletObstacleIntersection,
  canReflectBullets,
  setAimWorldAngle,
  syncMouseToRealCursor,
  setFireButton,
  pulseFireButton,
  setBotMoveKeys,
  releaseBotMoveKeys,
  SURVEV_KEY,
  tapKey,
  showToast,
  refreshDrawerToggles,
};
"""

    footer = """
  function drainRaf(now) {
    const count = rafQueue.length;
    for (let i = 0; i < count; i++) {
      const fn = rafQueue.shift();
      if (typeof fn === 'function') {
        try {
          fn(now);
        } catch (_) {}
      }
    }
  }

  return {
    config,
    state,
    window,
    SURVEV_GLOBAL,
    saveConfig,
    setCombatMode,
    shSetHunterMode,
    reset() {
      resetObstacleCache();
      resetKinematicsState();
      resetAimControllerState();
      resetBulletTrajectoryState();
      resetRicochetState();
      resetFullAssistCache();
      resetAllAutoOnNewMatch();
      resetBotInteraction();
      releaseAutoFire();
      releaseManualEvadeIfNeeded();
      state.projectileTrackers.clear();
      try { window.__SURVEV_MELEE_ASSIST_API__?.stopPursuit?.(); } catch (_) {}
    },
    tick(now = performance.now()) {
      if (disposed) return false;
      const ready = resolveGameRefs();
      state.hookReady = ready;
      if (!ready) return false;
      const activePlayer = getActivePlayer();
      if (!activePlayer) return false;
      const kin = updateLocalKinematics(now);
      if (!kin) {
        disengageAllAutoBot();
        releaseAutoFire();
        releaseManualEvadeIfNeeded();
        return false;
      }
      const sense = aiReadSelfSense(now);
      if (!sense) return false;
      const activeGunDef = sense.activeSlot <= 1 && sense.activeGun ? sense.activeGun.def : null;
      const enemies = collectEnemies(now, activeGunDef);

      updateRicochetPrediction(enemies, sense, now);
      updateEnemySightAndEvade(enemies);
      updateFullAssistTargeting(enemies, sense, now);
      updateAllAutomaticTargeting(sense, enemies, now);
      resolveDecisiveHoverAutoAim(enemies, sense, now);
      updateBulletTrajectoryAndObstruction(sense);
      updateAllAutomaticActions(sense, now);
      updateFullAssistFiring(sense);
      updateAutoFire(enemies, sense, now);
      checkAutoReload(sense);
      updateAutoLoot(sense, now);
      updateBotInteraction(sense, enemies, now);
      drainRaf(now);
      return true;
    },
    dispose() {
      disposed = true;
      rafQueue.length = 0;
      releaseAutoFire();
      releaseManualEvadeIfNeeded();
      releaseBotMoveKeys();
      try { window.__SURVEV_MELEE_ASSIST_API__?.stopPursuit?.(); } catch (_) {}
    },
  };
}
"""

    output = header + "".join(chunks) + api_exposure + "".join(companion_chunks) + footer
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        f.write(output)

    if not validate_syntax_balance(output, "extensionBrainFactory.mjs"):
        sys.exit(1)

    print(
        f"Wrote {OUT_PATH} ({os.path.getsize(OUT_PATH)} bytes, {included} modules, {total_lines} source lines)"
    )


if __name__ == "__main__":
    main()
