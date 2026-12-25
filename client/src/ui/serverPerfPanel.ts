import { api } from "../api.ts";

interface ServerPerfConfig {
    maxConcurrentGames: number;
    fairModeSlots: boolean;
    maxProcessReuses: number;
    minIdleProcs: number;
    keepAliveTimeoutMs: number;
    closeRoomWhenNoRl?: boolean;
}

interface ServerPerfStats {
    activeGames: number;
    effectiveMaxGames: number;
    totalProcs: number;
    idleProcs: number;
    freePorts: number;
    maxPorts: number;
    totalPlayers: number;
    recycledTotal: number;
    gamesByMode?: { solo?: number; duo?: number; squad?: number };
    gameServerRssMb?: number;
    apiServerRssMb?: number;
}

interface ServerPerfResponse {
    ok: boolean;
    config?: ServerPerfConfig;
    stats?: ServerPerfStats;
    error?: string;
}

const PRESETS: Record<string, Partial<ServerPerfConfig>> = {
    balanced: {
        maxConcurrentGames: 6,
        fairModeSlots: true,
        maxProcessReuses: 10,
        minIdleProcs: 1,
        keepAliveTimeoutMs: 25000,
        closeRoomWhenNoRl: false,
    },
    overnight: {
        maxConcurrentGames: 4,
        fairModeSlots: true,
        maxProcessReuses: 8,
        minIdleProcs: 1,
        keepAliveTimeoutMs: 30000,
        closeRoomWhenNoRl: true,
    },
    off: {
        maxConcurrentGames: 0,
        fairModeSlots: false,
        maxProcessReuses: 0,
        minIdleProcs: 3,
        keepAliveTimeoutMs: 25000,
        closeRoomWhenNoRl: false,
    },
};

export class ServerPerfPanel {
    private panelEl: HTMLElement | null;
    private badgeEl: HTMLElement | null;
    private roomsEl: HTMLElement | null;
    private playersEl: HTMLElement | null;
    private ramEl: HTMLElement | null;
    private enableMaxGamesEl: HTMLInputElement | null;
    private maxGamesEl: HTMLInputElement | null;
    private fairModesEl: HTMLInputElement | null;
    private closeNoRlEl: HTMLInputElement | null;
    private enableRecycleEl: HTMLInputElement | null;
    private maxReusesEl: HTMLInputElement | null;
    private minIdleEl: HTMLInputElement | null;
    private keepAliveEl: HTMLInputElement | null;
    private applyBtn: HTMLButtonElement | null;
    private msgEl: HTMLElement | null;

    private dirty = false;
    private initialized = false;
    private pollTimer: number | null = null;
    private isMenuVisible: () => boolean;

    constructor(isMenuVisible: () => boolean) {
        this.isMenuVisible = isMenuVisible;
        this.panelEl = document.getElementById("arena-tools-panel");
        this.badgeEl = document.getElementById("perf-live-badge");
        this.roomsEl = document.getElementById("perf-stat-rooms");
        this.playersEl = document.getElementById("perf-stat-players");
        this.ramEl = document.getElementById("perf-stat-ram");
        this.enableMaxGamesEl = document.getElementById("perf-enable-max-games") as HTMLInputElement | null;
        this.maxGamesEl = document.getElementById("perf-max-games") as HTMLInputElement | null;
        this.fairModesEl = document.getElementById("perf-fair-modes") as HTMLInputElement | null;
        this.closeNoRlEl = document.getElementById("perf-close-no-rl") as HTMLInputElement | null;
        this.enableRecycleEl = document.getElementById("perf-enable-recycle") as HTMLInputElement | null;
        this.maxReusesEl = document.getElementById("perf-max-reuses") as HTMLInputElement | null;
        this.minIdleEl = document.getElementById("perf-min-idle") as HTMLInputElement | null;
        this.keepAliveEl = document.getElementById("perf-keepalive") as HTMLInputElement | null;
        this.applyBtn = document.getElementById("btn-perf-apply") as HTMLButtonElement | null;
        this.msgEl = document.getElementById("perf-status-msg");

        if (!this.panelEl) return;

        this._bindEvents();
        void this.refresh(true);
        this.pollTimer = window.setInterval(() => {
            if (this.isMenuVisible()) {
                void this.refresh(false);
            }
        }, 3000);
    }

    private _syncDisabledStates() {
        const limOn = this.enableMaxGamesEl ? this.enableMaxGamesEl.checked : true;
        if (this.maxGamesEl) this.maxGamesEl.disabled = !limOn;
        if (this.fairModesEl) this.fairModesEl.disabled = !limOn;
        const recOn = this.enableRecycleEl ? this.enableRecycleEl.checked : true;
        if (this.maxReusesEl) this.maxReusesEl.disabled = !recOn;
    }

    private _bindEvents() {
        const inputs = [
            this.enableMaxGamesEl,
            this.maxGamesEl,
            this.fairModesEl,
            this.closeNoRlEl,
            this.enableRecycleEl,
            this.maxReusesEl,
            this.minIdleEl,
            this.keepAliveEl,
        ];
        for (const el of inputs) {
            if (!el) continue;
            el.addEventListener("input", () => {
                this._syncDisabledStates();
                this.dirty = true;
                this._setMsg("Chưa lưu thay đổi.", "warn");
            });
            el.addEventListener("change", () => {
                this._syncDisabledStates();
                this.dirty = true;
                this._setMsg("Chưa lưu thay đổi.", "warn");
            });
        }

        // Extensible tab switcher for future tools inside #arena-tools-panel
        const tabsWrap = document.getElementById("arena-panel-tabs");
        if (tabsWrap && this.panelEl) {
            tabsWrap.addEventListener("click", (ev) => {
                const target = (ev.target as HTMLElement | null)?.closest(".arena-tab") as HTMLElement | null;
                if (!target || !target.dataset.tab || !this.panelEl) return;
                const tabId = target.dataset.tab;
                tabsWrap.querySelectorAll(".arena-tab").forEach((t) => {
                    t.classList.toggle("active", (t as HTMLElement).dataset.tab === tabId);
                });
                this.panelEl.querySelectorAll(".arena-panel-body").forEach((body) => {
                    const b = body as HTMLElement;
                    b.style.display = b.dataset.panel === tabId ? "" : "none";
                });
            });
        }

        // Preset buttons
        this.panelEl?.querySelectorAll(".perf-preset-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                const key = (btn as HTMLElement).dataset.preset || "";
                const preset = PRESETS[key];
                if (!preset) return;
                this._applyConfigToInputs(preset as ServerPerfConfig);
                this.dirty = true;
                this._setMsg("Đã nạp preset — bấm Áp dụng & Lưu.", "warn");
            });
        });

        this.applyBtn?.addEventListener("click", () => {
            void this.save();
        });
    }

    private _applyConfigToInputs(cfg: ServerPerfConfig) {
        if (cfg.maxConcurrentGames !== undefined) {
            const on = cfg.maxConcurrentGames > 0;
            if (this.enableMaxGamesEl) this.enableMaxGamesEl.checked = on;
            if (this.maxGamesEl && on) this.maxGamesEl.value = String(cfg.maxConcurrentGames);
        }
        if (this.fairModesEl && cfg.fairModeSlots !== undefined) {
            this.fairModesEl.checked = Boolean(cfg.fairModeSlots);
        }
        if (this.closeNoRlEl && cfg.closeRoomWhenNoRl !== undefined) {
            this.closeNoRlEl.checked = Boolean(cfg.closeRoomWhenNoRl);
        }
        if (cfg.maxProcessReuses !== undefined) {
            const recOn = cfg.maxProcessReuses > 0;
            if (this.enableRecycleEl) this.enableRecycleEl.checked = recOn;
            if (this.maxReusesEl && recOn) this.maxReusesEl.value = String(cfg.maxProcessReuses);
        }
        if (this.minIdleEl && cfg.minIdleProcs !== undefined) {
            this.minIdleEl.value = String(cfg.minIdleProcs);
        }
        if (this.keepAliveEl && cfg.keepAliveTimeoutMs !== undefined) {
            this.keepAliveEl.value = String(Math.round(cfg.keepAliveTimeoutMs / 1000));
        }
        this._syncDisabledStates();
    }

    private _renderStats(data: ServerPerfResponse) {
        if (!data.ok || !data.stats) {
            if (this.badgeEl) {
                this.badgeEl.textContent = "Offline";
                this.badgeEl.className = "arena-panel-badge offline";
            }
            return;
        }
        const s = data.stats;
        if (this.badgeEl) {
            this.badgeEl.textContent = "Online";
            this.badgeEl.className = "arena-panel-badge online";
        }
        if (this.roomsEl) {
            const bm = s.gamesByMode || {};
            this.roomsEl.textContent = `${s.activeGames} / ${s.effectiveMaxGames}`;
            this.roomsEl.title = `Solo: ${bm.solo || 0} | Duo: ${bm.duo || 0} | Squad: ${bm.squad || 0} | Tái chế: ${s.recycledTotal || 0}`;
        }
        if (this.playersEl) {
            this.playersEl.textContent = String(s.totalPlayers ?? 0);
        }
        if (this.ramEl) {
            const totalMb = (s.gameServerRssMb || 0) + (s.apiServerRssMb || 0);
            this.ramEl.textContent = totalMb > 0 ? `${totalMb} MB` : "—";
            this.ramEl.title = `GameServer: ${s.gameServerRssMb || 0} MB | ApiServer: ${s.apiServerRssMb || 0} MB`;
        }
    }

    private _setMsg(text: string, tone: "" | "ok" | "warn" | "err" = "") {
        if (!this.msgEl) return;
        this.msgEl.textContent = text;
        this.msgEl.className = tone ? `perf-status-msg ${tone}` : "perf-status-msg";
    }

    async refresh(forceInputs = false) {
        try {
            const res = await fetch(api.resolveUrl("/api/server_perf"), { cache: "no-store" });
            const data = (await res.json()) as ServerPerfResponse;
            this._renderStats(data);
            if (data.config && (forceInputs || !this.initialized || !this.dirty)) {
                this._applyConfigToInputs(data.config);
                this.initialized = true;
            }
        } catch {
            if (this.badgeEl) {
                this.badgeEl.textContent = "Offline";
                this.badgeEl.className = "arena-panel-badge offline";
            }
        }
    }

    async save() {
        const limOn = this.enableMaxGamesEl ? this.enableMaxGamesEl.checked : true;
        const recOn = this.enableRecycleEl ? this.enableRecycleEl.checked : true;
        const payload = {
            maxConcurrentGames: limOn ? Math.max(1, Math.min(64, parseInt(this.maxGamesEl?.value || "6", 10) || 6)) : 0,
            fairModeSlots: limOn ? Boolean(this.fairModesEl?.checked) : false,
            closeRoomWhenNoRl: Boolean(this.closeNoRlEl?.checked),
            maxProcessReuses: recOn ? Math.max(1, Math.min(200, parseInt(this.maxReusesEl?.value || "10", 10) || 10)) : 0,
            minIdleProcs: Math.max(0, Math.min(8, parseInt(this.minIdleEl?.value || "1", 10) || 0)),
            keepAliveTimeoutMs: Math.max(10, Math.min(120, parseInt(this.keepAliveEl?.value || "25", 10) || 25)) * 1000,
            persist: true,
        };
        this._setMsg("Đang áp dụng...", "warn");
        try {
            const res = await fetch(api.resolveUrl("/api/server_perf"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const data = (await res.json()) as ServerPerfResponse;
            if (!res.ok || !data.ok) {
                this._setMsg(`Lỗi: ${data.error || res.status}`, "err");
                return;
            }
            this.dirty = false;
            this.initialized = true;
            if (data.config) this._applyConfigToInputs(data.config);
            this._renderStats(data);
            this._setMsg("Đã áp dụng ngay & lưu cấu hình!", "ok");
        } catch {
            this._setMsg("Không kết nối được server API.", "err");
        }
    }

    dispose() {
        if (this.pollTimer !== null) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }
}
