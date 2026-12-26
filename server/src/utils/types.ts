import { z } from "zod";
import type { MapDefKey } from "../../../shared/defs/mapDefs.ts";
import { TeamMode } from "../../../shared/gameConfig.ts";
import { type FindGameMatchData, type FindGamePrivateError, loadoutSchema } from "../../../shared/types/api.ts";
import { zSpectateFilter } from "../../../shared/types/moderation.ts";
import type { MatchDataTable } from "../api/db/schema.ts";

export const zUpdateRegionBody = z.object({
    regionId: z.string(),
    data: z.object({
        playerCount: z.number(),
    }),
});
export type UpdateRegionBody = z.infer<typeof zUpdateRegionBody>;

export const zSetGameModeBody = z.object({
    index: z.number(),
    team_mode: z.enum(TeamMode).optional(),
    map_name: z.string().optional(),
    enabled: z.boolean().optional(),
});

export const zSetClientThemeBody = z.object({
    theme: z.string(),
});

export interface SaveGameBody {
    matchData: (MatchDataTable & { ip: string; findGameIp: string })[];
}

export interface BotBattleFactionMeta {
    id: number;
    name: string;
    color: string;
}

export type BotBattleMode = "war_general" | "commander" | "normal" | "custom";
export type BotBattleMapSize = "default" | "large";

export interface BotBattleGameConfig {
    readonly enabled: true;
    readonly roomCode: string;
    readonly factionCount: number;
    readonly maxBotsPerFaction: number;
    readonly generalCount?: number;
    readonly matchType?: "ranked" | "casual" | "custom";
    readonly battleMode?: BotBattleMode;
    readonly mapSize?: BotBattleMapSize;
    readonly factions?: BotBattleFactionMeta[];
}

export interface ServerGameConfig {
    readonly mapName: MapDefKey;
    readonly teamMode: TeamMode;
    readonly botBattle?: BotBattleGameConfig;
}

export const zFindGamePrivateBody = z.object({
    region: z.string(),
    version: z.number(),
    autoFill: z.boolean(),
    mapName: z.string(),
    teamMode: z.number(),
    playerData: z.array(
        z.object({
            joinToken: z.string(),
            userId: z.string().nullable(),
            ip: z.string(),
            loadout: loadoutSchema.optional(),
            quests: z.array(z.string()).optional(),
            botRole: z.enum(["rl", "norl", "human"]).optional(),
            isWarGeneral: z.boolean().optional(),
            factionId: z.number().int().min(1).max(5).optional(),
            commanderId: z.string().max(64).optional(),
            commanderName: z.string().max(32).optional(),
            botUnitId: z.string().max(80).optional(),
            botLabel: z.string().max(32).optional(),
        }),
    ),
});

export const zCreateBotBattleGameBody = z.object({
    region: z.string().default("local"),
    roomCode: z.string().min(2).max(16),
    mapName: z.string().default("main"),
    factionCount: z.number().int().min(2).max(5),
    maxBotsPerFaction: z.number().int().min(1).max(60),
    generalCount: z.number().int().min(0).max(10).optional(),
    matchType: z.enum(["ranked", "casual", "custom"]).optional(),
    battleMode: z.enum(["war_general", "commander", "normal", "custom"]).optional(),
    mapSize: z.enum(["default", "large"]).optional(),
    factions: z.array(
        z.object({
            id: z.number().int().min(1).max(5),
            name: z.string().min(1).max(32),
            color: z.string().min(4).max(16),
        }),
    ).optional(),
    playerData: z.array(
        z.object({
            joinToken: z.string(),
            userId: z.string().nullable().default(null),
            ip: z.string().default("127.0.0.1"),
            factionId: z.number().int().min(1).max(5),
            commanderId: z.string().max(64).optional(),
            commanderName: z.string().max(32).default(""),
            botUnitId: z.string().max(80).optional(),
            botLabel: z.string().max(32).default(""),
            botRole: z.enum(["rl", "norl", "human"]).default("rl"),
            isWarGeneral: z.boolean().optional(),
        }),
    ),
});

export const zCommanderActionPrivateBody = z.object({
    gameId: z.string(),
    action: z.enum(["deploy", "deploy_ready", "order", "surrender_faction", "force_stop"]),
    commanderId: z.string().max(64),
    factionId: z.number().int().min(1).max(5).optional(),
    expectedCommanderIds: z.array(z.string().max(64)).optional(),
    ready: z.boolean().optional(),
    preset: z.enum(["arc", "three_prong", "spearhead", "scatter"]).optional(),
    spacing: z.enum(["tight", "normal", "wide"]).optional(),
    placements: z.array(
        z.object({
            botUnitId: z.string().max(80),
            x: z.number(),
            y: z.number(),
        }),
    ).optional(),
    botUnitIds: z.array(z.string().max(80)).optional(),
    cancelAll: z.boolean().optional(),
    order: z.object({
        orderId: z.number(),
        stance: z.enum(["attack_move", "force_march", "hold", "free"]),
        x: z.number().optional(),
        y: z.number().optional(),
        radius: z.number().optional(),
    }).optional(),
    unitOrders: z.array(
        z.object({
            botUnitId: z.string().max(80),
            orderId: z.number(),
            stance: z.enum(["attack_move", "force_march", "hold", "free"]),
            x: z.number().optional(),
            y: z.number().optional(),
            radius: z.number().optional(),
        }),
    ).optional(),
});

export type CommanderActionPrivateBody = z.infer<typeof zCommanderActionPrivateBody>;

export type CreateBotBattleGameBody = z.infer<typeof zCreateBotBattleGameBody>;

export type CreateBotBattleGameRes =
    | {
        gameId: string;
        urls: string[];
        roomCode: string;
    }
    | { error: string };

export type FindGamePrivateBody = z.infer<typeof zFindGamePrivateBody>;

export type FindGamePrivateRes =
    | {
        urls: string[];
    }
    | { error: FindGamePrivateError };

export type SpectateGamePrivateRes = {
    players: Array<{
        gameId: string;
        mapName: MapDefKey;
        teamMode: TeamMode;
        data: FindGameMatchData;
    }>;
};

export type ModRouterSpectateGameRes = SpectateGamePrivateRes & {
    region: string;
    done: boolean;
};

export const zSpectateGamePrivateBody = z.object({
    filter: zSpectateFilter,
});

export type SpectateGamePrivateBody = z.infer<typeof zSpectateGamePrivateBody>;
