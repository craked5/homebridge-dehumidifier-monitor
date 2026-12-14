import {
    causedBy,
    ChangeNotificationService,
    ClientNode,
    ClusterBehavior,
    ControllerBehavior,
    Environment,
    NodeConnectionState,
    ServerNode,
    VendorId,
    type Endpoint,
} from "@matter/main";
import { ElectricalPowerMeasurementClient } from "@matter/main/behaviors/electrical-power-measurement";
import { OnOffClient } from "@matter/main/behaviors/on-off";
import { PasscodeMismatchError } from "@matter/main/protocol";
import type { Logging } from "homebridge";
import type { PlugReading } from "./detector.ts";

const PEER_ID = "plug";

const NETWORK_HINT =
    "Matter over Wi-Fi needs IPv6 link-local addresses and mDNS (UDP 5353) between Homebridge and the plug. " +
    "In Docker, run the container with network_mode: host.";

export interface PlugClientOptions {
    storagePath: string;
    /** Only used when no plug has been commissioned yet. */
    pairingCode: string | undefined;
    log: Logging;
    onReading: (reading: PlugReading) => void;
    onConnectionChange: (connected: boolean) => void;
}

/** Matter controller holding the plug as an additional admin; Apple Home's fabric on the plug is never touched. */
export class PlugClient {
    readonly #options: PlugClientOptions;
    readonly #controller: ServerNode;
    #plug: ClientNode | undefined;
    #connected = false;

    private constructor(options: PlugClientOptions, controller: ServerNode) {
        this.#options = options;
        this.#controller = controller;
    }

    static async create(options: PlugClientOptions): Promise<PlugClient> {
        Environment.default.vars.set("storage.path", options.storagePath);
        if (!process.env["MATTER_LOG_LEVEL"]) Environment.default.vars.set("log.level", "notice");

        const controller = await ServerNode.create(ServerNode.RootEndpointWithoutGroupcast.with(ControllerBehavior), {
            id: "controller",
            commissioning: { enabled: false },
            controller: { adminFabricLabel: "Homebridge Dehumidifier" },
            // 0xFFF1 is the Matter test vendor ID, the correct choice for a non-certified controller.
            basicInformation: {
                vendorId: VendorId(0xfff1),
                vendorName: "homebridge-dehumidifier-monitor",
                productId: 0x8000,
                productName: "Dehumidifier Monitor",
                hardwareVersion: 1,
                softwareVersion: 1,
            },
        });
        return new PlugClient(options, controller);
    }

    async start(): Promise<void> {
        const plug = this.#controller.peers.get(PEER_ID) ?? (await this.#commission());
        this.#plug = plug;

        this.#controller.env.get(ChangeNotificationService).change.on(change => {
            if (change.kind !== "update" || !ClusterBehavior.is(change.behavior)) return;
            if (change.endpoint.ownerOfType(ClientNode.RootEndpoint) !== plug) return;
            if (change.behavior.supports(OnOffClient) || change.behavior.supports(ElectricalPowerMeasurementClient)) {
                this.#emitReading();
            }
        });
        plug.lifecycle.connectionStateChanged.on(state => this.#onConnectionState(state));

        await this.#controller.start();
        this.#onConnectionState(plug.lifecycle.connectionState);
    }

    async close(): Promise<void> {
        await this.#controller.close();
    }

    async #commission(): Promise<ClientNode> {
        const { pairingCode, log } = this.#options;
        if (pairingCode === undefined) {
            throw new Error("No plug commissioned yet. Set pairingCode in the plugin config (Apple Home → plug → Turn On Pairing Mode).");
        }
        log.info("Commissioning the plug as an additional Matter admin...");
        try {
            const plug = await this.#controller.peers.commission({
                id: PEER_ID,
                pairingCode,
                discoveryCapabilities: { onIpNetwork: true },
            });
            log.info("Plug commissioned. You can remove pairingCode from the config.");
            return plug;
        } catch (error) {
            const reason = causedBy(error, PasscodeMismatchError)
                ? "The pairing code was rejected. Pairing codes from Apple Home expire after a few minutes; generate a new one."
                : `Check that Apple Home's pairing window is still open. ${NETWORK_HINT}`;
            throw new Error(`Commissioning failed. ${reason}`, { cause: error });
        }
    }

    #onConnectionState(state: NodeConnectionState): void {
        const connected = state === NodeConnectionState.Connected;
        if (state === NodeConnectionState.WaitingForDeviceDiscovery) {
            this.#options.log.warn(`Plug is unreachable, still trying. ${NETWORK_HINT}`);
        }
        if (connected === this.#connected) return;
        this.#connected = connected;
        this.#options.onConnectionChange(connected);
        // Reports that arrived while establishing the subscription are fresh by now; anything earlier was cache.
        if (connected) this.#emitReading();
    }

    #emitReading(): void {
        if (!this.#connected || this.#plug === undefined) return;
        const onOff = findEndpoint(this.#plug, OnOffClient);
        const power = findEndpoint(this.#plug, ElectricalPowerMeasurementClient);
        if (onOff === undefined || power === undefined) {
            this.#options.log.error(
                "The plug exposes no OnOff (0x0006) or ElectricalPowerMeasurement (0x0090) cluster; can't read power. " +
                    "Run the probe script to list what it does expose.",
            );
            return;
        }
        const { activePower } = power.stateOf(ElectricalPowerMeasurementClient);
        if (activePower === null) {
            this.#options.log.warn("The plug reported its power as unknown; waiting for the next reading.");
            return;
        }
        this.#options.onReading({
            on: onOff.stateOf(OnOffClient).onOff,
            watts: Number(activePower) / 1000, // activePower is in milliwatts
        });
    }
}

function findEndpoint(node: ClientNode, type: typeof OnOffClient | typeof ElectricalPowerMeasurementClient): Endpoint | undefined {
    return node.endpoints.find(endpoint => endpoint.behaviors.has(type));
}
