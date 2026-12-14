import type { API, PlatformAccessory, Service } from "homebridge";
import type { DetectorState } from "./detector.ts";
import { PLUGIN_NAME } from "./settings.ts";

const SERVICE_NAME = "Dehumidifier full";

/** Maps detector state onto a HomeKit Leak Sensor, which gets critical notifications in the Home app. */
export class DehumidifierAccessory {
    readonly #api: API;
    readonly #leak: Service;

    constructor(api: API, accessory: PlatformAccessory) {
        this.#api = api;
        const { Service, Characteristic } = api.hap;

        accessory
            .getService(Service.AccessoryInformation)
            ?.setCharacteristic(Characteristic.Manufacturer, PLUGIN_NAME)
            .setCharacteristic(Characteristic.Model, "Bucket monitor (Matter plug)");

        this.#leak = accessory.getService(Service.LeakSensor) ?? accessory.addService(Service.LeakSensor, SERVICE_NAME);
        if (!this.#leak.testCharacteristic(Characteristic.ConfiguredName)) {
            this.#leak.addOptionalCharacteristic(Characteristic.ConfiguredName);
        }
        this.#leak.setCharacteristic(Characteristic.ConfiguredName, SERVICE_NAME);

        this.showState("UNKNOWN");
    }

    showState(state: DetectorState): void {
        const { Characteristic } = this.#api.hap;
        const known = state !== "UNKNOWN";
        this.#leak.updateCharacteristic(Characteristic.StatusActive, known);
        this.#leak.updateCharacteristic(
            Characteristic.StatusFault,
            known ? Characteristic.StatusFault.NO_FAULT : Characteristic.StatusFault.GENERAL_FAULT,
        );
        // While unknown, keep the last leak value; the fault flag tells "unknown" apart from "fine".
        if (known) {
            this.#leak.updateCharacteristic(
                Characteristic.LeakDetected,
                state === "FULL" ? Characteristic.LeakDetected.LEAK_DETECTED : Characteristic.LeakDetected.LEAK_NOT_DETECTED,
            );
        }
    }
}
