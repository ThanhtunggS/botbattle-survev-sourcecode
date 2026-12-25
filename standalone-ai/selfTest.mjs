// End-to-End Self-Test for Standalone Survev AI + Integrated RFC 6455 WebSocket
// Zero external dependencies: spins up mockServer.mjs, connects 2 WsBotClient instances,
// verifies HTTP matchmaking, WS upgrade, binary protocol round-trip, and AI movement/aiming.

import assert from "assert";
import url from "url";

const { pathToFileURL } = url;
import { PROTOCOL_VERSION } from "./defsData.mjs";
import { startMockServer } from "./mockServer.mjs";
import { findGame, IntegratedWebSocket } from "./ws.mjs";
import { WsBotClient } from "./wsBotClient.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runSelfTest() {
    console.log("1. Starting built-in zero-dependency mock Survev server...");
    const srv = await startMockServer({ port: 0, addDummyTarget: true });
    console.log(`   Mock server listening at ${srv.apiUrl}`);

    const bots = [];
    try {
        console.log("2. Testing HTTP POST /api/find_game_v2 matchmaking...");
        const fg1 = await findGame(srv.apiUrl, { region: "local", version: PROTOCOL_VERSION });
        const fg2 = await findGame(srv.apiUrl, { region: "local", version: PROTOCOL_VERSION });
        assert.strictEqual(fg1.type, "success");
        assert.strictEqual(fg2.type, "success");
        assert.ok(fg1.res.urls[0].startsWith("ws://"));

        console.log("3. Connecting 2 AI bots via IntegratedWebSocket (RFC 6455)...");
        const bot1 = new WsBotClient({
            wsUrl: fg1.res.urls[0],
            joinToken: fg1.res.joinToken,
            name: "AlphaBot",
            tickRateHz: 33,
            createConnection: (url, opts) => new IntegratedWebSocket(url, opts),
        });
        const bot2 = new WsBotClient({
            wsUrl: fg2.res.urls[0],
            joinToken: fg2.res.joinToken,
            name: "BravoBot",
            tickRateHz: 33,
            createConnection: (url, opts) => new IntegratedWebSocket(url, opts),
        });
        bots.push(bot1, bot2);

        await Promise.all([bot1.connect(), bot2.connect()]);

        // Wait briefly for JoinedMsg + MapMsg + initial UpdateMsg
        for (let i = 0; i < 40; i++) {
            if (bot1.joined && bot1.mapLoaded && bot2.joined && bot2.mapLoaded) {
                break;
            }
            await sleep(25);
        }
        assert.ok(bot1.joined && bot1.mapLoaded, "Bot 1 did not finish joining/loading map");
        assert.ok(bot2.joined && bot2.mapLoaded, "Bot 2 did not finish joining/loading map");

        const p1Start = { ...bot1.world.getSelf().pos };
        const p2Start = { ...bot2.world.getSelf().pos };

        console.log("4. Running ~100 AI decision ticks (~3s @ 33Hz)...");
        bot1.startLoop();
        bot2.startLoop();
        await sleep(3100);
        bot1.stopLoop();
        bot2.stopLoop();

        const p1End = bot1.world.getSelf().pos;
        const p2End = bot2.world.getSelf().pos;
        const moved1 = Math.hypot(p1End.x - p1Start.x, p1End.y - p1Start.y);
        const moved2 = Math.hypot(p2End.x - p2Start.x, p2End.y - p2Start.y);

        console.log(
            `   AlphaBot: ticks=${bot1.stats.ticks}, inputs=${bot1.stats.inputsSent}, updates=${bot1.stats.updatesRecv}, moved=${moved1.toFixed(2)}u, mode=${(bot1.lastCommand && bot1.lastCommand.mode) || "IDLE"}`,
        );
        console.log(
            `   BravoBot: ticks=${bot2.stats.ticks}, inputs=${bot2.stats.inputsSent}, updates=${bot2.stats.updatesRecv}, moved=${moved2.toFixed(2)}u, mode=${(bot2.lastCommand && bot2.lastCommand.mode) || "IDLE"}`,
        );

        assert.ok(bot1.stats.ticks >= 40, `Expected >=40 ticks for bot1, got ${bot1.stats.ticks}`);
        assert.ok(bot2.stats.ticks >= 40, `Expected >=40 ticks for bot2, got ${bot2.stats.ticks}`);
        assert.ok(bot1.stats.inputsSent >= 40, "Expected >=40 InputMsgs sent by bot1");
        assert.ok(bot1.stats.updatesRecv >= 20, "Expected >=20 UpdateMsgs received by bot1");
        assert.ok(moved1 > 1.0 || moved2 > 1.0, "Expected AI bots to move across the arena");

        console.log("PASS: Standalone AI + Integrated WebSocket self-test passed!");
    } finally {
        for (const b of bots) b.dispose();
        await srv.stop();
    }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    runSelfTest().catch((err) => {
        console.error("FAIL:", err);
        process.exit(1);
    });
}
