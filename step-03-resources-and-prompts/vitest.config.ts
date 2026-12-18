import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
	test: {
		// Starting the Workers runtime can take several seconds on a laptop,
		// which is longer than Vitest's 5-second default.
		testTimeout: 30_000,
	},
});
