import { build } from "esbuild";
import { writeFile } from "node:fs/promises";

const out = "com.alertdeck.ipaws.sdPlugin/bin";
await build({
	entryPoints: ["src/plugin.ts"],
	outfile: `${out}/plugin.js`,
	bundle: true,
	platform: "node",
	target: "node20",
	format: "esm",
	// Bundled CommonJS dependencies (ws) still call require().
	banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
	external: ["bufferutil", "utf-8-validate"],
});
await writeFile(`${out}/package.json`, '{ "type": "module" }\n');
