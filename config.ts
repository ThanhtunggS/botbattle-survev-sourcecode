import hjson from "hjson";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ConfigType, PartialConfig } from "./configType.ts";
import { TeamMode } from "./shared/gameConfig.ts";
import { util } from "./shared/utils/util.ts";

export const configFileName = "survev-config.hjson";

export function getConfig(isProduction: boolean, dir: string) {
    const isDev = !isProduction;

    const config: ConfigType = {
        apiServer: {
            host: "0.0.0.0",
            port: 8000,
        },
        gameServer: {
            host: "0.0.0.0",
            port: 8001,
            apiServerUrl: "",
            thisRegion: "local",
            firstGamePort: 9000,
            maxGames: 64,
        },
        vite: {
            host: "127.0.0.1",
            port: 3000,
        },
        regions: {},
        proxies: {},
        modes: [
            { mapName: "main", teamMode: TeamMode.Solo, enabled: true },
            { mapName: "main", teamMode: TeamMode.Duo, enabled: true },
            { mapName: "main", teamMode: TeamMode.Squad, enabled: true },
        ],
        clientTheme: "main",
        passType: "pass_survivr2",
        gameTps: 100,
        netSyncTps: 33,
        logging: {
            logDate: true,
            infoLogs: true,
            debugLogs: isDev,
            warnLogs: true,
            errorLogs: true,
        },
        database: {
            enabled: false,
            host: "127.0.0.1",
            user: "survev",
            password: "survev",
            database: "survev",
            port: 5432,
        },
        oauthRedirectURI: "",
        oauthBasePath: "/",
        secrets: {
            SURVEV_API_KEY: "",
            SURVEV_IP_SECRET: "",
        },
        captchaEnabled: false,
        cachingEnabled: false,
        rateLimitsEnabled: false,
        uniqueInGameNames: true,
        debug: {
            spawnMode: "default",
            allowBots: isDev,
            allowEditMsg: isDev,
            allowMockAccount: isDev,
        },
        defaultItems: {},
        bots: {
            enabled: false,
            count: 10,
            name: "SurvevBot",
            tickRateHz: 20,
            hunterMode: "none",
            targetNames: ["iExe"],
            spareNames: [],
            fillTeams: true,
        },
        performance: {
            maxConcurrentGames: 6,
            fairModeSlots: true,
            maxProcessReuses: 10,
            minIdleProcs: 1,
            keepAliveTimeoutMs: 25000,
            closeRoomWhenNoRl: false,
            disableBotPings: true,
        },
    };

    const dirname = import.meta?.dirname || __dirname;

    const configPath = path.join(dirname, dir, configFileName);

    let localConfig: PartialConfig = {};

    if (fs.existsSync(configPath)) {
        console.log(`Sourcing config ${configPath}`);
        const configText = fs.readFileSync(configPath).toString();
        localConfig = hjson.parse(configText);
    } else {
        console.log("Config file doesn't exist... creating BotBattle-ready default");
        localConfig = {
            // Ready-to-run defaults without requiring PostgreSQL or interactive setup
            database: {
                enabled: false,
            },
            gameServer: {
                apiServerUrl: `http://127.0.0.1:${config.apiServer.port}`,
                thisRegion: "local",
            },
            regions: {
                local: {
                    https: false,
                    address: `127.0.0.1:${config.gameServer.port}`,
                    l10n: "index-local",
                },
            },
            bots: {
                enabled: false,
            },
            secrets: {
                SURVEV_API_KEY: randomBytes(64).toString("base64"),
                SURVEV_IP_SECRET: randomBytes(32).toString("base64"),
            },
        };

        fs.writeFileSync(
            configPath,
            hjson.stringify(localConfig, { bracesSameLine: true }),
        );
    }

    util.mergeDeep(config, localConfig);

    // Optional runtime environment overrides for local server bot spawning
    if (process.env.SURVEV_BOT_ENABLED !== undefined) {
        const v = process.env.SURVEV_BOT_ENABLED.trim().toLowerCase();
        config.bots.enabled = v === "1" || v === "true" || v === "yes";
    }
    if (process.env.SURVEV_BOT_COUNT !== undefined) {
        const parsed = parseInt(process.env.SURVEV_BOT_COUNT, 10);
        if (Number.isFinite(parsed) && parsed >= 0) {
            config.bots.count = parsed;
        }
    }
    if (process.env.SURVEV_BOT_NAME) {
        config.bots.name = process.env.SURVEV_BOT_NAME.trim();
    }
    if (process.env.SURVEV_BOT_TICK_HZ !== undefined) {
        const hz = parseInt(process.env.SURVEV_BOT_TICK_HZ, 10);
        if (Number.isFinite(hz) && hz >= 5) {
            config.bots.tickRateHz = Math.min(33, hz);
        }
    }
    if (process.env.SURVEV_BOT_HUNTER) {
        const hm = process.env.SURVEV_BOT_HUNTER.trim().toLowerCase();
        if (hm === "none" || hm === "sole" || hm === "target") {
            config.bots.hunterMode = hm;
        }
    }
    if (process.env.SURVEV_BOT_TARGETS !== undefined) {
        config.bots.targetNames = process.env.SURVEV_BOT_TARGETS
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    }
    if (process.env.SURVEV_BOT_SPARE !== undefined) {
        config.bots.spareNames = process.env.SURVEV_BOT_SPARE
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
    }
    if (process.env.SURVEV_DEBUG_LOGS !== undefined) {
        const v = process.env.SURVEV_DEBUG_LOGS.trim().toLowerCase();
        config.logging.debugLogs = v === "1" || v === "true" || v === "yes";
    }
    if (process.env.SURVEV_MAX_CONCURRENT_GAMES !== undefined) {
        const n = parseInt(process.env.SURVEV_MAX_CONCURRENT_GAMES, 10);
        if (Number.isFinite(n) && n >= 0) {
            config.performance.maxConcurrentGames = Math.min(config.gameServer.maxGames, n);
        }
    }

    if (!config.oauthRedirectURI) {
        // apply this default after merging the local config
        // so if the local config changes the vite host and port it will still be right
        config.oauthRedirectURI = `http://${config.vite.host}:${config.vite.port}`;
    }
    const baseUrl = new URL(config.oauthRedirectURI);

    if (!config.gameServer.apiServerUrl) {
        const apiConnectHost = config.apiServer.host === "0.0.0.0" ? "127.0.0.1" : config.apiServer.host;
        config.gameServer.apiServerUrl = `http://${apiConnectHost}:${config.apiServer.port}`;
    }

    const googleLogin = !!(
        config.secrets.GOOGLE_CLIENT_ID && config.secrets.GOOGLE_SECRET_ID
    );
    const discordLogin = !!(
        config.secrets.DISCORD_CLIENT_ID && config.secrets.DISCORD_SECRET_ID
    );

    config.proxies[baseUrl.hostname] = {
        google: googleLogin,
        discord: discordLogin,
        mock: config.debug.allowMockAccount,
        ...config.proxies[baseUrl.hostname],
    };

    if (isDev || config.gameServer.thisRegion === "local") {
        config.regions.local ??= {
            https: false,
            address: `127.0.0.1:${config.gameServer.port}`,
            l10n: "index-local",
        };
    }

    return config;
}

export function saveConfig(dir: string, config: PartialConfig) {
    try {
        const dirname = import.meta?.dirname || __dirname;

        const configPath = path.join(dirname, dir, configFileName);

        const configText = fs.readFileSync(configPath).toString();
        const localConfig = hjson.parse(configText);

        const finalConfig = util.mergeDeep({}, localConfig, config);

        fs.writeFileSync(
            configPath,
            hjson.stringify(finalConfig, { bracesSameLine: true }),
        );
        console.log("Saved config file");
    } catch (err) {
        console.error("Failed saving config", err);
    }
}
