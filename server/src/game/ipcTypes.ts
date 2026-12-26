import type { MapDefKey } from "../../../shared/defs/mapDefs.ts";
import type { TeamMode } from "../../../shared/gameConfig.ts";
import type { CommanderActionPrivateBody, FindGamePrivateBody, ServerGameConfig } from "../utils/types.ts";
import type { SpectateTokenData } from "./game.ts";

export interface LiveGasData {
    mode: number;
    currentPos: { x: number; y: number };
    currentRad: number;
    posNew: { x: number; y: number };
    radNew: number;
}

export interface LivePlayerData {
    id: number;
    userId: string | null;
    name: string;
    disconnected: boolean;
    teamId: number;
    groupId: number;
    pos: { x: number; y: number };
    health: number;
    kills: number;
    layer: number;
    weapon: string;
    downed?: boolean;
    commanderId?: string;
    commanderName?: string;
    botUnitId?: string;
    botLabel?: string;
    isWarGeneral?: boolean;
    scope?: string;
    zoom?: number;
    visionRad?: number;
    occupiedBuildingId?: number;
    inBush?: boolean;
    inSmoke?: boolean;
    recentlyFired?: boolean;
    dir?: { x: number; y: number };
    order?: {
        orderId: number;
        stance: "attack_move" | "force_march" | "hold";
        x: number;
        y: number;
        radius: number;
    } | null;
}

export interface DeploymentZoneData {
    factionId: number;
    shape: "aabb" | "circle";
    min?: { x: number; y: number };
    max?: { x: number; y: number };
    center?: { x: number; y: number };
    rad?: number;
    forwardDir: { x: number; y: number };
}

export interface CommanderGameState {
    phase: "deployment" | "combat" | "finished";
    deployTimeLeft: number;
    readyCommanders: string[];
    deploymentZones: DeploymentZoneData[];
    airdrops: Array<{ id: number; pos: { x: number; y: number }; landed: boolean }>;
    smokes: Array<{ pos: { x: number; y: number }; rad: number; layer: number }>;
}

export interface LiveFactionStats {
    teamId: number;
    alive: number;
    downed: number;
    dead: number;
    total: number;
    kills: number;
    damageDealt?: number;
    generalsAlive?: number;
    generalsTotal?: number;
}

export interface MatchCommanderSummary {
    teamId: number;
    commanderId: string;
    commanderName: string;
    generalName?: string;
    generalKills: number;
    generalDamage: number;
    generalAlive: boolean;
    hasGeneral: boolean;
    botKills: number;
    botDamage: number;
    botsAlive: number;
    botsTotal: number;
    totalKills: number;
    totalDamage: number;
    bestBotName: string;
    bestBotKills: number;
    bestBotDamage: number;
}

export interface MatchUnitSummary {
    id: number;
    name: string;
    botLabel: string;
    teamId: number;
    commanderId: string;
    commanderName: string;
    isWarGeneral: boolean;
    kills: number;
    damageDealt: number;
    damageTaken: number;
    timeAlive: number;
    dead: boolean;
    weapon: string;
}

export interface MatchSummaryData {
    durationSec: number;
    mapName: string;
    battleMode: "war_general" | "commander" | "normal" | "custom";
    endReason: string;
    fallenGeneralFactionId: number;
    commanders: MatchCommanderSummary[];
    topUnits: MatchUnitSummary[];
}

export interface LiveMapLayout {
    mapName: string;
    seed: number;
    width: number;
    height: number;
    shoreInset: number;
    grassInset: number;
    rivers: Array<{
        width: number;
        looped: boolean;
        points: Array<{ x: number; y: number }>;
    }>;
    places: Array<{
        name: string;
        pos: { x: number; y: number };
    }>;
    groundPatches: Array<{
        bound: any;
        color: number;
        roughness: number;
        offsetDist: number;
        order?: number;
        useAsMapShape?: boolean;
    }>;
    objects: Array<{
        pos: { x: number; y: number };
        scale: number;
        type: string;
        ori: number;
    }>;
}

export interface GameData {
    id: string;
    teamMode: TeamMode;
    mapName: MapDefKey;
    canJoin: boolean;
    aliveCount: number;
    startedTime: number;
    stopped: boolean;
    timeRunning: number;
    mapWidth: number;
    mapHeight: number;
    gas: LiveGasData;

    livingPlayers: LivePlayerData[];
    mapLayout?: LiveMapLayout;
    over?: boolean;
    winningTeamId?: number;
    endReason?: string;
    fallenGeneralFactionId?: number;
    botBattleRoomCode?: string;
    battleMode?: "war_general" | "commander" | "normal" | "custom";
    commanderState?: CommanderGameState;
    factionStats?: LiveFactionStats[];
    matchSummary?: MatchSummaryData;
    smokes?: Array<{ pos: { x: number; y: number }; rad: number; layer: number }>;
    airdrops?: Array<{ id: number; pos: { x: number; y: number }; landed: boolean }>;
}

export enum ProcessMsgType {
    Create,
    KeepAlive,
    UpdateData,
    AddJoinToken,
    AddSpectateToken,
    UpdatePerf,
    CommanderAction,
}

export interface CreateGameMsg {
    type: ProcessMsgType.Create;
    config: ServerGameConfig;
    id: string;
    closeRoomWhenNoRl?: boolean;
    closeRoomWatchName?: string;
}

export interface UpdatePerfMsg {
    type: ProcessMsgType.UpdatePerf;
    closeRoomWhenNoRl: boolean;
    closeRoomWatchName?: string;
}

export interface KeepAliveMsg {
    type: ProcessMsgType.KeepAlive;
}

export interface UpdateDataMsg extends GameData {
    type: ProcessMsgType.UpdateData;
}

export interface AddJoinTokenMsg {
    type: ProcessMsgType.AddJoinToken;
    autoFill: boolean;
    tokens: FindGamePrivateBody["playerData"];
}

export interface AddSpectateTokenMsg {
    type: ProcessMsgType.AddSpectateToken;
    token: string;
    data: SpectateTokenData;
}

export interface CommanderActionMsg {
    type: ProcessMsgType.CommanderAction;
    payload: CommanderActionPrivateBody;
}

export type ProcessMsg =
    | CreateGameMsg
    | KeepAliveMsg
    | UpdateDataMsg
    | AddJoinTokenMsg
    | AddSpectateTokenMsg
    | UpdatePerfMsg
    | CommanderActionMsg;
