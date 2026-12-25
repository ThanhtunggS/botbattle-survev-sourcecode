import { ObjectType } from "../../../../shared/net/objectSerializeFns.ts";
import { Config } from "../../config.ts";
import type { Game } from "../game.ts";
import type { Group, Team } from "../group.ts";
import type { Player } from "../objects/player.ts";
import { ServerBotController } from "./botBridge.ts";

export class ServerBotManager {
    readonly game: Game;
    readonly bots: ServerBotController[] = [];
    private readonly botByPlayerId = new Map<number, ServerBotController>();
    private spawned = false;

    constructor(game: Game) {
        this.game = game;
    }

    onHumanPlayerJoined(): void {
        if (!Config.bots.enabled || this.spawned || Config.bots.count <= 0) {
            return;
        }
        this.spawned = true;
        this.spawnBots(Config.bots.count);
    }

    spawnBots(requestedCount: number): number {
        const maxPlayers = this.game.map.mapDef.gameMode.maxPlayers;
        const availableSlots = Math.max(0, maxPlayers - this.game.aliveCount);
        const count = Math.min(requestedCount, availableSlots);
        if (count <= 0) return 0;

        const botName = (Config.bots.name || "SurvevBot").trim() || "SurvevBot";
        const tickHz = Math.max(5, Math.min(33, Config.bots.tickRateHz || 20));
        const intervalMs = 1000 / tickHz;
        const now = performance.now();

        let spawnedCount = 0;
        let currentGroup: Group | undefined;

        for (let i = 0; i < count; i++) {
            let group: Group | undefined;
            let team: Team | undefined;

            if (this.game.map.factionMode) {
                team = this.game.playerBarn.getSmallestTeam();
            }

            if (this.game.isTeamMode) {
                if (!currentGroup || currentGroup.players.length >= this.game.teamMode) {
                    if (Config.bots.fillTeams) {
                        currentGroup = this.game.playerBarn.groups.find(
                            (g) =>
                                g.autoFill &&
                                !g.allDeadOrDisconnected &&
                                g.players.length < this.game.teamMode &&
                                (!team || g.players.length === 0 || g.players[0].teamId === team.id),
                        );
                    }
                    if (!currentGroup) {
                        currentGroup = this.game.playerBarn.addGroup(false);
                    }
                }
                group = currentGroup;
                if (this.game.map.factionMode && group.players.length > 0) {
                    team = group.players[0].team;
                }
            }

            const pos = this.game.map.getSpawnPos(group, team);
            const player = this.game.playerBarn.addTestPlayer({
                group,
                team,
                pos,
                name: botName,
            });

            // Stagger initial phase across bots so AI decisions are spread evenly across server ticks
            const phaseMs = (i / Math.max(1, count)) * intervalMs;
            const controller = new ServerBotController(player, phaseMs);
            controller.nextTickAt = now + phaseMs;
            controller.configureHunter(
                Config.bots.hunterMode,
                Config.bots.targetNames,
                Config.bots.spareNames,
            );
            this.bots.push(controller);
            this.botByPlayerId.set(player.__id, controller);
            spawnedCount++;
        }

        this.game.logger.info(
            `Spawned ${spawnedCount} server-side AI bots (name="${botName}", tickHz=${tickHz})`,
        );
        return spawnedCount;
    }

    update(_dt: number): void {
        if (this.bots.length === 0 || this.game.stopped || this.game.over) return;

        const tickHz = Math.max(5, Math.min(33, Config.bots.tickRateHz || 20));
        const intervalMs = 1000 / tickHz;
        const now = performance.now();

        for (let i = 0; i < this.bots.length; i++) {
            const bot = this.bots[i];
            if (bot.player.dead) continue;
            if (now < bot.nextTickAt) continue;
            bot.nextTickAt = Math.max(now + 10, bot.nextTickAt + intervalMs);
            bot.tick(now);
        }
    }

    broadcastTeamPing(senderPlayerId: number, pingType: string, pos: { x: number; y: number }): void {
        if (!senderPlayerId || this.bots.length === 0) return;
        const sender = this.game.objectRegister.getById(senderPlayerId);
        if (!sender || sender.__type !== ObjectType.Player) return;
        const senderPlayer = sender as Player;
        const now = performance.now();

        for (let i = 0; i < this.bots.length; i++) {
            const bot = this.bots[i];
            const target = bot.player;
            if (target.dead || target.__id === senderPlayer.__id) continue;
            const sameTeam =
                (senderPlayer.teamId && senderPlayer.teamId === target.teamId) ||
                (senderPlayer.groupId && senderPlayer.groupId === target.groupId);
            if (!sameTeam) continue;
            bot.receiveTeamPing(senderPlayer.__id, pingType, pos, now);
        }
    }

    dispose(): void {
        this.bots.length = 0;
        this.botByPlayerId.clear();
        this.spawned = false;
    }
}
