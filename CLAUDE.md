# homebridge-dehumidifier-monitor

## Goal

Build a Homebridge plugin that tells me when my dehumidifier's water bucket is full, based on its power draw.

The dehumidifier is a "dumb" unit plugged into a **SONOFF S61S (iPlug Gen2, S61STPF) smart plug**. The plug runs **Matter over Wi-Fi** and is already paired with **Apple Home**. It reports real-time power (W), voltage and current over Matter. Apple Home shows the watts, but HomeKit automations can't trigger on them. Homebridge can't read Matter devices out of the box.

When the bucket fills, the dehumidifier stops itself and power drops to roughly 0 W. If the plug is ON but power stays under a threshold for a set time, the bucket is probably full.

## Environment

- Homebridge **1.x** running on a Raspberry Pi on my home LAN (it also runs Pi-hole)
- Apple Home with a home hub
- I'm a TypeScript / React Native dev, so write idiomatic, strictly typed TypeScript
- Before writing code, check the Pi's Node and Homebridge versions (`node -v`, `homebridge --version`) and code for what's actually installed. Ask me to run these if you can't.

## Architecture

```
SONOFF S61S ──Matter (local Wi-Fi)──► matter.js controller (inside plugin)
                                              │
                                              ▼
                                  state machine (power + on/off)
                                              │
                                              ▼
                     HAP Leak Sensor "Dehumidifier full" ──► Apple Home
```

1. **Matter controller:** use `matter.js` (the `@matter/*` / `@project-chip/matter.js` packages) as a Matter controller inside the plugin.
   - Add the plug as an **additional admin (multi-admin)**. I'll get a pairing code from Apple Home (accessory settings → "Turn On Pairing Mode"). It must **not** be removed from Apple Home.
   - The commissioning flow takes the 11-digit manual pairing code (or QR payload) from the plugin config. Commission once, then persist the fabric/node data and reconnect automatically on restart.
   - Put persistent storage under the Homebridge storage path (`api.user.storagePath()`), e.g. `<storage>/dehumidifier-monitor/`.
   - The matter.js API has changed a lot between versions. **Read the current matter.js docs and examples (controller examples especially) before writing this part. Don't rely on memory.**

2. **Reading power:**
   - First, write a discovery step or debug log that lists the plug's endpoints and clusters, because I don't know exactly what the S61S firmware exposes.
   - Expected: `OnOff` cluster (0x0006) and `ElectricalPowerMeasurement` cluster (0x0090, `activePower` in **milliwatts**). Older firmware may use `ElectricalMeasurement` (0x0B04) instead. Support whichever one is present.
   - Subscribe to attribute changes rather than polling. If subscriptions turn out to be unreliable, fall back to polling every 30 s.

3. **Detection logic (state machine):**
   - States: `RUNNING`, `LOW_POWER_PENDING`, `FULL`, `OFF`, `UNKNOWN`
   - Plug OFF → `OFF`, and the leak sensor clears. A deliberately switched-off unit isn't "full".
   - Plug ON and power ≥ `thresholdWatts` → `RUNNING`, and the sensor clears.
   - Plug ON and power < `thresholdWatts` → start a timer (`LOW_POWER_PENDING`). If power stays low for `durationMinutes`, switch to `FULL` and trigger the sensor.
   - Any reading ≥ threshold cancels the timer or clears `FULL`. Emptying the bucket makes it start again, so the sensor clears on its own.
   - Brief spikes and dips (compressor cycling) must not reset or trip the logic incorrectly. Consider a small debounce.
   - Use injected time so the logic is unit-testable.

4. **HomeKit side (HAP):**
   - Expose one accessory with a **Leak Sensor** service named "Dehumidifier full". Leak sensors get critical notifications in the Home app, which is the point.
   - Set `StatusFault` / `StatusActive` when the Matter connection is lost, so I can tell "unknown" apart from "fine".
   - Optional, behind a config flag: also expose a **Light Sensor** or similar showing current watts, so I can see the value in HomeKit for calibration. Pick whatever is least hacky and explain the choice.
   - Use a dynamic platform plugin. It should work as a **child bridge**.

## Config (config.schema.json for Homebridge UI)

| key | default | notes |
|---|---|---|
| `name` | "Dehumidifier" | accessory name |
| `pairingCode` | – | Matter manual pairing code, only needed for the first commission |
| `thresholdWatts` | 1 | below this counts as "not running" |
| `durationMinutes` | 30 | how long power must stay low before "full" |
| `exposePowerSensor` | false | optional watt display |
| `debug` | false | verbose logging of every power reading |

## Calibration

The dehumidifier may also drop to near 0 W when it hits its humidity target and goes idle, which would look the same as "full". With `debug: true`, log every reading with a timestamp so I can collect a day of data and compare running vs idle vs full. Keep the logs readable.

## Watch out for

- **I run Homebridge 1.x, not 2.x.** Target the Homebridge 1.x plugin API, and set `engines.homebridge` in `package.json` to match the installed version. Check that the installed Node version is new enough for the matter.js version you pick. If it isn't, tell me before upgrading anything.
- mDNS/IPv6: Matter over Wi-Fi needs IPv6 link-local and mDNS working on the Pi. Add a clear error message if commissioning or discovery fails, with hints.
- The plug must stay working in Apple Home. Nothing in the plugin should remove other fabrics.
- Don't log the pairing code.

## Deliverables

1. Plugin project: `package.json`, `tsconfig.json`, `src/`, `config.schema.json`, README with setup steps (including how to get the pairing code from Apple Home)
2. Unit tests for the state machine (vitest or jest)
3. Short instructions for installing on the Pi: build locally then `npm link`/pack, or install from a git URL

## Working style

- Plan first and show me the plan before writing a lot of code.
- Start with a standalone script that commissions the plug and prints live power readings. Once that works, wrap it in the Homebridge plugin.
- Keep explanations short. I'm a developer.
