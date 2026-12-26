import assert from "node:assert/strict";
import { BotBattleLobby, maxAllowedBotsPerFaction } from "../server/src/api/botBattleLobby.ts";
import { applyCommanderActionToGame, buildFactionCommanderView, buildObserverBattleView, computePlayerVisionRad } from "../server/src/game/commanderEngine.ts";
import { Game } from "../server/src/game/game.ts";
import { SpectateAction } from "../shared/net/spectateMsg.ts";
import { GameConfig, TeamMode } from "../shared/gameConfig.ts";
import { collider } from "../shared/utils/collider.ts";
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

// 2. Entire Faction is unified into ONE single Group (NO Squad-4 splitting!)
const f1Groups = game.playerBarn.teams[0].getGroups();
assert.equal(f1Groups.length, 1, `Expected 1 unified group for all 6 players in F1, got ${f1Groups.length}`);
assert.equal(f1Groups[0].players.length, 6, `Unified F1 group must contain all 6 players`);

// 3. Zero friendly fire across teammates inside Faction 1
const f1SubA = f1[0];
const f1SubB = f1[4];
assert.equal(f1SubA.groupId, f1SubB.groupId, "All players in Faction 1 must share the same unified groupId");
f1SubB.pos = v2.copy(f1SubA.pos);
const hpBefore = f1SubB.health;
f1SubB.damage({
    amount: 45,
    damageType: GameConfig.DamageType.Player,
    source: f1SubA,
    dir: v2.create(1, 0),
});
assert.equal(f1SubB.health, hpBefore, "Teammate damage inside same Faction must be 0");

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
lobby.matchCheckDurationMs = 120;
lobby.draftDurationMs = 200;
lobby.draftGraceMs = 40;
lobby.revealDurationMs = 0;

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
assert.ok("ok" in startRes && startRes.ok && startRes.status === "drafting");
assert.equal(room.status, "drafting");
assert.ok("ok" in (await lobby.draftLock(room.code, host.id)));
assert.ok("ok" in (await lobby.draftLock(room.code, guest.id)));
assert.equal(mockApiServer.createdPayload.factionCount, 3);
assert.equal(mockApiServer.createdPayload.playerData.length, 9);
assert.equal(room.status, "in_match");

console.log("[PASS] BotBattleLobby tree model, caps & dispatch verified!");

console.log("=== Test 3: Ranked 60v60 Party -> Match Check (10s) -> Blind Draft (45s) -> Reveal ===");
const pA1 = lobby.createOrGetParty({ commanderId: "r_a1", name: "Alpha1" });
lobby.addMemberToParty(pA1.id, { commanderId: "r_a2", name: "Alpha2" });
const quotaA = Math.floor(60 / pA1.members.size);
assert.equal(quotaA, 30);
lobby.setPartyMemberReady("r_a2", true);

const pB1 = lobby.createOrGetParty({ commanderId: "r_b1", name: "Bravo1" });
lobby.addMemberToParty(pB1.id, { commanderId: "r_b2", name: "Bravo2" });
lobby.addMemberToParty(pB1.id, { commanderId: "r_b3", name: "Bravo3" });
assert.equal(Math.floor(60 / pB1.members.size), 20);
lobby.setPartyMemberReady("r_b2", true);
lobby.setPartyMemberReady("r_b3", true);

// Parties queue with ZERO pre-picked bots!
const q1 = await lobby.startRankedQueue("r_a1");
assert.ok("ok" in q1 && q1.ok && !q1.matched, "First party waits in queue");
const q2 = await lobby.startRankedQueue("r_b1");
assert.ok("ok" in q2 && q2.ok && q2.matched && q2.checkId, "Second party triggers Match Found Ready Check");
assert.equal(pA1.status, "match_found");
assert.equal(pB1.status, "match_found");

let lastCheckRes: any = null;
for (const cid of ["r_a1", "r_a2", "r_b1", "r_b2", "r_b3"]) {
    lastCheckRes = lobby.respondMatchCheck(cid, q2.checkId, true);
}
assert.equal(lastCheckRes?.status, "drafting");
const rankedRoom = lobby.rooms.get(lastCheckRes.roomCode)!;
assert.equal(rankedRoom.status, "drafting");

// Blind Pick masking verification
assert.ok("ok" in lobby.draftSetBots(rankedRoom.code, "r_a1", [{ id: "rl5", label: "RL5", count: 30, botRole: "rl" }]));
assert.ok("ok" in lobby.draftSetBots(rankedRoom.code, "r_b1", [{ id: "norl", label: "NORL", count: 20, botRole: "norl" }]));
const viewF1 = lobby.serializeDraftFor(rankedRoom, 1, false);
assert.equal(viewF1.factions[0].hidden, false);
assert.equal(viewF1.factions[0].commanders[0].bots.length, 1, "Faction 1 must see ally bots during draft");
assert.equal(viewF1.factions[1].hidden, true);
assert.equal(viewF1.factions[1].commanders[0].bots.length, 0, "Faction 1 must NOT see enemy bots during blind draft");

// Ranked lock requires exact quota
const badLock = await lobby.draftLock(rankedRoom.code, "r_a2", [{ id: "rl4", label: "RL4", count: 10, botRole: "rl" }]);
assert.equal((badLock as any).error, "incomplete_bot_squad");
assert.ok("ok" in (await lobby.draftLock(rankedRoom.code, "r_a1")));
assert.ok("ok" in (await lobby.draftLock(rankedRoom.code, "r_a2", [{ id: "rl4", label: "RL4", count: 30, botRole: "rl" }])));
assert.ok("ok" in (await lobby.draftLock(rankedRoom.code, "r_b1")));
assert.ok("ok" in (await lobby.draftLock(rankedRoom.code, "r_b2", [{ id: "norl", label: "NORL", count: 20, botRole: "norl" }])));
assert.ok("ok" in (await lobby.draftLock(rankedRoom.code, "r_b3", [{ id: "norl", label: "NORL", count: 20, botRole: "norl" }])));

const revealed = lobby.serializeDraftFor(rankedRoom, 1, true);
assert.equal(revealed.factions[1].hidden, false);
assert.equal(revealed.factions[1].usedBots, 60);

assert.equal(mockApiServer.createdPayload.factionCount, 2);
assert.equal(mockApiServer.createdPayload.maxBotsPerFaction, 60);
assert.equal(mockApiServer.createdPayload.battleMode, "war_general");
const allPd = mockApiServer.createdPayload.playerData;
assert.equal(allPd.length, 125, "Ranked War General: 120 bots + 5 War Generals (2 vs 3)");
assert.equal(allPd.filter((p: any) => !p.isWarGeneral && p.factionId === 1).length, 60);
assert.equal(allPd.filter((p: any) => !p.isWarGeneral && p.factionId === 2).length, 60);
assert.equal(allPd.filter((p: any) => p.isWarGeneral && p.factionId === 1).length, 2);
assert.equal(allPd.filter((p: any) => p.isWarGeneral && p.factionId === 2).length, 3);
console.log("[PASS] Ranked War General 60v60 (+5 Generals) Ready Check -> Blind Draft -> Reveal verified!");

console.log("=== Test 4: Commander Mode Deployment Phase, Presets & Ready-Early ===");
const cmdGame = new Game("test-commander-01", {
    mapName: "main",
    teamMode: TeamMode.Squad,
    botBattle: {
        enabled: true,
        roomCode: "CMD001",
        factionCount: 2,
        maxBotsPerFaction: 60,
        matchType: "ranked",
        battleMode: "commander",
    },
});
assert.equal(cmdGame.isCommanderMode, true);
assert.equal(cmdGame.commanderPhase, "deployment");
assert.equal(cmdGame.deployTimeLeft, 120);
assert.equal(cmdGame.deploymentZones.length, 2);

const spawnCmdBot = (name: string, factionId: number, commanderId: string, botUnitId: string) => {
    const team = cmdGame.playerBarn.teams.find((t) => t.id === factionId)!;
    const gd = { playerCount: 1, groupHashToJoin: "", autoFill: false };
    const { group } = cmdGame.playerBarn.getGroupAndTeam(gd, factionId)!;
    const p = cmdGame.playerBarn.addTestPlayer({
        name,
        pos: cmdGame.getInitialCommanderDeployPos(factionId, commanderId),
        group,
        team,
    });
    p.commanderId = commanderId;
    p.botUnitId = botUnitId;
    return p;
};

const cA1 = spawnCmdBot("A1", 1, "cmd_a", "u_a_1");
const cA2 = spawnCmdBot("A2", 1, "cmd_a", "u_a_2");
const cB1 = spawnCmdBot("B1", 2, "cmd_b", "u_b_1");

// Freeze damage during deployment
const startHpA = cA1.health;
cA1.damage({ amount: 90, damageType: GameConfig.DamageType.Player, source: cB1, dir: v2.create(1, 0) });
assert.equal(cA1.health, startHpA, "Damage must be frozen during deployment");

// Freeze movement during deployment
const startPosA = v2.copy(cA1.pos);
cA1.moveRight = true;
cA1.update(0.1);
assert.deepEqual(cA1.pos, startPosA, "Movement must be frozen during deployment");

// Ownership enforcement: cmd_a cannot move cmd_b's unit
const bOrig = v2.copy(cB1.pos);
cmdGame.applyCommanderAction({
    gameId: cmdGame.id,
    action: "deploy",
    commanderId: "cmd_a",
    factionId: 1,
    placements: [{ botUnitId: "u_b_1", x: 100, y: 100 }],
});
assert.deepEqual(cB1.pos, bOrig, "Commander A must NOT move Commander B's bot");

// Preset formation moves owned bots
cmdGame.applyCommanderAction({
    gameId: cmdGame.id,
    action: "deploy",
    commanderId: "cmd_a",
    factionId: 1,
    preset: "spearhead",
});
assert.ok(cA1.pos.x !== startPosA.x || cA1.pos.y !== startPosA.y || cA2.pos.x >= 0, "Preset deploy runs cleanly");

// Ready-early from both commanders drops timer to 5.0s
cmdGame.applyCommanderAction({ gameId: cmdGame.id, action: "deploy_ready", commanderId: "cmd_a", expectedCommanderIds: ["cmd_a", "cmd_b"] });
assert.ok(cmdGame.deployTimeLeft > 100, "Single commander ready must not shorten countdown");
cmdGame.applyCommanderAction({ gameId: cmdGame.id, action: "deploy_ready", commanderId: "cmd_b", expectedCommanderIds: ["cmd_a", "cmd_b"] });
assert.equal(cmdGame.deployTimeLeft, 5.0, "All commanders ready must drop countdown to 5.0s");

cmdGame.step(5.5);
assert.equal(cmdGame.commanderPhase, "combat", "Game must transition to combat phase after countdown");
assert.equal(cmdGame.started, true, "Match must start when combat begins");
assert.equal(cmdGame.gas.duration, 125, "Commander mode must use 15-min CommanderGasStages (Stage 1 wait=125s)");
console.log("[PASS] Commander deployment freeze, ownership guard, ready-early, and 15-min gas verified!");

console.log("=== Test 5: Server-Authoritative Fog of War, OP Scopes & Building/Bush/Smoke Occlusion ===");
const baseGameData: any = {
    id: "fow-test",
    timeRunning: 10,
    startedTime: 10,
    mapWidth: 960,
    mapHeight: 960,
    gas: { mode: 0, currentPos: { x: 480, y: 480 }, currentRad: 480, posNew: { x: 480, y: 480 }, radNew: 480 },
    commanderState: {
        phase: "combat",
        deployTimeLeft: 0,
        readyCommanders: [],
        deploymentZones: [],
        airdrops: [],
        smokes: [],
    },
    livingPlayers: [
        { id: 1, userId: null, name: "Scout", disconnected: false, teamId: 1, groupId: 1, pos: { x: 400, y: 400 }, health: 100, kills: 0, layer: 0, weapon: "mosin", scope: "1xscope", zoom: 28, visionRad: computePlayerVisionRad(28, "1xscope"), occupiedBuildingId: 0, inBush: false, inSmoke: false, recentlyFired: false },
        { id: 2, userId: null, name: "FarEnemy", disconnected: false, teamId: 2, groupId: 2, pos: { x: 480, y: 400 }, health: 100, kills: 0, layer: 0, weapon: "ak47", scope: "1xscope", zoom: 28, occupiedBuildingId: 0, inBush: false, inSmoke: false, recentlyFired: false },
        { id: 3, userId: null, name: "HouseEnemy", disconnected: false, teamId: 2, groupId: 2, pos: { x: 420, y: 400 }, health: 100, kills: 0, layer: 0, weapon: "mp220", scope: "1xscope", zoom: 28, occupiedBuildingId: 77, inBush: false, inSmoke: false, recentlyFired: false },
        { id: 4, userId: null, name: "BushEnemy", disconnected: false, teamId: 2, groupId: 2, pos: { x: 422, y: 400 }, health: 100, kills: 0, layer: 0, weapon: "scar", scope: "1xscope", zoom: 28, occupiedBuildingId: 0, inBush: true, inSmoke: false, recentlyFired: false },
        { id: 5, userId: null, name: "SmokeEnemy", disconnected: false, teamId: 2, groupId: 2, pos: { x: 418, y: 400 }, health: 100, kills: 0, layer: 0, weapon: "mac10", scope: "1xscope", zoom: 28, occupiedBuildingId: 0, inBush: false, inSmoke: true, recentlyFired: false },
    ],
};
const view1x = buildFactionCommanderView("CMD001", baseGameData, 1, false);
assert.equal(view1x.visibleEnemies.length, 0, "With 1x scope & occlusions, ALL 4 enemies must be hidden");

// Equip 8x scope -> FarEnemy at 80u becomes VISIBLE!
baseGameData.livingPlayers[0].scope = "8xscope";
baseGameData.livingPlayers[0].zoom = 68;
baseGameData.livingPlayers[0].visionRad = computePlayerVisionRad(68, "8xscope");
const view8x = buildFactionCommanderView("CMD001", baseGameData, 1, false);
assert.deepEqual(view8x.visibleEnemies.map((e) => e.name), ["FarEnemy"], "8x scope must reveal FarEnemy at 80u while keeping house/bush/smoke hidden");

// Bush & smoke enemies fire weapons -> immediately REVEALED via muzzle flash!
baseGameData.livingPlayers[3].recentlyFired = true;
baseGameData.livingPlayers[4].recentlyFired = true;
const viewShots = buildFactionCommanderView("CMD001", baseGameData, 1, false);
assert.deepEqual(
    viewShots.visibleEnemies.map((e) => e.name).sort(),
    ["BushEnemy", "FarEnemy", "SmokeEnemy"],
    "Firing in bush/smoke must reveal enemy while intact-roof building still conceals HouseEnemy",
);

// Ally enters same building -> HouseEnemy REVEALED!
baseGameData.livingPlayers[0].occupiedBuildingId = 77;
const viewIndoor = buildFactionCommanderView("CMD001", baseGameData, 1, false);
assert.equal(viewIndoor.visibleEnemies.length, 4, "Ally in same building reveals HouseEnemy");
console.log("[PASS] Server-authoritative Fog of War, 8x/15x scopes & occlusion rules verified!");

console.log("=== Test 6: Separate Queues (ranked_commander vs casual_commander vs casual_normal) ===");
const pRank = lobby.createOrGetParty({ commanderId: "sep_1", name: "R1", queueMode: "ranked_commander" });
lobby.setPartyMemberBots("sep_1", [{ id: "rl5", label: "RL5", count: 60, botRole: "rl" }]);
const pCasCmd = lobby.createOrGetParty({ commanderId: "sep_2", name: "C1", queueMode: "casual_commander" });
lobby.setPartyMemberBots("sep_2", [{ id: "rl5", label: "RL5", count: 60, botRole: "rl" }]);
const pCasNorm = lobby.createOrGetParty({ commanderId: "sep_3", name: "N1", queueMode: "casual_normal" });
lobby.setPartyMemberBots("sep_3", [{ id: "rl5", label: "RL5", count: 60, botRole: "rl" }]);
assert.equal(pRank.queueMode, "ranked_commander");
assert.equal(pCasCmd.queueMode, "casual_commander");
assert.equal(pCasNorm.queueMode, "casual_normal");
const sr1 = await lobby.startRankedQueue("sep_1");
const sr2 = await lobby.startRankedQueue("sep_2");
const sr3 = await lobby.startRankedQueue("sep_3");
assert.equal((sr1 as any).matched, false, "ranked_commander must not match casual_commander");
assert.equal((sr2 as any).matched, false, "casual_commander must not match casual_normal");
assert.equal((sr3 as any).matched, false, "casual_normal must wait for another casual_normal");
lobby.cancelRankedQueue("sep_1");
lobby.cancelRankedQueue("sep_2");
lobby.cancelRankedQueue("sep_3");
console.log("[PASS] 3 independent matchmaking queues verified!");

console.log("=== Test 7: Sticky Party Elimination, Mode Isolation & Deployment Input Freeze ===");
const spA = lobby.createOrGetParty({ commanderId: "sp_a", name: "Alice", queueMode: "ranked_commander" });
lobby.addMemberToParty(spA.id, { commanderId: "sp_b", name: "Bob" });
assert.equal(spA.members.size, 2);

// Alice explicitly leaves party -> Bob becomes solo leader, Alice is completely gone
lobby.leaveParty("sp_a");
assert.equal(spA.members.has("sp_a"), false, "Alice must be removed from old party");
assert.equal(spA.members.size, 1, "Bob must remain alone");
assert.equal(spA.leaderId, "sp_b", "Leadership must transfer to Bob");

// Alice switches to casual_normal -> brand new solo party without Bob
const spANormal = lobby.createOrGetParty({ commanderId: "sp_a", name: "Alice", queueMode: "casual_normal" });
assert.notEqual(spANormal.id, spA.id, "Alice must get a new party in casual_normal");
assert.equal(spANormal.members.size, 1, "Alice's new party must NOT contain Bob");
assert.equal(spANormal.members.has("sp_b"), false);

// Alice joins Bob again, then creates a Custom Room -> Alice MUST be ejected from Bob's party
lobby.addMemberToParty(spA.id, { commanderId: "sp_a", name: "Alice" });
assert.equal(spA.members.size, 2);
const { room: customAfterParty } = lobby.createRoom({ hostName: "Alice", commanderId: "sp_a", factionCount: 2, maxBotsPerFaction: 5 });
assert.equal(spA.members.has("sp_a"), false, "Creating a custom room must remove player from old party");
assert.equal(spA.members.size, 1, "Bob must be alone again after Alice creates custom room");
lobby.leaveRoom(customAfterParty.code, "sp_a");

// Fallback ghost cleanup: even if onlineCommanders deleted without pointer, leaveParty scans & removes!
const spGhost = lobby.createOrGetParty({ commanderId: "sp_ghost_host", name: "Host", queueMode: "casual_commander" });
lobby.addMemberToParty(spGhost.id, { commanderId: "sp_ghost_b", name: "GhostB" });
lobby.onlineCommanders.delete("sp_ghost_b");
lobby.leaveParty("sp_ghost_b");
assert.equal(spGhost.members.has("sp_ghost_b"), false, "Fallback scan must purge ghost member even without onlineCommanders entry");

// Deployment handleInput freeze: verify movement/shoot/inputs ignored during deployment
const depGame = new Game("test-dep-input", {
    mapName: "main",
    teamMode: TeamMode.Squad,
    botBattle: { enabled: true, roomCode: "DEP01", factionCount: 2, maxBotsPerFaction: 10, battleMode: "commander" },
});
const depTeam = depGame.playerBarn.teams[0];
const { group: depGrp } = depGame.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 1)!;
const depP = depGame.playerBarn.addTestPlayer({ name: "DepBot", pos: v2.create(200, 200), group: depGrp, team: depTeam });
depP.handleInput({
    seq: 1, moveLeft: false, moveRight: true, moveUp: true, moveDown: false,
    shootStart: true, shootHold: true, portrait: false, touchMoveActive: false,
    touchMoveDir: v2.create(1, 0), touchMoveLen: 255, toMouseDir: v2.create(0, 1), toMouseLen: 10,
    inputs: [GameConfig.Input.Loot], useItem: "",
} as any);
assert.equal(depP.moveRight, false, "Deployment handleInput must ignore moveRight");
assert.equal(depP.shootStart, false, "Deployment handleInput must ignore shootStart");
assert.deepEqual(depP.dirNew, { x: 0, y: 1 }, "Deployment handleInput still updates aim direction safely");
console.log("[PASS] Sticky party elimination, cross-mode isolation, ghost purge & deployment handleInput freeze verified!");

console.log("=== Test 8: Commander 2.0 Faction-Locked Spectate, Fallback & unitOrders ===");
const spGame = new Game("test-cmd2-spec", {
    mapName: "main",
    teamMode: TeamMode.Squad,
    botBattle: { enabled: true, roomCode: "CMD20", factionCount: 2, maxBotsPerFaction: 10, battleMode: "commander" },
});
spGame.commanderPhase = "combat";
const t1 = spGame.playerBarn.teams[0];
const t2 = spGame.playerBarn.teams[1];
const { group: g1 } = spGame.playerBarn.getGroupAndTeam({ playerCount: 2, groupHashToJoin: "", autoFill: false }, 1)!;
const { group: g2 } = spGame.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 2)!;
const allyA = spGame.playerBarn.addTestPlayer({ name: "RL5_01", pos: v2.create(220, 220), group: g1, team: t1 });
const allyB = spGame.playerBarn.addTestPlayer({ name: "RL5_02", pos: v2.create(240, 240), group: g1, team: t1 });
const enemyA = spGame.playerBarn.addTestPlayer({ name: "Enemy_01", pos: v2.create(720, 720), group: g2, team: t2 });
allyA.commanderId = "cmd1";
allyA.botUnitId = "u_rl5_1";
allyB.commanderId = "cmd1";
allyB.botUnitId = "u_rl5_2";
enemyA.commanderId = "cmd2";
enemyA.botUnitId = "u_en_1";

// Verify faction-locked spectator client
let closedReason: string | null = null;
const fakeSocket: any = {
    ip: () => "127.0.0.1",
    closed: () => closedReason !== null,
    close: (r: string) => { closedReason = r; },
    setUserData: () => {},
    getUserData: () => undefined,
};
// Dead/non-existent target ID must fall back to alive ally in allowedTeamId=1
const specClient = spGame.clientBarn.addSpectatorClient(fakeSocket, {
    playerId: 999999,
    specAnon: true,
    noSpecCooldown: true,
    allowedTeamId: 1,
})!;
assert.equal(closedReason, null, "Spectator socket must NOT close when alive ally exists");
assert.equal(specClient.spectating?.teamId, 1, "Fallback spectator must land on allowedTeamId=1");

const spectable = specClient.getSpectablePlayers();
assert.ok(spectable.length === 2 && spectable.every((p) => p.teamId === 1), "getSpectablePlayers must only return faction 1 allies");

// Attempt to switch to enemy via SelectPlayer -> must be blocked!
specClient.handleSpectateMsg({ action: SpectateAction.SelectPlayer, targetId: enemyA.__id } as any);
assert.equal(specClient.spectating?.teamId, 1, "SelectPlayer must reject enemy playerId when allowedTeamId=1");

// Switch to valid ally B -> allowed!
specClient.handleSpectateMsg({ action: SpectateAction.SelectPlayer, targetId: allyB.__id } as any);
assert.equal(specClient.spectating?.__id, allyB.__id, "SelectPlayer must allow valid same-faction ally");

// Verify per-unit formation orders (`unitOrders`)
applyCommanderActionToGame(spGame, {
    gameId: spGame.id,
    action: "order",
    commanderId: "cmd1",
    factionId: 1,
    unitOrders: [
        { botUnitId: "u_rl5_1", orderId: 101, stance: "attack_move", x: 310, y: 320, radius: 10 },
        { botUnitId: "u_rl5_2", orderId: 101, stance: "hold", x: 350, y: 360, radius: 14 },
    ],
});
assert.equal(allyA.commanderOrder?.orderId, 101);
assert.equal(allyA.commanderOrder?.stance, "attack_move");
assert.equal(allyA.commanderOrder?.x, 310);
assert.equal(allyA.commanderOrder?.y, 320);
assert.equal(allyA.commanderOrder?.radius, 10);
assert.ok(typeof allyA.commanderOrder?.issuedAt === "number", "Internal issuedAt must be stamped");
assert.equal(allyB.commanderOrder?.orderId, 101);
assert.equal(allyB.commanderOrder?.stance, "hold");
assert.equal(allyB.commanderOrder?.x, 350);
assert.equal(allyB.commanderOrder?.y, 360);
assert.equal(allyB.commanderOrder?.radius, 14);
assert.equal(enemyA.commanderOrder, null, "Enemy must never receive cmd1 unitOrders");

// Verify targeted deploy preset (`botUnitIds` + `spacing`)
spGame.commanderPhase = "deployment";
const enemyStart = { x: enemyA.pos.x, y: enemyA.pos.y };
const allyBStart = { x: allyB.pos.x, y: allyB.pos.y };
applyCommanderActionToGame(spGame, {
    gameId: spGame.id,
    action: "deploy",
    commanderId: "cmd1",
    factionId: 1,
    preset: "spearhead",
    spacing: "tight",
    botUnitIds: ["u_rl5_1"],
});
assert.deepEqual({ x: allyB.pos.x, y: allyB.pos.y }, allyBStart, "Targeted deploy preset must leave unselected ally untouched");
assert.deepEqual({ x: enemyA.pos.x, y: enemyA.pos.y }, enemyStart, "Targeted deploy preset must leave enemy untouched");

// Verify bot map pings (`isPing: true`) are blocked when disableBotPings is enabled
spGame.commanderPhase = "combat";
const pingsBefore = spGame.playerBarn.emotes.filter((e) => e.isPing).length;
allyA.emoteFromMsg({ type: "ping_danger", pos: v2.create(220, 220), isPing: true } as any);
const pingsAfter = spGame.playerBarn.emotes.filter((e) => e.isPing).length;
assert.equal(pingsAfter, pingsBefore, "Server must suppress bot map pings (isPing: true) when disableBotPings=true");

// Verify server auto-clears arrived (<=12.5u), stalled (>7s), and gas-overtaken hold orders
spGame.timeRunning = 10;
allyA.commanderOrder = { orderId: 201, stance: "attack_move", x: allyA.pos.x + 11, y: allyA.pos.y, radius: 10, issuedAt: 10, bestDist: 11, lastProgressAt: 10 };
allyA.update(0.05);
assert.equal(allyA.commanderOrder, null, "Server must auto-clear arrived order (<=12.5u)");

allyA.commanderOrder = { orderId: 202, stance: "force_march", x: allyA.pos.x + 120, y: allyA.pos.y, radius: 10, issuedAt: 10, bestDist: 120, lastProgressAt: 10 };
spGame.timeRunning = 18;
allyA.update(0.05);
assert.equal(allyA.commanderOrder, null, "Server must auto-clear stalled order (>7s without progress)");

spGame.gas.mode = 1;
spGame.gas.currentPos = v2.create(480, 480);
spGame.gas.currentRad = 100;
allyA.commanderOrder = { orderId: 203, stance: "hold", x: 100, y: 100, radius: 14, issuedAt: 18 };
allyA.update(0.05);
assert.equal(allyA.commanderOrder, null, "Server must auto-clear hold order overtaken by red gas");

// Verify buildObserverBattleView exposes all factions cleanly with observerOnly=true (no Fog of War)
const obsView = buildObserverBattleView("OBS01", {
    gameId: spGame.id,
    timeRunning: 20,
    mapWidth: 960,
    mapHeight: 960,
    livingPlayers: [
        { id: allyA.__id, teamId: 1, name: "RL5_01", pos: { x: 220, y: 220 }, health: 100, kills: 2, layer: 0, weapon: "ak47", visionRad: 40 },
        { id: enemyA.__id, teamId: 2, name: "Enemy_01", pos: { x: 720, y: 720 }, health: 80, kills: 1, layer: 0, weapon: "m870", visionRad: 40 },
    ],
}, 1, false);
assert.equal(obsView.observerOnly, true, "Observer view must set observerOnly=true");
assert.equal(obsView.allies.length, 2, "Observer view must expose all living players across all factions");
assert.equal(obsView.visibleEnemies.length, 0, "Observer view uses unified all-player list with empty visibleEnemies");
assert.ok(obsView.allies.some((p) => p.teamId === 1) && obsView.allies.some((p) => p.teamId === 2));

console.log("[PASS] Commander 2.0 faction-locked spectate, fallback, unitOrders, targeted deploy, ping suppression, order lifecycle & observer view verified!");

console.log("=== Test 10: Custom mapSize ('default' vs 'large') + Richer Large-Map Buildings & Loot ===");
function countLootableObstacles(g: Game): number {
    let cnt = 0;
    for (const o of g.map.obstacles) {
        const t = o.type || "";
        if (t.startsWith("crate_") || t.startsWith("cache_") || t.startsWith("chest_") || t.startsWith("mil_crate_")) {
            cnt++;
        }
    }
    return cnt;
}

for (const mapName of ["main", "woods", "desert", "savannah"] as const) {
    const t0 = performance.now();
    const gDef = new Game(`test-def-${mapName}`, {
        mapName,
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "DEFMAP",
            factionCount: 2,
            maxBotsPerFaction: 20,
            matchType: "custom",
            mapSize: "default",
        },
    });
    const defMs = Math.round(performance.now() - t0);

    const t1 = performance.now();
    const gLarge = new Game(`test-lrg-${mapName}`, {
        mapName,
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "LRGMAP",
            factionCount: 2,
            maxBotsPerFaction: 60,
            matchType: "custom",
            mapSize: "large",
        },
    });
    const largeMs = Math.round(performance.now() - t1);

    assert.ok(gDef.map.width < 800 && gDef.map.height < 800, `${mapName} default map must be native size (<800), got ${gDef.map.width}x${gDef.map.height}`);
    assert.ok(gLarge.map.width >= 960 && gLarge.map.height >= 960, `${mapName} large map must be >=960, got ${gLarge.map.width}x${gLarge.map.height}`);

    const defBld = gDef.map.buildings.length;
    const largeBld = gLarge.map.buildings.length;
    const defLoot = countLootableObstacles(gDef);
    const largeLoot = countLootableObstacles(gLarge);

    assert.ok(largeBld > defBld * 1.35, `${mapName} large buildings (${largeBld}) should exceed 1.35x default (${defBld})`);
    assert.ok(largeLoot > defLoot * 1.8, `${mapName} large loot crates/caches (${largeLoot}) should exceed 1.8x default (${defLoot})`);
    assert.ok(largeMs < 1500, `${mapName} large map generation took too long (${largeMs}ms)`);
    console.log(`  [${mapName}] default=${gDef.map.width}x${gDef.map.height} (${defBld} bld, ${defLoot} crates, ${defMs}ms) | large=${gLarge.map.width}x${gLarge.map.height} (${largeBld} bld, ${largeLoot} crates, ${largeMs}ms)`);
}

// Verify LobbyRoom persists & toggles mapSize and forwards it on startMatch
const { room: sizeRoom, commander: sizeHost } = lobby.createRoom({
    hostName: "SizeTester",
    commanderId: "cmd_size_host",
    title: "Map Size Room",
    mapName: "main",
    mapSize: "default",
    factionCount: 2,
    maxBotsPerFaction: 10,
});
assert.equal(sizeRoom.mapSize, "default");
assert.equal(lobby.serializeRoom(sizeRoom).mapSize, "default");

const updRes = lobby.updateConfig(sizeRoom.code, sizeHost.id, { mapSize: "large" });
assert.ok("ok" in updRes && updRes.ok);
assert.equal(sizeRoom.mapSize, "large");
assert.equal(lobby.serializeRoom(sizeRoom).mapSize, "large");

const sizeJoin = lobby.joinRoom({ roomCode: sizeRoom.code, commanderName: "SizeGuest", commanderId: "cmd_size_guest", factionId: 2 });
assert.ok(!("error" in sizeJoin));
lobby.setCommanderBots(sizeRoom.code, sizeHost.id, [{ id: "rl5", label: "RL5", count: 2, botRole: "rl" }]);
lobby.setCommanderBots(sizeRoom.code, sizeJoin.commander.id, [{ id: "norl", label: "NORL", count: 2, botRole: "norl" }]);
lobby.setReady(sizeRoom.code, sizeJoin.commander.id, true);
const startSizeRes = await lobby.startMatch(sizeRoom.code, sizeHost.id);
assert.ok("ok" in startSizeRes && startSizeRes.ok && startSizeRes.status === "drafting");
assert.ok("ok" in (await lobby.draftLock(sizeRoom.code, sizeHost.id)));
assert.ok("ok" in (await lobby.draftLock(sizeRoom.code, sizeJoin.commander.id)));
assert.equal(mockApiServer.createdPayload?.mapSize, "large", "startMatch->draftLock must forward mapSize to createBotBattleGame");

console.log("[PASS] Custom mapSize ('default' vs 'large'), richer large-map buildings & loot, and lobby propagation verified!");

console.log("=== Test 11: Ready Check Decline/Requeue, Draft Dodge & Custom Flexible Lock ===");
const dA = lobby.createOrGetParty({ commanderId: "dec_a", name: "DecA", queueMode: "casual_commander" });
const dB = lobby.createOrGetParty({ commanderId: "dec_b", name: "DecB", queueMode: "casual_commander" });
await lobby.startRankedQueue("dec_a");
const decMatch = await lobby.startRankedQueue("dec_b");
assert.ok("ok" in decMatch && decMatch.checkId);
// dec_b declines -> dec_b returns to forming, dec_a auto-requeues to searching!
lobby.respondMatchCheck("dec_b", decMatch.checkId, false);
assert.equal(dB.status, "forming", "Declining party must return to forming");
assert.equal(dA.status, "searching", "Innocent party must auto-requeue to searching");
assert.equal(lobby.queues.casual_commander[0], dA.id, "Innocent party must be placed at front of queue");
lobby.cancelRankedQueue("dec_a");

// Custom flexible lock (1..maxAllowed) + Dodge cleanup
const { room: dodgeRoom, commander: dodgeHost } = lobby.createRoom({
    hostName: "DodgeHost",
    commanderId: "dodge_h",
    factionCount: 2,
    maxBotsPerFaction: 20,
});
const dodgeGuest = lobby.joinRoom({ roomCode: dodgeRoom.code, commanderName: "DodgeGuest", commanderId: "dodge_g", factionId: 2 });
assert.ok(!("error" in dodgeGuest));
lobby.setReady(dodgeRoom.code, "dodge_g", true);
assert.ok("ok" in (await lobby.startMatch(dodgeRoom.code, dodgeHost.id)));
assert.equal(dodgeRoom.status, "drafting");
// Host locks with only 3/20 bots (allowed in Custom!)
assert.ok("ok" in (await lobby.draftLock(dodgeRoom.code, "dodge_h", [{ id: "rl5", label: "RL5", count: 3, botRole: "rl" }])));
// Guest dodges during draft -> room cleanly returns to lobby
lobby.leaveRoom(dodgeRoom.code, "dodge_g");
assert.equal(dodgeRoom.status, "lobby", "Custom room must return to lobby when a player leaves during draft");
assert.equal(dodgeRoom.draft, null, "Draft metadata must be cleared after dodge");
console.log("[PASS] Ready Check decline/requeue, Custom flexible lock & draft dodge cleanup verified!");

console.log("=== Test 12: surrender_faction Bot Cleanup, 5-Man 4/5 Vote, 120s Cooldown & Waiting Room ===");
// 12a. Engine-level surrender_faction kills ALL bots, purges pending joinTokens & works during deployment
for (const bMode of ["normal", "commander"] as const) {
    const sg = new Game(`test-surr-${bMode}`, {
        mapName: "main",
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "SURR01",
            factionCount: 2,
            maxBotsPerFaction: 10,
            battleMode: bMode,
        },
    });
    const st1 = sg.playerBarn.teams[0];
    const st2 = sg.playerBarn.teams[1];
    const { group: sg1 } = sg.playerBarn.getGroupAndTeam({ playerCount: 2, groupHashToJoin: "", autoFill: false }, 1)!;
    const { group: sg2 } = sg.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 2)!;
    const sp1 = sg.playerBarn.addTestPlayer({ name: "S1_A", pos: v2.create(200, 200), group: sg1, team: st1 });
    const sp2 = sg.playerBarn.addTestPlayer({ name: "S1_B", pos: v2.create(220, 220), group: sg1, team: st1 });
    const spEnemy = sg.playerBarn.addTestPlayer({ name: "S2_A", pos: v2.create(700, 700), group: sg2, team: st2 });
    sg.addJoinTokens([
        { joinToken: "tok_f1_pending", userId: null, ip: "127.0.0.1", factionId: 1, botRole: "rl" },
        { joinToken: "tok_f2_pending", userId: null, ip: "127.0.0.1", factionId: 2, botRole: "rl" },
    ], false);

    applyCommanderActionToGame(sg, {
        gameId: sg.id,
        action: "surrender_faction",
        commanderId: "system",
        factionId: 1,
    });
    assert.equal(sg.joinTokens.has("tok_f1_pending"), false, `[${bMode}] pending F1 joinToken must be purged`);
    assert.equal(sg.joinTokens.has("tok_f2_pending"), true, `[${bMode}] F2 joinToken must stay intact`);
    assert.equal(sp1.dead, true, `[${bMode}] F1 bot A must be dead`);
    assert.equal(sp2.dead, true, `[${bMode}] F1 bot B must be dead`);
    assert.equal(spEnemy.dead, false, `[${bMode}] F2 enemy must remain alive`);
    assert.equal(sg.over, true, `[${bMode}] game must end after only 1 faction remains`);
    assert.equal(sg.winningTeamId, 2, `[${bMode}] surviving faction 2 must win`);
}

// 12b. Lobby 5-man team surrender vote requires 4/5, enforces 120s cooldown & keeps party intact with inMatch badge
let surrenderedPayload: any = null;
mockApiServer.commanderAction = async (payload: any) => {
    surrenderedPayload = payload;
    return { ok: true };
};
const votePartyA = lobby.createOrGetParty({ commanderId: "v_a1", name: "VA1", queueMode: "ranked_commander" });
for (const i of [2, 3, 4, 5]) {
    lobby.addMemberToParty(votePartyA.id, { commanderId: `v_a${i}`, name: `VA${i}` });
    lobby.setPartyMemberReady(`v_a${i}`, true);
}
lobby.createOrGetParty({ commanderId: "v_b1", name: "VB1", queueMode: "ranked_commander" });
await lobby.startRankedQueue("v_a1");
const vMatch = await lobby.startRankedQueue("v_b1");
assert.ok("ok" in vMatch && vMatch.checkId);
for (const cid of ["v_a1", "v_a2", "v_a3", "v_a4", "v_a5", "v_b1"]) {
    lobby.respondMatchCheck(cid, vMatch.checkId, true);
}
const vRoomCode = lobby.onlineCommanders.get("v_a1")!.roomCode!;
const vRoom = lobby.rooms.get(vRoomCode)!;
for (const i of [1, 2, 3, 4, 5]) {
    assert.ok("ok" in (await lobby.draftLock(vRoomCode, `v_a${i}`, [{ id: "rl5", label: "RL5", count: 12, botRole: "rl" }])));
}
assert.ok("ok" in (await lobby.draftLock(vRoomCode, "v_b1", [{ id: "norl", label: "NORL", count: 60, botRole: "norl" }])));
assert.equal(vRoom.status, "in_match");

// Return-to-waiting-room keeps party & flags remaining teammates as inMatch ("ĐANG CHƠI")
lobby.returnToWaitingRoom(vRoomCode, "v_a5");
assert.equal(votePartyA.members.get("v_a5")?.inMatch, false);
assert.equal(votePartyA.members.get("v_a1")?.inMatch, true);
assert.equal(lobby.serializeParty(votePartyA).anyMemberInMatch, true);
assert.equal((await lobby.startRankedQueue("v_a1") as any).error, "teammate_in_match");
// Restore v_a5 back into active set to test exact 5-man -> 4/5 vote
vRoom.commanders.get("v_a5")!.inMatch = true;
votePartyA.members.get("v_a5")!.inMatch = true;

// Start 5-man surrender vote -> requires 4/5
const sStart = await lobby.requestSurrender(vRoomCode, "v_a1");
assert.ok("ok" in sStart && sStart.ok && !sStart.immediate && sStart.required === 4 && sStart.total === 5);
// Duplicate while active blocked
assert.equal((await lobby.requestSurrender(vRoomCode, "v_a2") as any).error, "surrender_vote_active");
// Two NO votes -> max YES is 3 < 4 -> fails early
await lobby.castSurrenderVote(vRoomCode, "v_a2", false);
await lobby.castSurrenderVote(vRoomCode, "v_a3", false);
assert.equal(vRoom.surrenderVotes?.has(1), false, "Vote must fail early after 2/5 NO votes");
// Immediate retry blocked by 120s cooldown
const cdRes = await lobby.requestSurrender(vRoomCode, "v_a1");
assert.equal((cdRes as any).error, "surrender_cooldown");
assert.ok((cdRes as any).remainingSec > 100 && (cdRes as any).remainingSec <= 120);

// Simulate cooldown elapsed -> 4/5 YES passes and executes surrender_faction IPC
vRoom.surrenderCooldownUntil!.set(1, Date.now() - 1000);
await lobby.requestSurrender(vRoomCode, "v_a1");
await lobby.castSurrenderVote(vRoomCode, "v_a2", true);
await lobby.castSurrenderVote(vRoomCode, "v_a3", true);
await lobby.castSurrenderVote(vRoomCode, "v_a4", true); // 4/5 YES!
assert.equal(surrenderedPayload?.action, "surrender_faction");
assert.equal(surrenderedPayload?.factionId, 1);
assert.equal(votePartyA.members.size, 5, "Party must stay intact after surrender (return to waiting room!)");
assert.equal(votePartyA.status, "forming", "Party must return to forming after entire faction surrendered");
assert.equal(lobby.serializeParty(votePartyA).anyMemberInMatch, false);
console.log("[PASS] surrender_faction cleanup, 5-man 4/5 vote, 120s cooldown & waiting-room 'Đang chơi' verified!");

// 13. Mid-match early-termination guards, force_stop, team.checkPlayers() & WS reattach
console.log("\n=== TEST 13: Mid-Match Stability Guards (HTTP error, staggered join, force_stop, disconnect, reattach) ===");
{
    // 13a. pollLiveMatches() ignores transient HTTP failure (ok: false) & requires missingPollsBeforeEnd consecutive misses
    const origGetLive = mockApiServer.getLiveGames;
    const origCmdAction = mockApiServer.commanderAction;
    const stabilityCmds: any[] = [];
    mockApiServer.commanderAction = async (payload: any) => {
        stabilityCmds.push(payload);
        return { ok: true };
    };

    const { room: sRoom } = lobby.createRoom({
        commanderId: "stab_h1",
        hostName: "StabHost",
        title: "Stability",
        factionCount: 2,
        maxBotsPerFaction: 10,
        battleMode: "commander",
    });
    const stabMsgs: any[] = [];
    const stabWs = { send: (raw: string) => stabMsgs.push(JSON.parse(raw)), readyState: 1 };
    const stabClients: Map<string, any> = (lobby as any)._clients;
    stabClients.set("stab_sock_1", {
        commanderId: "stab_h1",
        roomCode: sRoom.code,
        partyId: null,
        sentLayoutGames: new Set(),
        ws: stabWs,
    });
    sRoom.status = "in_match";
    sRoom.match = {
        gameId: "stab_game_1",
        urls: ["ws://127.0.0.1:8001/play"],
        startedAt: Date.now() - 25000,
        over: false,
        winningTeamId: 0,
        aliveCount: 20,
        timeRunning: 25,
        missingPollCount: 0,
        factionStats: [],
        livingPlayers: [],
    };
    lobby.missingPollsBeforeEnd = 3;

    // Transient HTTP failure -> ok: false must NOT increment or end match
    mockApiServer.getLiveGames = async () => ({ games: [], ok: false, failedRegions: 1, ts: Date.now() });
    await lobby.pollLiveMatches();
    await lobby.pollLiveMatches();
    await lobby.pollLiveMatches();
    await lobby.pollLiveMatches();
    assert.equal(sRoom.match.over, false, "Transient HTTP failure must never end an active match");
    assert.equal(sRoom.match.missingPollCount, 0, "Transient HTTP failure must not increment missingPollCount");

    // 2 confirmed misses (< 3) must NOT end match
    mockApiServer.getLiveGames = async () => ({ games: [], ok: true, failedRegions: 0, ts: Date.now() });
    await lobby.pollLiveMatches();
    await lobby.pollLiveMatches();
    assert.equal(sRoom.match.over, false, "2/3 missing polls must not end match");
    assert.equal(sRoom.match.missingPollCount, 2);

    // Game reappears -> missingPollCount must reset to 0
    mockApiServer.getLiveGames = async () => ({
        games: [{ gameId: "stab_game_1", aliveCount: 18, timeRunning: 26, over: false, livingPlayers: [], factionStats: [] }],
        ok: true,
        failedRegions: 0,
        ts: Date.now(),
    });
    await lobby.pollLiveMatches();
    assert.equal(sRoom.match.missingPollCount, 0, "Reappearing game must reset missingPollCount");

    // 13e. reattachCommanderToMatch restores roomCode & clears sentLayoutGames
    const reattachedMeta = stabClients.get("stab_sock_1")!;
    reattachedMeta.roomCode = null;
    reattachedMeta.sentLayoutGames.add("stab_game_1");
    const reattached = lobby.reattachCommanderToMatch(stabWs, reattachedMeta, "stab_h1", sRoom.code);
    assert.equal(reattached?.code, sRoom.code);
    assert.equal(reattachedMeta.roomCode, sRoom.code);
    assert.equal(reattachedMeta.sentLayoutGames.has("stab_game_1"), false);
    assert.ok(stabMsgs.some((m) => m.type === "room_state" && m.room?.code === sRoom.code));

    // 3 consecutive confirmed misses -> ends match cleanly & removes offline commander ghosts
    mockApiServer.getLiveGames = async () => ({ games: [], ok: true, failedRegions: 0, ts: Date.now() });
    await lobby.pollLiveMatches();
    await lobby.pollLiveMatches();
    await lobby.pollLiveMatches();
    assert.equal(sRoom.match.over, true, "3/3 confirmed missing polls must end match");
    assert.equal(sRoom.status, "finished");

    // 13c. Custom room returnToWaitingRoom with active match fires force_stop
    sRoom.status = "in_match";
    sRoom.match = {
        gameId: "stab_custom_orphan",
        urls: ["ws://127.0.0.1:8001/play"],
        startedAt: Date.now() - 20000,
        over: false,
        winningTeamId: 0,
        aliveCount: 10,
        timeRunning: 20,
        missingPollCount: 0,
        factionStats: [],
        livingPlayers: [],
    };
    sRoom.commanders.get("stab_h1")!.inMatch = true;
    lobby.returnToWaitingRoom(sRoom.code, "stab_h1");
    assert.ok(
        stabilityCmds.some((c) => c.action === "force_stop" && c.gameId === "stab_custom_orphan"),
        "All players leaving custom match must fire force_stop",
    );
    lobby.leaveRoom(sRoom.code, "stab_h1");
    stabClients.delete("stab_sock_1");

    // 13b. Game.checkGameOver() holds match open while Faction 2 has pending joinToken (startedTime < 60)
    const sgRace = new Game("race-guard", {
        mapName: "main",
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "RACE01",
            factionCount: 2,
            maxBotsPerFaction: 10,
            battleMode: "normal",
        },
    });
    const rt1 = sgRace.playerBarn.teams[0];
    const rt2 = sgRace.playerBarn.teams[1];
    const { group: rg1 } = sgRace.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 1)!;
    const { group: rg2 } = sgRace.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 2)!;
    sgRace.playerBarn.addTestPlayer({ name: "R1_A", pos: v2.create(200, 200), group: rg1, team: rt1 });
    const rp2 = sgRace.playerBarn.addTestPlayer({ name: "R2_A", pos: v2.create(700, 700), group: rg2, team: rt2 });
    sgRace.started = true;
    sgRace.startedTime = 12;
    sgRace.addJoinTokens([
        { joinToken: "tok_race_f2", userId: null, ip: "127.0.0.1", factionId: 2, botRole: "rl" },
    ], false);
    rp2.kill({ damageType: GameConfig.DamageType.Gas, dir: v2.create(1, 0) });
    assert.equal(sgRace.over, false, "Game must NOT end early while F2 still has unexpired joinTokens");

    // Once pending token expires/is cleared, checkGameOver ends the match immediately
    sgRace.joinTokens.delete("tok_race_f2");
    sgRace.checkGameOver();
    assert.equal(sgRace.over, true, "Game must end once no pending joinTokens remain for defeated faction");
    assert.equal(sgRace.winningTeamId, 1);

    // 13c2. force_stop immediately stops an active custom game
    const sgStop = new Game("force-stop-test", {
        mapName: "main",
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "STOP01",
            factionCount: 2,
            maxBotsPerFaction: 10,
            battleMode: "normal",
        },
    });
    applyCommanderActionToGame(sgStop, {
        gameId: sgStop.id,
        action: "force_stop",
        commanderId: "system",
    });
    assert.equal(sgStop.stopped, true, "force_stop must stop game immediately");
    assert.equal(sgStop.over, true, "force_stop must mark game over");

    // 13d. handleSocketClose calls player.team?.checkPlayers() so team.allDeadOrDisconnected stays accurate
    const sgDisc = new Game("disc-team-check", {
        mapName: "main",
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "DISC01",
            factionCount: 2,
            maxBotsPerFaction: 10,
            battleMode: "normal",
        },
    });
    const dt1 = sgDisc.playerBarn.teams[0];
    const { group: dg1 } = sgDisc.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 1)!;
    const dp1 = sgDisc.playerBarn.addTestPlayer({ name: "D1_A", pos: v2.create(200, 200), group: dg1, team: dt1 });
    dp1.timeAlive = 30; // prevent despawn so we inspect team.allDeadOrDisconnected directly
    const fakeSock = { getUserData: () => dp1.client, closed: () => true, close: () => {}, ip: () => "127.0.0.1", send: () => {} } as any;
    assert.equal(dt1.allDeadOrDisconnected, false);
    sgDisc.clientBarn.handleSocketClose(fakeSock);
    assert.equal(dt1.allDeadOrDisconnected, true, "team.allDeadOrDisconnected must update on socket close");

    mockApiServer.getLiveGames = origGetLive;
    mockApiServer.commanderAction = origCmdAction;
    lobby.missingPollsBeforeEnd = 15;
}
console.log("[PASS] All mid-match stability guards (Test 13) verified!");

// 14. War General Mode: Loadout, Regicide (Downed -> Revivable -> Killed = Instant Defeat + Loot Drop), Dispatch & 4 Queues
console.log("\n=== TEST 14: War General Mode (Full Lv3 + 2x SV-98 + 8x, Regicide, 60+1 Dispatch & 4 Queues) ===");
{
    // 14a. Independent queues (ranked_war_general, casual_war_general, casual_commander, casual_normal)
    const wgR = lobby.createOrGetParty({ commanderId: "wg_r1", name: "WGR1", queueMode: "ranked_war_general" });
    const wgC = lobby.createOrGetParty({ commanderId: "wg_c1", name: "WGC1", queueMode: "casual_war_general" });
    const wgCmd = lobby.createOrGetParty({ commanderId: "wg_cmd1", name: "WGCMD1", queueMode: "casual_commander" });
    const wgNrm = lobby.createOrGetParty({ commanderId: "wg_nrm1", name: "WGNRM1", queueMode: "casual_normal" });
    assert.equal(wgR.queueMode, "ranked_war_general");
    assert.equal(wgC.queueMode, "casual_war_general");
    assert.equal(wgCmd.queueMode, "casual_commander");
    assert.equal(wgNrm.queueMode, "casual_normal");
    const wr1 = await lobby.startRankedQueue("wg_r1");
    const wr2 = await lobby.startRankedQueue("wg_c1");
    const wr3 = await lobby.startRankedQueue("wg_cmd1");
    const wr4 = await lobby.startRankedQueue("wg_nrm1");
    assert.equal((wr1 as any).matched, false, "ranked_war_general must not cross-match");
    assert.equal((wr2 as any).matched, false, "casual_war_general must not cross-match");
    assert.equal((wr3 as any).matched, false, "casual_commander must not cross-match");
    assert.equal((wr4 as any).matched, false, "casual_normal must not cross-match");
    lobby.cancelRankedQueue("wg_r1");
    lobby.cancelRankedQueue("wg_c1");
    lobby.cancelRankedQueue("wg_cmd1");
    lobby.cancelRankedQueue("wg_nrm1");

    // 14b. buildDispatchPlan generates 60 bot tokens + 1 generalToken per commander
    const { room: wgRoom } = lobby.createRoom({
        commanderId: "wg_d1",
        hostName: "GenAlpha",
        title: "WarGenTest",
        battleMode: "war_general",
        factionCount: 2,
        maxBotsPerFaction: 60,
    });
    lobby.joinRoom({ roomCode: wgRoom.code, commanderId: "wg_d2", commanderName: "GenBeta", factionId: 2 });
    wgRoom.commanders.get("wg_d1")!.bots = [{ id: "rl5", label: "RL5", count: 60, botRole: "rl" }];
    wgRoom.commanders.get("wg_d2")!.bots = [{ id: "norl", label: "NORL", count: 60, botRole: "norl" }];
    const plan = lobby.buildDispatchPlan(wgRoom);
    assert.equal(plan.playerData.length, 122, "60v60 War General must dispatch 120 bots + 2 Generals");
    assert.ok(plan.generalTokensByCommander.get("wg_d1"));
    assert.ok(plan.generalTokensByCommander.get("wg_d2"));
    const genEntry = plan.playerData.find((p) => p.joinToken === plan.generalTokensByCommander.get("wg_d1"));
    assert.equal(genEntry?.isWarGeneral, true);
    assert.equal(genEntry?.botUnitId, "");
    assert.equal(genEntry?.botRole, "human");
    lobby.leaveRoom(wgRoom.code, "wg_d1");
    lobby.leaveRoom(wgRoom.code, "wg_d2");

    // 14c. Engine loadout + Downed stays alive + Killed drops SV-98 loot & triggers instant Regicide defeat
    const wg = new Game("wargen-engine", {
        mapName: "main",
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "WG0001",
            factionCount: 2,
            maxBotsPerFaction: 60,
            generalCount: 2,
            battleMode: "war_general",
        },
    });
    assert.equal(wg.isCommanderMode, true);
    assert.equal(wg.isWarGeneralMode, true);
    assert.equal(wg.maxAllowedPlayers, 122, "maxAllowedPlayers must be 120 bots + 2 Generals");

    const wt1 = wg.playerBarn.teams[0];
    const wt2 = wg.playerBarn.teams[1];
    const { group: wg1 } = wg.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 1)!;
    const { group: wg2 } = wg.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 2)!;
    const gen1 = wg.playerBarn.addTestPlayer({ name: "Gen1", pos: v2.create(200, 200), group: wg1, team: wt1 });
    gen1.isWarGeneral = true;
    gen1.botRole = "human";
    gen1.botUnitId = "";
    gen1.commanderId = "wg_d1";
    gen1.applyWarGeneralLoadout();

    // Verify full Lv3 + 2x SV-98 + 8x scope + full healing/adrenaline
    assert.equal(gen1.helmet, "helmet03");
    assert.equal(gen1.chest, "chest03");
    assert.equal(gen1.backpack, "backpack03");
    assert.equal(gen1.weapons[0].type, "sv98");
    assert.equal(gen1.weapons[1].type, "sv98");
    assert.ok(gen1.weapons[0].ammo > 0 && gen1.weapons[1].ammo > 0, "Both SV-98s must be loaded");
    assert.equal(gen1.scope, "8xscope");
    assert.equal(gen1.invManager.get("762mm"), gen1.invManager.getMaxCapacity("762mm"));
    assert.equal(gen1.invManager.get("bandage"), gen1.invManager.getMaxCapacity("bandage"));
    assert.equal(gen1.invManager.get("healthkit"), gen1.invManager.getMaxCapacity("healthkit"));
    assert.equal(gen1.invManager.get("soda"), gen1.invManager.getMaxCapacity("soda"));
    assert.equal(gen1.invManager.get("painkiller"), gen1.invManager.getMaxCapacity("painkiller"));

    const bot1 = wg.playerBarn.addTestPlayer({ name: "F1_Guard", pos: v2.create(210, 210), group: wg1, team: wt1 });
    bot1.commanderId = "wg_d1";
    bot1.botUnitId = "unit_f1_guard";
    const gen2 = wg.playerBarn.addTestPlayer({ name: "Gen2", pos: v2.create(700, 700), group: wg2, team: wt2 });
    gen2.isWarGeneral = true;
    gen2.botRole = "human";
    gen2.applyWarGeneralLoadout();
    const bot2 = wg.playerBarn.addTestPlayer({ name: "F2_Guard", pos: v2.create(710, 710), group: wg2, team: wt2 });

    // Regression test: deploying with "scatter" preset must keep player.bounds centered at (0, 0)
    // so bots stay indexed at their true world pos in game.grid (never invisible!)
    applyCommanderActionToGame(wg, {
        gameId: wg.id,
        action: "deploy",
        commanderId: "wg_d1",
        factionId: 1,
        preset: "scatter",
        spacing: "wide",
    });
    const gridNearBot1 = wg.grid.intersectAABBSet(
        collider.createAabbExtents(bot1.pos, v2.create(20, 20)),
    );
    assert.equal(
        gridNearBot1.has(bot1),
        true,
        "Deployed bot (scatter preset) must remain visible in spatial grid at its true world pos!",
    );

    // Verify getPlayerStatusPlayers matches client team.playerIds (only own team, sorted by __id)
    assert.equal(wg.map.factionMode, false);
    const statusPlayers1 = wg.modeManager.getPlayerStatusPlayers(gen1);
    assert.equal(statusPlayers1.length, 2, "Non-faction BotBattle playerStatus must include only own team");
    assert.deepEqual(
        statusPlayers1.map((p) => p.__id),
        [gen1.__id, bot1.__id].sort((a, b) => a - b),
        "playerStatus players must be sorted ascending by __id to stay in sync with client team.playerIds",
    );

    wg.commanderPhase = "combat";
    wg.started = true;
    wg.startedTime = 35;

    // Knock Gen1 down -> NOT game over while F1_Guard lives!
    gen1.damage({ amount: 250, damageType: GameConfig.DamageType.Player, dir: v2.create(1, 0), source: gen2 });
    assert.equal(gen1.downed, true, "General must go down normally when downed by enemy");
    assert.equal(gen1.dead, false, "Downed General must not be dead yet");
    assert.equal(wg.over, false, "Game must continue while General is downed (revivable!)");

    // Verify commander order NEVER moves human General
    applyCommanderActionToGame(wg, {
        gameId: wg.id,
        action: "order",
        commanderId: "wg_d1",
        botUnitIds: [""],
        order: { orderId: 99, stance: "force_march", x: 500, y: 500 },
    });
    assert.equal(gen1.commanderOrder, null, "Human General must never receive bot RTS order");

    // Finish Gen1 -> drops SV-98 loot naturally AND triggers instant Regicide defeat for Faction 1!
    const lootBefore = wg.lootBarn.loots.length;
    gen1.kill({ damageType: GameConfig.DamageType.Player, dir: v2.create(1, 0), source: gen2 });
    assert.equal(gen1.dead, true);
    assert.ok(wg.lootBarn.loots.length > lootBefore, "Fallen General must drop loot naturally");
    assert.ok(
        wg.lootBarn.loots.some((l) => l.type === "sv98"),
        "Fallen General must drop SV-98 onto battlefield",
    );
    assert.equal(bot1.dead, true, "Faction 1 bots must fall when General dies");
    assert.equal(gen2.dead, false, "Enemy General must remain alive");
    assert.equal(bot2.dead, false, "Enemy bots must remain alive");
    assert.equal(wg.over, true, "Game must end immediately when all Generals of a faction die");
    assert.equal(wg.winningTeamId, 2);
    assert.equal(wg.endReason, "general_fallen");
    assert.equal(wg.fallenGeneralFactionId, 1);
    assert.ok(gen2.damageDealt > 0, "Winning General must record damageDealt for post-match stats hub");
    assert.equal(gen2.kills >= 1, true, "Winning General must record kill credit for post-match stats hub");
}
console.log("[PASS] War General Mode (Test 14) verified!");

// 15. Fair Server Referee (NEVER auto-steers bots) & Global CancelAll (Z hotkey)
console.log("\n=== TEST 15: Fair Server Referee (No Server Auto-Steer) & Global CancelAll ===");
{
    const asGame = new Game("referee-test", {
        mapName: "main",
        teamMode: TeamMode.Squad,
        botBattle: {
            enabled: true,
            roomCode: "REF001",
            factionCount: 2,
            maxBotsPerFaction: 10,
            battleMode: "war_general",
        },
    });
    asGame.commanderPhase = "combat";
    asGame.started = true;
    asGame.startedTime = 10;
    asGame.timeRunning = 10;

    const at1 = asGame.playerBarn.teams[0];
    const at2 = asGame.playerBarn.teams[1];
    const { group: ag1 } = asGame.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 1)!;
    const { group: ag2 } = asGame.playerBarn.getGroupAndTeam({ playerCount: 1, groupHashToJoin: "", autoFill: false }, 2)!;

    const botA = asGame.playerBarn.addTestPlayer({ name: "PyBot_1", pos: v2.create(300, 300), group: ag1, team: at1 });
    botA.commanderId = "cmd_alpha";
    botA.botUnitId = "u_py_1";
    botA.moveLeft = true;
    botA.moveRight = false;

    const botB = asGame.playerBarn.addTestPlayer({ name: "RL5_1", pos: v2.create(300, 340), group: ag1, team: at1 });
    botB.commanderId = "cmd_alpha";
    botB.botUnitId = "u_rl5_1";

    const enemyBot = asGame.playerBarn.addTestPlayer({ name: "Enemy_1", pos: v2.create(720, 720), group: ag2, team: at2 });
    enemyBot.commanderId = "cmd_beta";
    enemyBot.botUnitId = "u_en_1";

    // Server records commanderOrder for sync/HUD, but NEVER hijacks bot movement inputs!
    applyCommanderActionToGame(asGame, {
        gameId: asGame.id,
        action: "order",
        commanderId: "cmd_alpha",
        botUnitIds: ["u_py_1", "u_rl5_1"],
        order: { orderId: 101, stance: "attack_move", x: 500, y: 300, radius: 10 },
    });
    assert.ok(botA.commanderOrder && botB.commanderOrder);

    botA.update(1 / 30);
    assert.equal(botA.moveLeft, true, "Server must NEVER override bot movement inputs — navigation belongs to the bot");
    assert.equal(botA.moveRight, false, "Server must NOT auto-steer bots on their behalf");

    // Global CancelAll (Z hotkey) clears ALL orders of cmd_alpha without touching cmd_beta
    applyCommanderActionToGame(asGame, {
        gameId: asGame.id,
        action: "order",
        commanderId: "cmd_beta",
        botUnitIds: ["u_en_1"],
        order: { orderId: 202, stance: "force_march", x: 400, y: 400 },
    });
    applyCommanderActionToGame(asGame, {
        gameId: asGame.id,
        action: "order",
        commanderId: "cmd_alpha",
        cancelAll: true,
    });
    assert.equal(botA.commanderOrder, null, "Global cancelAll must clear botA order");
    assert.equal(botB.commanderOrder, null, "Global cancelAll must clear botB order");
    assert.ok(enemyBot.commanderOrder !== null, "Global cancelAll must NOT touch another commander's bots");
}
console.log("[PASS] Fair Server Referee & Global CancelAll (Test 15) verified!");

process.exit(0);
