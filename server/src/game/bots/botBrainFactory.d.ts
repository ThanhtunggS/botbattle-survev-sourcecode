export interface ServerBotHostEnv {
    window?: {
        innerWidth: number;
        innerHeight: number;
        [key: string]: unknown;
    };
    document?: {
        getElementById: (id: string) => null;
        querySelector: (sel: string) => null;
        querySelectorAll: (sel: string) => never[];
        addEventListener: () => void;
    };
    localStorage?: {
        getItem: (key: string) => string | null;
        setItem: (key: string, value: string) => void;
        removeItem: (key: string) => void;
    };
}

export interface ServerBotGlobalState {
    __serverMode?: boolean;
    activePlayer?: unknown;
    onServerTapKey?: (keyCode: number) => void;
    onServerUseItem?: (item: string) => boolean;
    app: unknown;
    game: unknown;
    input: {
        keys: Record<number, boolean>;
        keysOld: Record<number, boolean>;
        mousePos: { x: number; y: number };
        mouseButtons: Record<number, boolean>;
        mouseButtonsOld: Record<number, boolean>;
    } | null;
    inputBinds: unknown;
    playerBarn: unknown;
    lootBarn: unknown;
    map: unknown;
    gas: unknown;
    bulletBarn: unknown;
    projectileBarn: unknown;
    airdropBarn: unknown;
    emoteBarn?: unknown;
    teamPings?: Array<{
        id: string;
        type: string;
        pos: { x: number; y: number };
        playerId: number;
        receivedAt: number;
    }>;
    camera: unknown;
    matchGeneration: number;
}

export interface ServerBotConfig {
    enabled: boolean;
    gunAimAssist: boolean;
    autoFire: boolean;
    fullAssist: boolean;
    allAutomatic: boolean;
    allAutoHuntEnemies: boolean;
    allAutoHealRetreat: boolean;
    allAutoBreakContainers: boolean;
    allAutoAutoScope: boolean;
    allAutoStayNearTeam: boolean;
    allAutoAutoRejoin: boolean;
    allAutoShowObstacles: boolean;
    botInteraction: boolean;
    emoteInteraction: boolean;
    pingInteraction: boolean;
    soleHunter: boolean;
    targetHunter: boolean;
    soleHunterNames: string[];
    soleHunterSeededIExe: boolean;
    spareListNames: string[];
    [key: string]: unknown;
}

export interface ServerBotBrainInstance {
    config: ServerBotConfig;
    state: Record<string, unknown>;
    SURVEV_GLOBAL: ServerBotGlobalState;
    saveConfig: () => void;
    setCombatMode: (mode: string) => void;
    shSetHunterMode: (mode: "sole" | "target" | "none") => void;
    reset: () => void;
    tick: (now?: number) => boolean;
}

export function createServerBotBrain(hostEnv?: ServerBotHostEnv): ServerBotBrainInstance;
