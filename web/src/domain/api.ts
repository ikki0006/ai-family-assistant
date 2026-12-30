import type { WebData } from "../../../src/presentation/router/web-data";

export type Payload = WebData["read"];
export type Command = WebData["write"];
export type BrowserResult = WebData["browserCheck"];
