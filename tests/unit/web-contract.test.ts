import type { InferResponseType, hc } from "hono/client";
import { expectTypeOf, it } from "vitest";
import type { AssetInput } from "../../src/presentation/router/assets";
import type { BriefingInput } from "../../src/presentation/router/briefings";
import type { WebApi } from "../../src/presentation/router/web";
import type { BrowserResult, Command, Payload } from "../../web/src/domain/api";

type Api = ReturnType<typeof hc<WebApi>>["api"];
type Success = { [K in keyof Payload]: InferResponseType<Api[K]["$get"], 200> };
it("keeps the Web payloads aligned in both directions with successful RPC responses", () => {
	expectTypeOf<Success>().toEqualTypeOf<Payload>();
	expectTypeOf<
		InferResponseType<Api["assets"]["check"]["$post"], 200>
	>().toEqualTypeOf<BrowserResult>();
});

it("keeps asset and briefing commands aligned with validated server inputs", () => {
	expectTypeOf<Command["assets"]>().toExtend<AssetInput>();
	expectTypeOf<AssetInput>().toExtend<Command["assets"]>();
	expectTypeOf<Command["briefings"]>().toEqualTypeOf<BriefingInput>();
});
