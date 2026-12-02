import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { feature } from "topojson-client";
import countiesTopo from "us-atlas/counties-10m.json" with { type: "json" };

type Point = [number, number];
/** Outer rings of an area, as [longitude, latitude] points. */
export type Rings = Point[][];

function outerRings(geometry: any): Rings {
	if (geometry?.type === "Polygon") return [geometry.coordinates[0]];
	if (geometry?.type === "MultiPolygon") return geometry.coordinates.map((polygon: Point[][]) => polygon[0]);
	if (geometry?.type === "GeometryCollection") return (geometry.geometries ?? []).flatMap(outerRings);
	return [];
}

let counties: Map<string, Rings> | null = null;

/** The boundary of a county by five-digit FIPS code, from Census county outlines shipped with the plugin. */
export function countyRings(fips: string): Rings | undefined {
	if (!counties) {
		counties = new Map();
		const topo = countiesTopo as any;
		for (const f of (feature(topo, topo.objects.counties) as any).features) counties.set(String(f.id), outerRings(f.geometry));
	}
	return counties.get(fips);
}

const NWS = "https://api.weather.gov/zones";

/**
 * Boundaries of National Weather Service zones (UGC codes such as OKZ025), fetched from the NWS
 * the first time each is needed and then kept on disk, since zones rarely change.
 */
export class ZoneStore {
	/** An empty list records a zone the NWS has no boundary for, so it is not asked for again this session. */
	private zones = new Map<string, Rings>();
	private pending = new Map<string, Promise<void>>();

	constructor(
		private readonly path: string | null,
		private readonly log: (message: string) => void = () => {},
	) {
		if (!path) return;
		try {
			for (const [id, rings] of Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, Rings>)) this.zones.set(id, rings);
		} catch (error: any) {
			if (error?.code !== "ENOENT") this.log(`Could not read saved zone boundaries: ${error}`);
		}
	}

	/** The zone's boundary if it is already known; undefined if it has not been fetched or has none. */
	get(id: string): Rings | undefined {
		const rings = this.zones.get(id);
		return rings && rings.length > 0 ? rings : undefined;
	}

	/** Fetches any of these zones not yet known. Resolves true if a new boundary arrived. */
	async ensure(ids: string[]): Promise<boolean> {
		const missing = [...new Set(ids)].filter((id) => !this.zones.has(id));
		if (missing.length === 0) return false;
		const before = this.count();
		await Promise.all(missing.map((id) => this.pending.get(id) ?? this.start(id)));
		const arrived = this.count() > before;
		if (arrived) this.save();
		return arrived;
	}

	private count(): number {
		return [...this.zones.values()].filter((rings) => rings.length > 0).length;
	}

	private start(id: string): Promise<void> {
		const job = this.fetchZone(id)
			.then((rings) => void this.zones.set(id, rings))
			// A failed request is not remembered, so the zone is tried again on the next refresh.
			.catch((error) => this.log(`Could not fetch zone ${id}: ${error}`))
			.finally(() => this.pending.delete(id));
		this.pending.set(id, job);
		return job;
	}

	private async fetchZone(id: string): Promise<Rings> {
		// A zone code can be a public or marine forecast zone, or a fire weather zone.
		for (const type of ["forecast", "fire"]) {
			const response = await fetch(`${NWS}/${type}/${encodeURIComponent(id)}`, {
				headers: { "User-Agent": "ipaws-streamdeck-plugin", Accept: "application/geo+json" },
				signal: AbortSignal.timeout(30_000),
			});
			if (response.status === 404) continue;
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const rings = outerRings(((await response.json()) as any).geometry).map((ring) =>
				ring.map(([lon, lat]): Point => [Math.round(lon * 1000) / 1000, Math.round(lat * 1000) / 1000]),
			);
			if (rings.length > 0) return rings;
		}
		return [];
	}

	private save(): void {
		if (!this.path) return;
		try {
			mkdirSync(dirname(this.path), { recursive: true });
			const known = [...this.zones].filter(([, rings]) => rings.length > 0);
			writeFileSync(this.path, JSON.stringify(Object.fromEntries(known)));
		} catch (error) {
			this.log(`Could not save zone boundaries: ${error}`);
		}
	}
}
