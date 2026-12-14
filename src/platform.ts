import { join } from "node:path";
import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from "homebridge";
import { DehumidifierAccessory } from "./accessory.ts";
import { parseConfig, type MonitorConfig } from "./config.ts";
import { FullBucketDetector, systemScheduler } from "./detector.ts";
import { PlugClient } from "./plugClient.ts";
import { PLATFORM_NAME, PLUGIN_NAME } from "./settings.ts";

export class DehumidifierPlatform implements DynamicPlatformPlugin {
    readonly #log: Logging;
    readonly #api: API;
    readonly #cached: PlatformAccessory[] = [];

    constructor(log: Logging, rawConfig: PlatformConfig, api: API) {
        this.#log = log;
        this.#api = api;

        let config: MonitorConfig;
        try {
            config = parseConfig(rawConfig);
        } catch (error) {
            log.error(`Invalid configuration, plugin not started: ${(error as Error).message}`);
            return;
        }

        api.on("didFinishLaunching", () => {
            this.#start(config).catch((error: unknown) => {
                log.error(describe(error));
            });
        });
    }

    configureAccessory(accessory: PlatformAccessory): void {
        this.#cached.push(accessory);
    }

    async #start(config: MonitorConfig): Promise<void> {
        const accessory = this.#registerAccessory(config.name);
        const display = new DehumidifierAccessory(this.#api, accessory);

        const detector = new FullBucketDetector({
            thresholdWatts: config.thresholdWatts,
            durationMs: config.durationMinutes * 60_000,
            debounceMs: config.debounceSeconds * 1000,
            scheduler: systemScheduler,
            onStateChange: (state, previous) => {
                this.#log.info(`State ${previous} → ${state}`);
                display.showState(state);
            },
        });

        const client = await PlugClient.create({
            storagePath: join(this.#api.user.storagePath(), "dehumidifier-monitor"),
            pairingCode: config.pairingCode,
            log: this.#log,
            onReading: reading => {
                detector.report(reading);
                if (config.debug) {
                    this.#log.info(`reading on=${reading.on} power=${reading.watts.toFixed(1)}W state=${detector.state}`);
                }
            },
            onConnectionChange: connected => {
                this.#log.info(connected ? "Connected to plug." : "Lost connection to plug.");
                detector.setConnected(connected);
            },
        });

        this.#api.on("shutdown", () => {
            detector.dispose();
            client.close().catch((error: unknown) => this.#log.error(describe(error)));
        });

        await client.start();
    }

    #registerAccessory(name: string): PlatformAccessory {
        const uuid = this.#api.hap.uuid.generate(PLUGIN_NAME);
        const stale = this.#cached.filter(accessory => accessory.UUID !== uuid);
        if (stale.length > 0) this.#api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);

        const cached = this.#cached.find(accessory => accessory.UUID === uuid);
        if (cached !== undefined) return cached;

        const accessory = new this.#api.platformAccessory(name, uuid);
        this.#api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        return accessory;
    }
}

function describe(error: unknown): string {
    if (!(error instanceof Error)) return String(error);
    return error.cause === undefined ? error.message : `${error.message}\n  Cause: ${describe(error.cause)}`;
}
