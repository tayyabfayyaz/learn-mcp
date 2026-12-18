import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	fmt: {
		useTabs: true,
		// README.md belongs to the bootcamp and NOTES.md is written by hand,
		// so the formatter must not rewrite either of them.
		ignorePatterns: ["README.md", "NOTES.md"],
	},
	lint: {
		options: { typeAware: true, typeCheck: true },
	},
});
