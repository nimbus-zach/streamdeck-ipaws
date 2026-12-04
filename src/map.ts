import { PNG } from "pngjs";

import { countyRings, type Rings } from "./boundaries.js";
import { alertKind, KIND_COLORS, STATE_BY_FIPS, type CapMessage } from "./cap.js";
import { textRings, textWidth } from "./font.js";
import geo from "./data/geo.json" with { type: "json" };

type Point = [number, number];
type Color = [number, number, number];

const states = geo.states as unknown as Record<string, { rings: Point[][]; c: Point }>;

/** Pixels per key. Stream Deck scales this down to the key's real size. */
export const TILE = 144;
const R = 6378137;
const OCEAN: Color = [9, 18, 30];
const LAND: Color = [28, 42, 58];
const BORDER: Color = [96, 118, 142];
const COUNTY_LINE: Color = [50, 66, 84];
/** The colour an alert is drawn in on the map, from its kind. */
function colorOf(alert: CapMessage): Color {
	const hex = KIND_COLORS[alertKind(alert)];
	return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Color;
}
const WHITE: Color = [255, 255, 255];
/** States drawn on the map: everything except Alaska, Hawaii and the territories. */
const OFF_MAP = new Set(["02", "15", "60", "66", "69", "72", "78"]);

const mercX = (lon: number) => (R * lon * Math.PI) / 180;
const mercY = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/** Where an alert sits on the map. */
export interface Placement {
	alert: CapMessage;
	/** Where its label goes, in map pixels; null when the alert is entirely off the map. */
	label: Point | null;
	/** Indexes (row * columns + column) of every key the alert touches. */
	tiles: Set<number>;
	/** True when the label should sit above the alert rather than on it, so a small area stays visible. */
	raised: boolean;
}

const FIPS_BY_STATE = Object.fromEntries(Object.entries(STATE_BY_FIPS).map(([fips, postal]) => [postal, fips]));

/** Zone codes whose boundaries the map needs from the NWS to draw these alerts. */
export function zonesNeeded(alerts: CapMessage[]): string[] {
	return alerts.filter((a) => (a.polygons ?? []).length + (a.circles ?? []).length === 0).flatMap((a) => (a.ugc ?? []).filter((u) => u[2] === "Z"));
}

/** Where an alert's area came from, most exact first. */
export type AreaSource = "sender" | "zones" | "counties" | "state";

/**
 * The area an alert covers, as rings of [longitude, latitude]. In order of preference: the boundary
 * the sender drew; the NWS zones and counties named by its UGC codes; the counties named by its SAME
 * codes. An alert that names only a state gets a dot at the state's centre instead.
 */
export function alertArea(alert: CapMessage, zoneLookup: (id: string) => Rings | undefined): { rings: Rings; dots: Point[]; source: AreaSource } {
	const drawn: Rings = [...(alert.polygons ?? [])];
	for (const c of alert.circles ?? []) {
		const ring: Point[] = [];
		for (let a = 0; a < 360; a += 10) {
			const rad = (a * Math.PI) / 180;
			const lat = c.lat + (c.km / 111.32) * Math.sin(rad);
			const lon = c.lon + ((c.km / 111.32) * Math.cos(rad)) / Math.cos((c.lat * Math.PI) / 180);
			ring.push([lon, lat]);
		}
		drawn.push(ring);
	}
	if (drawn.length > 0) return { rings: drawn, dots: [], source: "sender" };

	// A county code ending 000 means the whole state.
	const county = (fips: string) => (fips.endsWith("000") ? states[fips.slice(0, 2)]?.rings : countyRings(fips));
	const byUgc = (alert.ugc ?? []).map((u) => (u[2] === "Z" ? zoneLookup(u) : county((FIPS_BY_STATE[u.slice(0, 2)] ?? "") + u.slice(3))));
	// UGC is finer than SAME, but only use it once every zone's boundary is in hand.
	const useUgc = byUgc.length > 0 && byUgc.every(Boolean);
	const found = useUgc ? byUgc : (alert.fips ?? []).map(county);
	const areas = found.flatMap((rings) => rings ?? []);
	if (areas.length > 0) return { rings: areas, dots: [], source: useUgc ? "zones" : "counties" };

	const centres = (alert.states ?? []).map((postal) => states[FIPS_BY_STATE[postal] ?? ""]?.c);
	return { rings: [], dots: centres.filter((p): p is Point => !!p), source: "state" };
}

/** A map of the lower 48 sized for a grid of keys. */
export class MapCanvas {
	readonly width: number;
	readonly height: number;
	/** Web Mercator bounds [minX, minY, maxX, maxY], for requesting radar that lines up exactly. */
	readonly bbox: [number, number, number, number];
	/** Looks up an NWS zone boundary that has already been fetched. Set by whoever owns the zone store. */
	zoneLookup: (id: string) => Rings | undefined = () => undefined;
	private scale: number;
	private base: Uint8Array;

	/** FIPS codes of the states the map is zoomed to; empty for the whole country. */
	private readonly zoomed: string[];

	/** `zoom` is the postal codes of the states to fill the map with; none shows the lower 48. */
	constructor(
		readonly columns: number,
		readonly rows: number,
		zoom: string[] = [],
	) {
		this.width = columns * TILE;
		this.height = rows * TILE;
		this.zoomed = zoom.map((postal) => FIPS_BY_STATE[postal]).filter((fips): fips is string => !!fips && !!states[fips]);
		// The lower 48 are longitudes 125.5W-66.5W and latitudes 24.2N-49.8N.
		let [west, south, east, north] = [-125.5, 24.2, -66.5, 49.8];
		// Points east of Greenwich are left out: Alaska's far islands would stretch the view round the world.
		const points = this.zoomed.flatMap((fips) => states[fips]!.rings.flat()).filter(([lon]) => lon < 0);
		if (points.length > 0) {
			[west, east] = [Math.min(...points.map((p) => p[0])), Math.max(...points.map((p) => p[0]))];
			[south, north] = [Math.min(...points.map((p) => p[1])), Math.max(...points.map((p) => p[1]))];
		}
		// Fit that area, centred, whatever the grid's shape, with a small margin round chosen states.
		const margin = points.length > 0 ? 1.12 : 1;
		const cx = (mercX(west) + mercX(east)) / 2;
		const cy = (mercY(south) + mercY(north)) / 2;
		this.scale = Math.min(this.width / (mercX(east) - mercX(west)), this.height / (mercY(north) - mercY(south))) / margin;
		const hw = this.width / 2 / this.scale;
		const hh = this.height / 2 / this.scale;
		this.bbox = [cx - hw, cy - hh, cx + hw, cy + hh];
		this.base = this.drawBase();
	}

	project([lon, lat]: Point): Point {
		return [(mercX(lon) - this.bbox[0]) * this.scale, (this.bbox[3] - mercY(lat)) * this.scale];
	}

	private inside([x, y]: Point): boolean {
		return x >= 0 && y >= 0 && x < this.width && y < this.height;
	}

	private tileOf([x, y]: Point): number {
		return Math.floor(y / TILE) * this.columns + Math.floor(x / TILE);
	}

	private drawBase(): Uint8Array {
		const px = new Uint8Array(this.width * this.height * 4);
		for (let i = 0; i < px.length; i += 4) px.set([...OCEAN, 255], i);
		// The country view leaves out Alaska, Hawaii and the territories; a zoomed view draws whatever is in it.
		const outlines = Object.entries(states)
			.filter(([fips]) => this.zoomed.length > 0 || !OFF_MAP.has(fips))
			.flatMap(([, s]) => s.rings.map((ring) => ring.map((p) => this.project(p))));
		for (const ring of outlines) this.fill(px, ring, LAND);
		// Zoomed in, the chosen states' counties give the map something to place an alert by.
		for (const county of Object.keys(geo.counties)) {
			if (!this.zoomed.includes(county.slice(0, 2))) continue;
			for (const ring of countyRings(county) ?? []) this.path(px, ring.map((p) => this.project(p)), COUNTY_LINE, 1, true);
		}
		for (const ring of outlines) this.path(px, ring, BORDER, 1, true);
		return px;
	}

	private set(px: Uint8Array, x: number, y: number, [r, g, b]: Color, alpha = 1): void {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
		const i = (y * this.width + x) * 4;
		px[i] = px[i]! + (r - px[i]!) * alpha;
		px[i + 1] = px[i + 1]! + (g - px[i + 1]!) * alpha;
		px[i + 2] = px[i + 2]! + (b - px[i + 2]!) * alpha;
	}

	/** Scanline fill of one ring. */
	private fill(px: Uint8Array, ring: Point[], color: Color, alpha = 1): void {
		let top = Infinity;
		let bottom = -Infinity;
		for (const [, y] of ring) {
			top = Math.min(top, y);
			bottom = Math.max(bottom, y);
		}
		for (let y = Math.max(0, Math.ceil(top)); y <= Math.min(this.height - 1, Math.floor(bottom)); y++) {
			const crossings: number[] = [];
			for (let i = 0; i < ring.length; i++) {
				const [x0, y0] = ring[i]!;
				const [x1, y1] = ring[(i + 1) % ring.length]!;
				if (y0 <= y !== y1 <= y) crossings.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
			}
			crossings.sort((a, b) => a - b);
			for (let i = 0; i + 1 < crossings.length; i += 2) {
				for (let x = Math.ceil(crossings[i]!); x <= Math.floor(crossings[i + 1]!); x++) this.set(px, x, y, color, alpha);
			}
		}
	}

	private path(px: Uint8Array, points: Point[], color: Color, width: number, closed: boolean): void {
		const n = closed ? points.length : points.length - 1;
		for (let i = 0; i < n; i++) {
			const [x0, y0] = points[i]!;
			const [x1, y1] = points[(i + 1) % points.length]!;
			const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
			if (steps > 4 * this.width) continue;
			for (let s = 0; s <= steps; s++) {
				const x = Math.round(x0 + ((x1 - x0) * s) / steps);
				const y = Math.round(y0 + ((y1 - y0) * s) / steps);
				for (let dx = 0; dx < width; dx++) for (let dy = 0; dy < width; dy++) this.set(px, x + dx, y + dy, color);
			}
		}
	}

	private disc(px: Uint8Array, [cx, cy]: Point, radius: number, color: Color, alpha = 1): void {
		for (let y = Math.floor(cy - radius); y <= cy + radius; y++) {
			for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
				if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) this.set(px, x, y, color, alpha);
			}
		}
	}

	/** Draws a boxed label centred on `at`, nudged so it stays on one key rather than straddling a gap. */
	private label(px: Uint8Array, at: Point, value: string, size: number, color: Color): void {
		const text = value.toUpperCase().slice(0, 4);
		const pad = Math.round(size / 5);
		const w = Math.ceil(textWidth(text, 700, size)) + pad * 2;
		const h = Math.round(size * 0.72) + pad * 2;
		const tx = Math.floor(at[0] / TILE) * TILE;
		const ty = Math.floor(Math.max(at[1], 0) / TILE) * TILE;
		const x0 = Math.round(Math.min(Math.max(at[0] - w / 2, tx + 2), tx + TILE - w - 2));
		const y0 = Math.round(Math.min(Math.max(at[1] - h / 2, ty + 2), ty + TILE - h - 2));
		for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) this.set(px, x0 + x, y0 + y, color);

		// Fill the letter outlines on a grid three times finer, then average down for smooth edges.
		const S = 3;
		const mask = new Uint8Array(w * S * h * S);
		const rings = textRings(text, 700, size).map((ring) => ring.map(([x, y]): Point => [(x + pad) * S, (y + h - pad) * S]));
		for (let y = 0; y < h * S; y++) {
			const crossings: number[] = [];
			for (const ring of rings) {
				for (let i = 0; i < ring.length; i++) {
					const [ax, ay] = ring[i]!;
					const [bx, by] = ring[(i + 1) % ring.length]!;
					if (ay <= y + 0.5 !== by <= y + 0.5) crossings.push(ax + ((y + 0.5 - ay) / (by - ay)) * (bx - ax));
				}
			}
			crossings.sort((p, q) => p - q);
			for (let i = 0; i + 1 < crossings.length; i += 2) {
				const end = Math.min(w * S - 1, Math.floor(crossings[i + 1]!));
				for (let x = Math.max(0, Math.ceil(crossings[i]!)); x <= end; x++) mask[y * w * S + x] = 1;
			}
		}
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				let covered = 0;
				for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) covered += mask[(y * S + sy) * w * S + x * S + sx]!;
				if (covered) this.set(px, x0 + x, y0 + y, WHITE, covered / (S * S));
			}
		}
	}

	/**
	 * The area an alert covers, in map pixels. In order of preference: the boundary the sender drew;
	 * the NWS zones and counties named by its UGC codes; the counties named by its SAME codes. An
	 * alert that names only a state gets a dot at the state's centre instead.
	 */
	private shapes(alert: CapMessage): { rings: Point[][]; dots: Point[] } {
		const area = alertArea(alert, this.zoneLookup);
		return { rings: area.rings.map((ring) => ring.map((p) => this.project(p))), dots: area.dots.map((p) => this.project(p)) };
	}

	private within(ring: Point[], [x, y]: Point): boolean {
		let inside = false;
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			const [xi, yi] = ring[i]!;
			const [xj, yj] = ring[j]!;
			if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
		}
		return inside;
	}

	/** Works out where each alert goes. Alerts with nothing on the map get a null label. */
	place(alerts: CapMessage[]): Placement[] {
		return alerts.map((alert) => {
			const { rings, dots } = this.shapes(alert);
			const points = [...rings.flat(), ...dots].filter((p) => this.inside(p));
			if (points.length === 0) return { alert, label: null, tiles: new Set<number>(), raised: false };
			const xs = points.map((p) => p[0]);
			const ys = points.map((p) => p[1]);
			const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
			const centre: Point = [(left + right) / 2, (top + bottom) / 2];

			// Every key holding part of the outline, plus any key whose middle lies inside the area.
			const tiles = new Set(points.map((p) => this.tileOf(p)));
			for (let t = 0; t < this.columns * this.rows; t++) {
				const middle: Point = [((t % this.columns) + 0.5) * TILE, (Math.floor(t / this.columns) + 0.5) * TILE];
				if (rings.some((ring) => this.within(ring, middle))) tiles.add(t);
			}
			// An area smaller than its label would be hidden by it, so the label goes just above.
			const raised = right - left < 90 || bottom - top < 40;
			const label: Point = raised ? [centre[0], top - 18] : centre;
			tiles.add(this.tileOf([label[0], Math.max(label[1], 0)]));
			return { alert, label, tiles, raised };
		});
	}

	/**
	 * Draws one frame: base map, then radar (an RGBA image exactly the map's size, or null), then
	 * alerts. Returns one PNG data URI per key, in row order.
	 */
	render(radar: Uint8Array | null, placements: Placement[]): string[] {
		const px = new Uint8Array(this.base);
		// A map on a single key has the whole country in 144 pixels, so its markers are drawn smaller.
		const tiny = this.columns * this.rows === 1;
		if (radar && radar.length === px.length) {
			for (let i = 0; i < px.length; i += 4) {
				const a = (radar[i + 3]! / 255) * 0.85;
				if (a === 0) continue;
				px[i] = px[i]! + (radar[i]! - px[i]!) * a;
				px[i + 1] = px[i + 1]! + (radar[i + 1]! - px[i + 1]!) * a;
				px[i + 2] = px[i + 2]! + (radar[i + 2]! - px[i + 2]!) * a;
			}
		}
		// Heavy rain can bury a zoomed-in state, so its outline is drawn again over the radar.
		for (const fips of this.zoomed) for (const ring of states[fips]!.rings) this.path(px, ring.map((p) => this.project(p)), WHITE, 1, true);
		for (const { alert } of placements) {
			const { rings, dots } = this.shapes(alert);
			const color = colorOf(alert);
			for (const ring of rings) this.fill(px, ring, color, 0.4);
			for (const ring of rings) this.path(px, ring, color, 2, true);
			for (const dot of dots) {
				this.disc(px, dot, tiny ? 4 : 7, WHITE);
				this.disc(px, dot, tiny ? 3 : 5, color);
			}
		}
		for (const { alert, label } of placements) if (label) this.label(px, label, alert.eventCode, tiny ? 15 : 26, colorOf(alert));

		const tiles: string[] = [];
		for (let row = 0; row < this.rows; row++) {
			for (let col = 0; col < this.columns; col++) {
				const png = new PNG({ width: TILE, height: TILE });
				for (let y = 0; y < TILE; y++) {
					const start = ((row * TILE + y) * this.width + col * TILE) * 4;
					png.data.set(px.subarray(start, start + TILE * 4), y * TILE * 4);
				}
				tiles.push("data:image/png;base64," + PNG.sync.write(png, { colorType: 2, inputHasAlpha: true }).toString("base64"));
			}
		}
		return tiles;
	}

	/** Decodes a radar PNG, returning null if it is not the map's size. */
	decodeRadar(png: Uint8Array): Uint8Array | null {
		const image = PNG.sync.read(Buffer.from(png));
		return image.width === this.width && image.height === this.height ? new Uint8Array(image.data) : null;
	}
}

const WMS = "https://opengeo.ncep.noaa.gov/geoserver/conus/conus_cref_qcd/ows";

/** Times of the radar frames NOAA currently offers, oldest first. */
export async function radarTimes(): Promise<string[]> {
	const response = await fetch(`${WMS}?service=WMS&version=1.3.0&request=GetCapabilities`, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`Radar service returned HTTP ${response.status}`);
	const match = /<Dimension name="time"[^>]*>([^<]+)</.exec(await response.text());
	return (match?.[1] ?? "").split(",").map((t) => t.trim()).filter(Boolean).sort();
}

/** Picks `count` frames spread over the last `minutes`, ending with the newest. */
export function pickFrames(times: string[], count: number, minutes: number): string[] {
	const newest = times.at(-1);
	if (!newest) return [];
	const end = Date.parse(newest);
	const picked = new Set<string>();
	for (let i = count - 1; i >= 0; i--) {
		const target = end - (i * minutes * 60_000) / Math.max(count - 1, 1);
		picked.add(times.reduce((best, t) => (Math.abs(Date.parse(t) - target) < Math.abs(Date.parse(best) - target) ? t : best)));
	}
	return [...picked].sort();
}

/** Fetches one MRMS composite reflectivity frame as a PNG that lines up with the map. */
export async function fetchRadar(map: MapCanvas, time: string): Promise<Uint8Array> {
	const url =
		`${WMS}?service=WMS&version=1.1.1&request=GetMap&layers=conus_cref_qcd&styles=&format=image/png&transparent=true` +
		`&srs=EPSG:3857&bbox=${map.bbox.join(",")}&width=${map.width}&height=${map.height}&time=${encodeURIComponent(time)}`;
	const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
	if (!response.ok || !response.headers.get("content-type")?.includes("image/png")) {
		throw new Error(`Radar frame ${time} failed: HTTP ${response.status}`);
	}
	return new Uint8Array(await response.arrayBuffer());
}
