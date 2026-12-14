import "./matterBootstrap.ts"; // must stay the first import, see matterBootstrap.ts
import type { API } from "homebridge";
import { DehumidifierPlatform } from "./platform.ts";
import { PLATFORM_NAME } from "./settings.ts";

export default (api: API): void => {
    api.registerPlatform(PLATFORM_NAME, DehumidifierPlatform);
};
