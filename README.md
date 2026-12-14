# homebridge-dehumidifier-monitor

Alerts you in Apple Home when the dehumidifier's water bucket is full.

The dehumidifier sits on a SONOFF S61S Matter plug that is already paired with Apple Home. This plugin joins the plug as an **additional Matter admin**, so Apple Home keeps working as before. It watches the plug's power draw and exposes a HomeKit **Leak Sensor** named "Dehumidifier full", so you get a critical notification.

## How detection works

| Plug | Power | State | Leak sensor |
|---|---|---|---|
| off | any | `OFF` | clear |
| on | ≥ threshold | `RUNNING` | clear |
| on | < threshold, for less than `durationMinutes` | `LOW_POWER_PENDING` | clear |
| on | < threshold, for `durationMinutes` | `FULL` | **leak detected** |
| unreachable | – | `UNKNOWN` | last value, with *StatusFault* set |

- **Spikes and dips:** a low-power period ends only when power stays at or above the threshold for `debounceSeconds`, so brief spikes don't reset the timer or clear the alert.
- **Emptying the bucket:** once you empty it and the unit runs again, the alert clears on its own.
- **Lost connection:** the sensor shows a fault rather than "no leak". When the connection comes back, the low-power period carries on where it left off, so a full bucket doesn't trigger a second alert.
- **Restarts:** after a Homebridge restart, the low-power timer starts again from zero.

Measured on the S61S: about 160 W while running, and 0.0–0.3 W with the bucket out. The default 1 W threshold sits comfortably between the two.

## Config

| key | default | notes |
|---|---|---|
| `name` | `Dehumidifier` | accessory name |
| `pairingCode` | – | 11-digit Matter code from Apple Home, only needed for the first start |
| `thresholdWatts` | `1` | below this counts as "not running" |
| `durationMinutes` | `30` | how long power must stay low before "full" |
| `debounceSeconds` | `60` | how long power must stay high to cancel a low-power period or clear "full" |
| `debug` | `false` | logs every reading |

The plug's own watt reading stays visible in Apple Home, so the plugin doesn't expose a separate power sensor.

## Getting the pairing code from Apple Home

1. Home app → long-press the plug → settings (gear) → **Turn On Pairing Mode**.
2. Copy the 11-digit setup code it shows. It expires after a few minutes.
3. Put it in `pairingCode` and restart Homebridge straight away.
4. When the log says `Plug commissioned`, remove `pairingCode`. The Matter credentials are stored in `<homebridge storage>/dehumidifier-monitor/`.

The plugin never removes other fabrics. Apple Home stays an admin of the plug.

## Install on the Pi (Homebridge in Docker)

Requirements:
- Homebridge 1.11.1 or newer (1.x)
- Node 20.19+ or 22.13+
- The container must run with **host networking** (`network_mode: host`). Matter over Wi-Fi needs IPv6 link-local addresses and mDNS, which bridge networking blocks.

On the Mac, build a tarball. `npm pack` builds first:

```bash
npm install && npm pack
```

Copy it into the Homebridge volume on the Pi. Replace the path with the host path that is mounted as `/var/lib/homebridge`:

```bash
scp homebridge-dehumidifier-monitor-0.1.0.tgz pi@<pi-host>:<homebridge-volume>/
```

Install it inside the container:

```bash
docker exec homebridge sh -c 'cd /var/lib/homebridge && npm install --save ./homebridge-dehumidifier-monitor-0.1.0.tgz'
```

Then in the Homebridge UI:

1. Restart Homebridge.
2. Under **Plugins** → Dehumidifier Monitor → **Settings**, fill in the config with a fresh `pairingCode`.
3. Under **Bridge Settings**, enable the **child bridge**.
4. Restart again.
5. Add the child bridge to Apple Home with the QR code or PIN shown in the UI.

To update the plugin, repeat the `npm pack`, `scp` and `npm install` steps with the new tarball.

## Troubleshooting

- **`Commissioning failed`**:
  - The pairing window has closed, or the code was mistyped. Generate a new code.
  - Or the network doesn't pass mDNS/IPv6. Check `docker inspect -f '{{.HostConfig.NetworkMode}}' homebridge` prints `host`, and that `ip -6 addr | grep fe80` shows a link-local address on the Pi's LAN interface.
- **`Plug is unreachable, still trying`**: same network checks as above. The plugin keeps retrying by itself.
- **More matter.js output:** set the environment variable `MATTER_LOG_LEVEL=info` (or `debug`) on the container.

## Development

```bash
npm test            # detector unit tests (vitest)
npm run typecheck
npm run build
```

`scripts/probe.ts` is a standalone tool that does the same commissioning and dumps the plug's endpoints and clusters. It keeps its own storage in `.matter-probe/`.

```bash
PAIRING_CODE=<code> npm run probe    # first run: commission and watch
npm run probe                        # watch
npm run probe -- decommission        # remove the probe's fabric from the plug
```
