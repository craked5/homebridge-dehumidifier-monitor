export type DetectorState = "UNKNOWN" | "OFF" | "RUNNING" | "LOW_POWER_PENDING" | "FULL";

export interface PlugReading {
    on: boolean;
    watts: number;
}

export interface Scheduler {
    now(): number;
    /** Runs `callback` after `delayMs`; returns a function that cancels it. */
    schedule(callback: () => void, delayMs: number): () => void;
}

export const systemScheduler: Scheduler = {
    now: () => Date.now(),
    schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return () => clearTimeout(timer);
    },
};

export interface DetectorOptions {
    thresholdWatts: number;
    /** How long power must stay below the threshold before the bucket counts as full. */
    durationMs: number;
    /** How long power must stay at or above the threshold to end a low-power period. */
    debounceMs: number;
    scheduler: Scheduler;
    onStateChange: (state: DetectorState, previous: DetectorState) => void;
}

/**
 * Decides "bucket full" from the plug's on/off state and power draw.
 *
 * A low-power period starts at the first low reading and only ends when the plug is switched off or power stays at or
 * above the threshold for `debounceMs`, so short spikes neither reset the timer nor clear FULL.
 */
export class FullBucketDetector {
    readonly #options: DetectorOptions;
    #state: DetectorState = "UNKNOWN";
    #connected = false;
    #reading: PlugReading | undefined;
    #lowSince: number | undefined;
    #highSince: number | undefined;
    #full = false;
    #cancelWakeUp: (() => void) | undefined;

    constructor(options: DetectorOptions) {
        this.#options = options;
    }

    get state(): DetectorState {
        return this.#state;
    }

    setConnected(connected: boolean): void {
        this.#connected = connected;
        // A reading from before an outage is stale; wait for a fresh one. The low-power period is kept, so a bucket
        // that was full stays full across a reconnect instead of re-alerting.
        if (!connected) this.#reading = undefined;
        this.#evaluate();
    }

    /** Readings only count while connected; anything reported during an outage may be stale cache. */
    report(reading: PlugReading): void {
        if (!this.#connected) return;
        this.#reading = reading;
        this.#evaluate();
    }

    dispose(): void {
        this.#cancelWakeUp?.();
        this.#cancelWakeUp = undefined;
    }

    #evaluate(): void {
        this.dispose();
        const next = this.#next();
        if (next === this.#state) return;
        const previous = this.#state;
        this.#state = next;
        this.#options.onStateChange(next, previous);
    }

    #next(): DetectorState {
        const reading = this.#reading;
        if (!this.#connected || reading === undefined) return "UNKNOWN";

        if (!reading.on) {
            this.#endLowPeriod();
            return "OFF";
        }

        const { thresholdWatts, durationMs, debounceMs, scheduler } = this.#options;
        const now = scheduler.now();

        if (reading.watts < thresholdWatts) {
            this.#highSince = undefined;
            this.#lowSince ??= now;
            const remaining = this.#lowSince + durationMs - now;
            if (remaining <= 0) {
                this.#full = true;
                return "FULL";
            }
            this.#wakeUpIn(remaining);
            return "LOW_POWER_PENDING";
        }

        if (this.#lowSince === undefined) return "RUNNING";

        this.#highSince ??= now;
        const remaining = this.#highSince + debounceMs - now;
        if (remaining <= 0) {
            this.#endLowPeriod();
            return "RUNNING";
        }
        this.#wakeUpIn(remaining);
        return this.#full ? "FULL" : "LOW_POWER_PENDING";
    }

    #endLowPeriod(): void {
        this.#lowSince = undefined;
        this.#highSince = undefined;
        this.#full = false;
    }

    #wakeUpIn(delayMs: number): void {
        this.#cancelWakeUp = this.#options.scheduler.schedule(() => {
            this.#cancelWakeUp = undefined;
            this.#evaluate();
        }, delayMs);
    }
}
