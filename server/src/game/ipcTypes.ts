import type { MapDefKey } from "../../../shared/defs/mapDefs.ts";
import type { TeamMode } from "../../../shared/gameConfig.ts";
import type { FindGamePrivateBody, ServerGameConfig } from "../utils/types.ts";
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
    commanderName?: string;
    botLabel?: string;
}

export interface LiveFactionStats {
    teamId: number;
    alive: number;
    downed: number;
    dead: number;
    total: number;
    kills: number;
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
    botBattleRoomCode?: string;
    factionStats?: LiveFactionStats[];
}

export enum ProcessMsgType {
    Create,
    KeepAlive,
    UpdateData,
    AddJoinToken,
    AddSpectateToken,
    UpdatePerf,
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

export type ProcessMsg =
    | CreateGameMsg
    | KeepAliveMsg
    | UpdateDataMsg
    | AddJoinTokenMsg
    | AddSpectateTokenMsg
    | UpdatePerfMsg;
