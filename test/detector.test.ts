import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FullBucketDetector, systemScheduler, type DetectorState } from "../src/detector.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const THRESHOLD = 1;
const DURATION = 30 * MINUTE;
const DEBOUNCE = 60 * SECOND;

const RUNNING = { on: true, watts: 160 };
const LOW = { on: true, watts: 0.3 };
const OFF = { on: false, watts: 0 };

function setup() {
    const changes: DetectorState[] = [];
    const detector = new FullBucketDetector({
        thresholdWatts: THRESHOLD,
        durationMs: DURATION,
        debounceMs: DEBOUNCE,
        scheduler: systemScheduler,
        onStateChange: state => changes.push(state),
    });
    detector.setConnected(true);
    return { detector, changes };
}

const advance = (ms: number) => vi.advanceTimersByTime(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("FullBucketDetector", () => {
    it("stays UNKNOWN until connected and a reading arrives", () => {
        const changes: DetectorState[] = [];
        const detector = new FullBucketDetector({
            thresholdWatts: THRESHOLD,
            durationMs: DURATION,
            debounceMs: DEBOUNCE,
            scheduler: systemScheduler,
            onStateChange: state => changes.push(state),
        });
        detector.report(RUNNING);
        expect(detector.state).toBe("UNKNOWN");
        detector.setConnected(true);
        expect(detector.state).toBe("UNKNOWN");
        detector.report(RUNNING);
        expect(detector.state).toBe("RUNNING");
        expect(changes).toEqual(["RUNNING"]);
    });

    it("reports OFF when the plug is switched off, whatever the power", () => {
        const { detector } = setup();
        detector.report(OFF);
        expect(detector.state).toBe("OFF");
        advance(2 * DURATION);
        expect(detector.state).toBe("OFF");
    });

    it("goes FULL after power stays low for the duration, without further readings", () => {
        const { detector, changes } = setup();
        detector.report(RUNNING);
        detector.report(LOW);
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(DURATION - 1);
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(1);
        expect(detector.state).toBe("FULL");
        expect(changes).toEqual(["RUNNING", "LOW_POWER_PENDING", "FULL"]);
    });

    it("does not restart the timer on repeated low readings", () => {
        const { detector } = setup();
        detector.report(LOW);
        for (let i = 0; i < 119; i++) {
            advance(15 * SECOND);
            detector.report(LOW);
        }
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(15 * SECOND);
        expect(detector.state).toBe("FULL");
    });

    it("ignores a spike shorter than the debounce while pending", () => {
        const { detector } = setup();
        detector.report(LOW);
        advance(20 * MINUTE);
        detector.report(RUNNING);
        advance(DEBOUNCE - SECOND);
        detector.report(LOW);
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(10 * MINUTE - DEBOUNCE + SECOND);
        expect(detector.state).toBe("FULL");
    });

    it("does not go FULL while an unconfirmed spike is in progress", () => {
        const { detector } = setup();
        detector.report(LOW);
        advance(DURATION - 10 * SECOND);
        detector.report(RUNNING);
        advance(20 * SECOND);
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(DEBOUNCE);
        expect(detector.state).toBe("RUNNING");
    });

    it("resets the low-power period once power stays high for the debounce", () => {
        const { detector } = setup();
        detector.report(LOW);
        advance(20 * MINUTE);
        detector.report(RUNNING);
        advance(DEBOUNCE);
        expect(detector.state).toBe("RUNNING");
        detector.report(LOW);
        advance(DURATION - SECOND);
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(SECOND);
        expect(detector.state).toBe("FULL");
    });

    it("treats a dip while running as pending, and returns to RUNNING after the debounce", () => {
        const { detector, changes } = setup();
        detector.report(RUNNING);
        detector.report(LOW);
        advance(15 * SECOND);
        detector.report(RUNNING);
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(DEBOUNCE);
        expect(detector.state).toBe("RUNNING");
        expect(changes).toEqual(["RUNNING", "LOW_POWER_PENDING", "RUNNING"]);
    });

    describe("when FULL", () => {
        function full() {
            const context = setup();
            context.detector.report(LOW);
            advance(DURATION);
            expect(context.detector.state).toBe("FULL");
            return context;
        }

        it("stays FULL through a brief spike", () => {
            const { detector } = full();
            detector.report(RUNNING);
            advance(DEBOUNCE - SECOND);
            detector.report(LOW);
            advance(DEBOUNCE);
            expect(detector.state).toBe("FULL");
        });

        it("clears once the emptied unit runs for the debounce", () => {
            const { detector, changes } = full();
            detector.report(RUNNING);
            expect(detector.state).toBe("FULL");
            advance(DEBOUNCE);
            expect(detector.state).toBe("RUNNING");
            expect(changes.at(-1)).toBe("RUNNING");
        });

        it("clears when switched off, and restarts the full duration when switched back on", () => {
            const { detector } = full();
            detector.report(OFF);
            expect(detector.state).toBe("OFF");
            detector.report(LOW);
            expect(detector.state).toBe("LOW_POWER_PENDING");
            advance(DURATION);
            expect(detector.state).toBe("FULL");
        });

        it("stays FULL across a reconnect without passing through another state", () => {
            const { detector, changes } = full();
            const before = changes.length;
            detector.setConnected(false);
            expect(detector.state).toBe("UNKNOWN");
            advance(5 * MINUTE);
            detector.setConnected(true);
            expect(detector.state).toBe("UNKNOWN");
            detector.report(LOW);
            expect(detector.state).toBe("FULL");
            expect(changes.slice(before)).toEqual(["UNKNOWN", "FULL"]);
        });
    });

    it("keeps the low-power period across a reconnect", () => {
        const { detector } = setup();
        detector.report(LOW);
        advance(20 * MINUTE);
        detector.setConnected(false);
        advance(5 * MINUTE);
        detector.setConnected(true);
        detector.report(LOW);
        expect(detector.state).toBe("LOW_POWER_PENDING");
        advance(5 * MINUTE);
        expect(detector.state).toBe("FULL");
    });

    it("does not change state on its own while disconnected", () => {
        const { detector } = setup();
        detector.report(LOW);
        detector.setConnected(false);
        advance(2 * DURATION);
        expect(detector.state).toBe("UNKNOWN");
    });

    it("stops its timer when disposed", () => {
        const { detector } = setup();
        detector.report(LOW);
        detector.dispose();
        advance(2 * DURATION);
        expect(detector.state).toBe("LOW_POWER_PENDING");
    });
});
