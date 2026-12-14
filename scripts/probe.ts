/**
 * Standalone probe: commissions the plug as an additional Matter admin, dumps its endpoints/clusters,
 * then prints live on/off and power readings until Ctrl+C.
 *
 *   PAIRING_CODE=<11-digit code> node scripts/probe.ts   # first run: commission
 *   node scripts/probe.ts                                # later runs: reconnect from storage
 *   node scripts/probe.ts decommission                   # remove OUR fabric from the plug (Apple Home stays)
 */

import { resolve } from "node:path";
import {
    ChangeNotificationService,
    ClientNode,
    ClusterId,
    ClusterBehavior,
    ControllerBehavior,
    Environment,
    NodeConnectionState,
    Seconds,
    ServerNode,
    Time,
    type Endpoint,
} from "@matter/main";
import { ElectricalPowerMeasurementClient } from "@matter/main/behaviors/electrical-power-measurement";
import { OnOffClient } from "@matter/main/behaviors/on-off";

const PEER_ID = "plug";
const ON_OFF = 0x0006;
const ELECTRICAL_POWER_MEASUREMENT = 0x0090;
const ELECTRICAL_MEASUREMENT_LEGACY = 0x0b04;

const storagePath = resolve(import.meta.dirname, "..", ".matter-probe");
Environment.default.vars.set("storage.path", storagePath);
if (!process.env["MATTER_LOG_LEVEL"]) Environment.default.vars.set("log.level", "notice");

const timestamp = () => new Date().toLocaleString("sv-SE"); // "2026-12-13 14:03:22"
const log = (message: string) => console.log(`${timestamp()}  ${message}`);
const hex = (id: number) => `0x${id.toString(16).padStart(4, "0")}`;
const num = (value: number | bigint | null | undefined) => (value === null || value === undefined ? undefined : Number(value));

const controller = await ServerNode.create(ServerNode.RootEndpointWithoutGroupcast.with(ControllerBehavior), {
    id: "controller",
    commissioning: { enabled: false },
    controller: { adminFabricLabel: "Dehumidifier Monitor" },
});

const command = process.argv[2];
try {
    if (command === "decommission") {
        await decommission();
    } else if (command === undefined) {
        await watch();
    } else {
        throw new Error(`Unknown command "${command}". Use no argument to watch, or "decommission".`);
    }
} finally {
    await controller.close();
}

async function decommission() {
    const plug = controller.peers.get(PEER_ID);
    if (plug === undefined) throw new Error("No plug commissioned, nothing to decommission.");
    await plug.start();
    // Removes only this controller's fabric; Apple Home's fabric is untouched.
    await plug.decommission();
    log("Removed our fabric from the plug and deleted local peer data.");
}

async function watch() {
    controller.env.get(ChangeNotificationService).change.on(change => {
        if (change.kind !== "update" || !ClusterBehavior.is(change.behavior)) return;
        if (!(change.endpoint.ownerOfType(ClientNode.RootEndpoint) instanceof ClientNode)) return;
        const clusterId = change.behavior.cluster.id;
        if (clusterId === ON_OFF || clusterId === ELECTRICAL_POWER_MEASUREMENT || clusterId === ELECTRICAL_MEASUREMENT_LEGACY) {
            printReading(change.endpoint);
        }
    });

    let plug = controller.peers.get(PEER_ID);
    if (plug === undefined) {
        const pairingCode = process.env["PAIRING_CODE"]?.replace(/\D/g, "");
        if (!pairingCode) {
            throw new Error("No plug commissioned yet. Run with PAIRING_CODE=<11-digit code from Apple Home>.");
        }
        log("Commissioning plug (code from PAIRING_CODE, not logged)...");
        try {
            plug = await controller.peers.commission({
                id: PEER_ID,
                pairingCode,
                discoveryCapabilities: { onIpNetwork: true },
            });
        } catch (error) {
            throw new Error(
                "Commissioning failed. Check: the Apple Home pairing window is still open (codes expire after a few minutes); " +
                    "this machine is on the same LAN as the plug; IPv6 link-local and mDNS (UDP 5353) work on this network.",
                { cause: error },
            );
        }
        log("Commissioned.");
    }

    plug.lifecycle.connectionStateChanged.on(state => log(`connection: ${NodeConnectionState[state]}`));
    await controller.start();

    if (!(await awaitSeeded(plug))) {
        throw new Error(
            "Plug did not answer within 60 s. It is commissioned, but this machine can't reach it. " +
                "Check IPv6 link-local and mDNS on this network.",
        );
    }

    dumpStructure(plug);
    for (const endpoint of plug.endpoints) printReading(endpoint);
    log("Watching for changes. Ctrl+C to stop.");
    await new Promise<never>(() => {}); // runs until SIGINT; matter.js closes the controller on signal
}

async function awaitSeeded(node: ClientNode) {
    if (node.lifecycle.isSeeded) return true;
    const sleep = Time.sleep("awaitSeeded", Seconds(60));
    try {
        const seeded = new Promise<void>(done => node.lifecycle.seeded.once(() => done()));
        return await Promise.race([seeded.then(() => true), sleep.then(() => false)]);
    } finally {
        sleep.cancel();
    }
}

function dumpStructure(node: ClientNode) {
    console.log("\n=== Plug structure ===");
    for (const endpoint of node.endpoints) {
        console.log(`Endpoint ${endpoint.number}`);
        for (const type of endpoint.behaviors) {
            if (!ClusterBehavior.is(type)) continue;
            const attributes = [...endpoint.behaviors.elementsOf(type).attributes].join(", ");
            console.log(`  ${hex(type.cluster.id)} ${type.cluster.name}: ${attributes}`);
        }
    }
    console.log("======================\n");
}

function printReading(endpoint: Endpoint) {
    const parts: string[] = [];
    if (endpoint.behaviors.has(OnOffClient)) {
        parts.push(`on=${endpoint.stateOf(OnOffClient).onOff}`);
    }
    if (endpoint.behaviors.has(ElectricalPowerMeasurementClient)) {
        const { activePower, voltage, activeCurrent } = endpoint.stateOf(ElectricalPowerMeasurementClient);
        const fmt = (value: number | undefined, unit: string, digits: number) =>
            value === undefined ? `?${unit}` : `${(value / 1000).toFixed(digits)}${unit}`;
        parts.push(`power=${fmt(num(activePower), "W", 1)}`, `voltage=${fmt(num(voltage), "V", 1)}`, `current=${fmt(num(activeCurrent), "A", 3)}`);
    }
    const legacy = endpoint.behaviors.forCluster(ClusterId(ELECTRICAL_MEASUREMENT_LEGACY));
    if (legacy !== undefined) {
        parts.push(`0x0b04=${JSON.stringify(endpoint.stateOf(legacy), (_, v: unknown) => (typeof v === "bigint" ? Number(v) : v))}`);
    }
    if (parts.length > 0) log(`ep${endpoint.number}  ${parts.join("  ")}`);
}
