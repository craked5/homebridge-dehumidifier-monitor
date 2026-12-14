// matter.js reads these flags once, when its environment initialises on first import of @matter/main. ESM evaluates
// imports in order, so index.ts must import this module before anything that imports @matter/main.
import { config } from "@matter/nodejs/config";

config.loadProcessArgv = false; // Homebridge's CLI arguments are not meant for matter.js
config.loadConfigFile = false; // don't read or create ~/.matter/config.json
config.trapProcessSignals = false; // Homebridge owns SIGINT/SIGTERM and shutdown
config.trapUnhandledErrors = false;
config.setProcessExitCodeOnError = false;
