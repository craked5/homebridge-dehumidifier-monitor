import type { PlatformConfig } from "homebridge";

export interface MonitorConfig {
    name: string;
    pairingCode: string | undefined;
    thresholdWatts: number;
    durationMinutes: number;
    debounceSeconds: number;
    debug: boolean;
}

export function parseConfig(raw: PlatformConfig): MonitorConfig {
    return {
        name: stringOption(raw, "name") ?? "Dehumidifier",
        pairingCode: pairingCodeOption(raw),
        thresholdWatts: numberOption(raw, "thresholdWatts", 1),
        durationMinutes: numberOption(raw, "durationMinutes", 30),
        debounceSeconds: numberOption(raw, "debounceSeconds", 60),
        debug: booleanOption(raw, "debug", false),
    };
}

function stringOption(raw: PlatformConfig, key: string): string | undefined {
    const value: unknown = raw[key];
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string") throw new Error(`Config "${key}" must be a string.`);
    return value.trim();
}

function numberOption(raw: PlatformConfig, key: string, fallback: number): number {
    const value: unknown = raw[key];
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        throw new Error(`Config "${key}" must be a positive number, got ${JSON.stringify(value)}.`);
    }
    return value;
}

function booleanOption(raw: PlatformConfig, key: string, fallback: boolean): boolean {
    const value: unknown = raw[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw new Error(`Config "${key}" must be true or false.`);
    return value;
}

function pairingCodeOption(raw: PlatformConfig): string | undefined {
    const code = stringOption(raw, "pairingCode")?.replace(/[\s-]/g, "");
    if (code === undefined) return undefined;
    // The value itself is never included in errors or logs.
    if (!/^(\d{11}|\d{21})$/.test(code)) {
        throw new Error('Config "pairingCode" must be the 11-digit Matter pairing code from Apple Home (dashes and spaces are fine).');
    }
    return code;
}
