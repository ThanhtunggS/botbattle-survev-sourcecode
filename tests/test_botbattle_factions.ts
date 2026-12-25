import assert from "node:assert/strict";
import { BotBattleLobby, maxAllowedBotsPerFaction } from "../server/src/api/botBattleLobby.ts";
import { Game } from "../server/src/game/game.ts";
import { GameConfig, TeamMode } from "../shared/gameConfig.ts";
import { v2 } from "../shared/utils/v2.ts";

console.log("=== Test 0: Expanded 960x960 Maps & Opposite-Half 2-Faction Spawning ===");
for (const mapName of ["main", "woods", "desert", "savannah"] as const) {
    const g = new Game(`test-map-${mapName}`, {
        mapName,
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "MAP960",
            factionCount: 2,
            maxBotsPerFaction: 60,
            matchType: "ranked",
        },
    });
    assert.ok(g.map.width >= 960 && g.map.width <= 1024, `${mapName} width=${g.map.width} out of [960..1024]`);
    assert.ok(g.map.height >= 960 && g.map.height <= 1024, `${mapName} height=${g.map.height} out of [960..1024]`);
    assert.equal(g.maxAllowedPlayers, 120, `${mapName} maxAllowedPlayers must be 120`);

    if (mapName === "main") {
        const t1 = g.playerBarn.teams[0];
        const t2 = g.playerBarn.teams[1];
        const sum1 = v2.create(0, 0);
        const sum2 = v2.create(0, 0);
        for (let i = 0; i < 20; i++) {
            const p1 = g.map.getSpawnPos(undefined, t1);
            const p2 = g.map.getSpawnPos(undefined, t2);
            sum1.x += p1.x; sum1.y += p1.y;
            sum2.x += p2.x; sum2.y += p2.y;
        }
        const avg1 = v2.create(sum1.x / 20, sum1.y / 20);
        const avg2 = v2.create(sum2.x / 20, sum2.y / 20);
        const sep = v2.distance(avg1, avg2);
        assert.ok(sep > 450, `Expected opposite-half separation > 450, got ${sep.toFixed(1)}`);
        console.log(`  [${mapName}] ${g.map.width}x${g.map.height}, 2-faction avg separation=${sep.toFixed(1)}`);
    } else {
        console.log(`  [${mapName}] ${g.map.width}x${g.map.height} OK`);
    }
}

assert.equal(maxAllowedBotsPerFaction(2), 60);
assert.equal(maxAllowedBotsPerFaction(3), 40);
assert.equal(maxAllowedBotsPerFaction(4), 30);
assert.equal(maxAllowedBotsPerFaction(5), 24);
console.log("[PASS] Expanded 960x960 maps, opposite-half spawning & 120-bot cap verified!");

console.log("=== Test 1: Multi-Faction Game Engine (6 in F1 > 4-squad cap, 2 in F2, 2 in F3) ===");

const game = new Game("test-botbattle-01", {
    mapName: "main",
    teamMode: TeamMode.Squad,
    botBattle: {
        enabled: true,
        roomCode: "TEST01",
        factionCount: 3,
        maxBotsPerFaction: 10,
    },
});

assert.equal(game.playerBarn.teams.length, 3, "Should pre-create 3 Faction teams");
assert.equal(game.isTeamMode, true, "BotBattle must be team mode");
assert.equal(game.maxAllowedPlayers, 30, "maxAllowedPlayers should be factionCount * maxBotsPerFaction");

function spawnBotInFaction(name: string, factionId: number) {
    const team = game.playerBarn.teams.find((t) => t.id === factionId)!;
    const gd = { playerCount: 1, groupHashToJoin: "", autoFill: false };
    const { group } = game.playerBarn.getGroupAndTeam(gd, factionId)!;
    const pos = v2.create(120 + factionId * 20, 120);
    const p = game.playerBarn.addTestPlayer({
        name,
        pos,
        group,
        team,
    });
    return p;
}

const f1 = [
    spawnBotInFaction("F1_A", 1),
    spawnBotInFaction("F1_B", 1),
    spawnBotInFaction("F1_C", 1),
    spawnBotInFaction("F1_D", 1),
    spawnBotInFaction("F1_E", 1),
    spawnBotInFaction("F1_F", 1),
];
const f2 = [spawnBotInFaction("F2_A", 2), spawnBotInFaction("F2_B", 2)];
const f3 = [spawnBotInFaction("F3_A", 3), spawnBotInFaction("F3_B", 3)];

// 1. All 6 players in F1 share teamId = 1
for (const p of f1) {
    assert.equal(p.teamId, 1, `${p.name} must belong to teamId=1`);
}

// 2. Sub-groups stay <= 4 players (web-client crash invariant)
const f1Groups = game.playerBarn.teams[0].getGroups();
assert.ok(f1Groups.length >= 2, `Expected >=2 sub-groups for 6 players in F1, got ${f1Groups.length}`);
for (const g of f1Groups) {
    assert.ok(g.players.length <= 4, `Sub-group ${g.id} exceeded 4 players (${g.players.length})`);
}

// 3. Zero friendly fire across DIFFERENT sub-groups inside Faction 1
const f1SubA = f1[0]; // group 1
const f1SubB = f1[4]; // group 2
assert.notEqual(f1SubA.groupId, f1SubB.groupId, "Test sanity: F1_A and F1_E must be in different sub-groups");
f1SubB.pos = v2.copy(f1SubA.pos);
const hpBefore = f1SubB.health;
f1SubB.damage({
    amount: 45,
    damageType: GameConfig.DamageType.Player,
    source: f1SubA,
    dir: v2.create(1, 0),
});
assert.equal(f1SubB.health, hpBefore, "Cross-subgroup teammate damage inside same Faction must be 0");

// 4. Native Downed + cross-subgroup Revive inside Faction 1
const enemy = f2[0];
f1SubB.damage({
    amount: 200,
    damageType: GameConfig.DamageType.Player,
    source: enemy,
    dir: v2.create(1, 0),
});
assert.equal(f1SubB.downed, true, "Lethal enemy damage must DOWN player when Faction mates are alive");
assert.equal(f1SubB.dead, false, "Player must NOT die instantly while Faction mates are alive");

f1SubA.pos = v2.add(f1SubB.pos, v2.create(1.0, 0));
const revivable = f1SubA.getPlayerToRevive();
assert.equal(revivable?.__id, f1SubB.__id, "Teammate in different sub-group of SAME Faction must detect downed player to revive");
f1SubA.revive(revivable);
assert.equal(f1SubA.actionType, GameConfig.Action.Revive, "Revive action must start cleanly");

// 5. Eliminating Faction 2 and Faction 3 ends game with Faction 1 victory
game.started = true;
for (const p of [...f2, ...f3]) {
    p.kill({ damageType: GameConfig.DamageType.Gas, dir: v2.create(1, 0) });
}
game.checkGameOver();
assert.equal(game.over, true, "Game must end when only 1 Faction remains");
assert.equal(game.winningTeamId, 1, "Winning teamId must be Faction 1");
assert.ok(game.modeManager.getGameoverPlayers(f1[0]).length <= 4, "getGameoverPlayers must stay <= 4");
const ranked = game.modeManager.getPlayersSortedByRank();
assert.equal(ranked.length, 10, "All 10 players should be ranked");
assert.equal(ranked.find((r) => r.player === f1[0])?.rank, 1, "Faction 1 should be rank 1");

console.log("[PASS] Game Engine Multi-Faction invariants verified!");

console.log("=== Test 2: BotBattleLobby tree model, caps & token dispatch ===");

const mockApiServer: any = {
    regions: new Map([["local", {}]]),
    logger: { warn: () => {} },
    createdPayload: null,
    async createBotBattleGame(payload: any) {
        this.createdPayload = payload;
        return { gameId: "game-123", roomCode: payload.roomCode, urls: ["ws://127.0.0.1:9000/play"] };
    },
    async getLiveGames() {
        return { games: [] };
    },
};

const lobby = new BotBattleLobby(mockApiServer);
const { room, commander: host } = lobby.createRoom({
    hostName: "Tung",
    commanderId: "cmd_host",
    title: "Arena 3 Phe",
    factionCount: 3,
    maxBotsPerFaction: 6,
});
assert.equal(room.code.length, 6);
assert.equal(room.factions.length, 3);

const joined = lobby.joinRoom({ roomCode: room.code, commanderName: "BanBe", commanderId: "cmd_guest", factionId: 2 });
assert.ok(!("error" in joined));
const guest = joined.commander;

// Host sets 5 bots in F1
const hBots = lobby.setCommanderBots(room.code, host.id, [{ id: "rl5", label: "RL5", count: 5, botRole: "rl" }]);
assert.ok("ok" in hBots && hBots.ok);

// Reject > maxBotsPerFaction
const overCap = lobby.setCommanderBots(room.code, host.id, [{ id: "rl5", label: "RL5", count: 7, botRole: "rl" }]);
assert.equal((overCap as any).error, "faction_bot_cap_exceeded");
assert.equal((overCap as any).maxAllowed, 6);

// Guest sets 4 bots in F2 and readies up
assert.ok("ok" in lobby.setCommanderBots(room.code, guest.id, [{ id: "norl", label: "NORL", count: 4, botRole: "norl" }]));
lobby.setReady(room.code, guest.id, true);

// Build targeted dispatch plan
const plan = lobby.buildDispatchPlan(room);
assert.equal(plan.playerData.length, 9);
assert.equal(plan.tokensByCommander.get(host.id)?.length, 5);
assert.equal(plan.tokensByCommander.get(guest.id)?.length, 4);
assert.ok(plan.tokensByCommander.get(host.id)!.every((t) => t.factionId === 1));
assert.ok(plan.tokensByCommander.get(guest.id)!.every((t) => t.factionId === 2));

const startRes = await lobby.startMatch(room.code, host.id);
assert.ok("ok" in startRes && startRes.ok);
assert.equal(mockApiServer.createdPayload.factionCount, 3);
assert.equal(mockApiServer.createdPayload.playerData.length, 9);
assert.equal(room.status, "in_match");

console.log("[PASS] BotBattleLobby tree model, caps & dispatch verified!");

console.log("=== Test 3: Ranked 60v60 Party & Server-Side Auto Matchmaking ===");
const pA1 = lobby.createOrGetParty({ commanderId: "r_a1", name: "Alpha1" });
lobby.addMemberToParty(pA1.id, { commanderId: "r_a2", name: "Alpha2" });
const quotaA = Math.floor(60 / pA1.members.size);
assert.equal(quotaA, 30);
assert.ok("ok" in lobby.setPartyMemberBots("r_a1", [{ id: "rl5", label: "RL5", count: 30, botRole: "rl" }]));
assert.ok("ok" in lobby.setPartyMemberBots("r_a2", [{ id: "rl4", label: "RL4", count: 10, botRole: "rl" }])); // normalized -> 30
assert.equal(pA1.members.get("r_a2")!.bots[0].count, 30, "Party loadout must normalize to exact quota (30)");
lobby.setPartyMemberReady("r_a2", true);

const pB1 = lobby.createOrGetParty({ commanderId: "r_b1", name: "Bravo1" });
lobby.addMemberToParty(pB1.id, { commanderId: "r_b2", name: "Bravo2" });
lobby.addMemberToParty(pB1.id, { commanderId: "r_b3", name: "Bravo3" });
assert.equal(Math.floor(60 / pB1.members.size), 20);
lobby.setPartyMemberBots("r_b1", [{ id: "norl", label: "NORL", count: 20, botRole: "norl" }]);
lobby.setPartyMemberBots("r_b2", [{ id: "norl", label: "NORL", count: 20, botRole: "norl" }]);
lobby.setPartyMemberBots("r_b3", [{ id: "norl", label: "NORL", count: 20, botRole: "norl" }]);
lobby.setPartyMemberReady("r_b2", true);
lobby.setPartyMemberReady("r_b3", true);

const q1 = await lobby.startRankedQueue("r_a1");
assert.ok("ok" in q1 && q1.ok && !q1.matched, "First party waits in queue");
const q2 = await lobby.startRankedQueue("r_b1");
assert.ok("ok" in q2 && q2.ok && q2.matched, "Second party triggers automatic 60v60 match");
assert.equal(mockApiServer.createdPayload.factionCount, 2);
assert.equal(mockApiServer.createdPayload.maxBotsPerFaction, 60);
assert.equal(mockApiServer.createdPayload.playerData.length, 120);
const t1Count = mockApiServer.createdPayload.playerData.filter((p: any) => p.factionId === 1).length;
const t2Count = mockApiServer.createdPayload.playerData.filter((p: any) => p.factionId === 2).length;
assert.equal(t1Count, 60);
assert.equal(t2Count, 60);
console.log("[PASS] Ranked 60v60 Party & Auto-Matchmaking verified (60 vs 60 = 120 bots)!");

process.exit(0);
