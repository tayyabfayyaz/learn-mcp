import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

it("answers 404 outside /mcp", async () => {
	const response = await exports.default.fetch("https://example.com/");
	expect(response.status).toBe(404);
});
