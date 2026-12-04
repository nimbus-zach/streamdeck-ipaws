import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import opentype from "opentype.js";

/**
 * All text on the keys is drawn in Tomorrow, as outlines taken from font files shipped with the
 * plugin. Drawing outlines, rather than naming the font, means the keys look the same whether or
 * not Tomorrow is installed on the computer.
 */
export type Weight = 600 | 700;

const fonts = new Map<Weight, opentype.Font>();

function font(weight: Weight): opentype.Font {
	let loaded = fonts.get(weight);
	if (!loaded) {
		const name = `tomorrow-latin-${weight}-normal.woff`;
		// Next to the built plugin (bin/ -> fonts/), or in the plugin folder when run from source.
		const path = [`../fonts/${name}`, `../com.alertdeck.ipaws.sdPlugin/fonts/${name}`]
			.map((p) => fileURLToPath(new URL(p, import.meta.url)))
			.find(existsSync);
		if (!path) throw new Error(`Font file ${name} is missing from the plugin`);
		const file = readFileSync(path);
		loaded = opentype.parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
		fonts.set(weight, loaded);
	}
	return loaded;
}

/** Characters the font lacks are swapped for ones it has. */
function clean(value: string): string {
	return value.replace(/[–—]/g, "-");
}

export function textWidth(value: string, weight: Weight, size: number): number {
	return font(weight).getAdvanceWidth(clean(value), size);
}

/** SVG path data for `value`, centred on `cx` with its baseline at `y`. */
export function textPath(value: string, weight: Weight, size: number, cx: number, y: number): string {
	const text = clean(value);
	const f = font(weight);
	// Written out here rather than with the font library's own toPathData, which turns some coordinates into "NaN".
	const n = (value: number) => String(Math.round(value * 10) / 10);
	let d = "";
	for (const c of f.getPath(text, cx - f.getAdvanceWidth(text, size) / 2, y, size).commands) {
		if (c.type === "M" || c.type === "L") d += `${c.type}${n(c.x)} ${n(c.y)}`;
		else if (c.type === "Q") d += `Q${n(c.x1)} ${n(c.y1)} ${n(c.x)} ${n(c.y)}`;
		else if (c.type === "C") d += `C${n(c.x1)} ${n(c.y1)} ${n(c.x2)} ${n(c.y2)} ${n(c.x)} ${n(c.y)}`;
		else d += "Z";
	}
	return d;
}

/**
 * The outline of `value` as closed rings of points, starting at x = 0 with the baseline at y = 0,
 * with curves flattened to short straight segments. For drawing text into a pixel image.
 */
export function textRings(value: string, weight: Weight, size: number): [number, number][][] {
	const rings: [number, number][][] = [];
	let ring: [number, number][] = [];
	let at: [number, number] = [0, 0];
	const curve = (point: (t: number) => [number, number]) => {
		for (let i = 1; i <= 6; i++) ring.push(point(i / 6));
	};
	for (const c of font(weight).getPath(clean(value), 0, 0, size).commands) {
		if (c.type === "M") {
			if (ring.length > 2) rings.push(ring);
			ring = [[c.x, c.y]];
		} else if (c.type === "L") {
			ring.push([c.x, c.y]);
		} else if (c.type === "Q") {
			const [x0, y0] = at;
			curve((t) => [
				(1 - t) ** 2 * x0 + 2 * (1 - t) * t * c.x1 + t * t * c.x,
				(1 - t) ** 2 * y0 + 2 * (1 - t) * t * c.y1 + t * t * c.y,
			]);
		} else if (c.type === "C") {
			const [x0, y0] = at;
			curve((t) => [
				(1 - t) ** 3 * x0 + 3 * (1 - t) ** 2 * t * c.x1 + 3 * (1 - t) * t * t * c.x2 + t ** 3 * c.x,
				(1 - t) ** 3 * y0 + 3 * (1 - t) ** 2 * t * c.y1 + 3 * (1 - t) * t * t * c.y2 + t ** 3 * c.y,
			]);
		}
		if (c.type !== "Z") at = [c.x, c.y];
	}
	if (ring.length > 2) rings.push(ring);
	return rings;
}
