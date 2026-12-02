/**
 * The time zone a phone in an alert's area would show, from the state and roughly where in it the
 * area sits. States that straddle two zones are split along a simple line near the real boundary,
 * so an alert right on that boundary can land an hour out; the real line follows county edges.
 */

const EASTERN = "America/New_York";
const CENTRAL = "America/Chicago";
const MOUNTAIN = "America/Denver";
const PACIFIC = "America/Los_Angeles";

type Zone = string | ((lon: number, lat: number) => string);

const ZONES: Record<string, Zone> = {
	...Object.fromEntries("CT DE DC GA ME MD MA NH NJ NY NC OH PA RI SC VT VA WV".split(" ").map((s) => [s, EASTERN])),
	...Object.fromEntries("AL AR IL IA LA MN MS MO OK WI".split(" ").map((s) => [s, CENTRAL])),
	...Object.fromEntries("CO MT NM UT WY".split(" ").map((s) => [s, MOUNTAIN])),
	...Object.fromEntries("CA NV WA".split(" ").map((s) => [s, PACIFIC])),
	AZ: "America/Phoenix",
	HI: "Pacific/Honolulu",
	AK: (lon) => (lon < -169.5 || lon > 0 ? "America/Adak" : "America/Anchorage"),
	PR: "America/Puerto_Rico",
	VI: "America/St_Thomas",
	GU: "Pacific/Guam",
	MP: "Pacific/Saipan",
	AS: "Pacific/Pago_Pago",
	// The panhandle west of the Apalachicola River.
	FL: (lon) => (lon < -85.0 ? CENTRAL : EASTERN),
	// The north-west corner around Gary and the south-west corner around Evansville.
	IN: (lon, lat) => (lon < -86.9 && (lat > 41.0 || lat < 38.3) ? CENTRAL : EASTERN),
	KY: (lon) => (lon < -85.8 ? CENTRAL : EASTERN),
	TN: (lon) => (lon < -85.3 ? CENTRAL : EASTERN),
	// Four Upper Peninsula counties on the Wisconsin border.
	MI: (lon, lat) => (lon < -87.6 && lat > 45.0 ? CENTRAL : EASTERN),
	KS: (lon) => (lon < -101.5 ? MOUNTAIN : CENTRAL),
	NE: (lon) => (lon < -101.0 ? MOUNTAIN : CENTRAL),
	SD: (lon) => (lon < -100.4 ? MOUNTAIN : CENTRAL),
	ND: (lon, lat) => (lon < -101.5 && lat < 47.4 ? MOUNTAIN : CENTRAL),
	// El Paso and Hudspeth counties.
	TX: (lon) => (lon < -104.9 ? MOUNTAIN : CENTRAL),
	// North of the Salmon River.
	ID: (_lon, lat) => (lat > 45.5 ? PACIFIC : MOUNTAIN),
	// Most of Malheur County.
	OR: (lon, lat) => (lon > -118.2 && lat < 44.4 && lat > 42.4 ? "America/Boise" : PACIFIC),
};

/**
 * The IANA time zone for an alert in `state` (a postal code) whose area is made of `points`
 * (longitude, latitude). Null when the state is not one with a known zone, such as "US".
 */
export function areaTimeZone(state: string | undefined, points: [number, number][]): string | null {
	const zone = state ? ZONES[state] : undefined;
	if (!zone) return null;
	if (typeof zone === "string") return zone;
	if (points.length === 0) return zone(Number.NaN, Number.NaN);
	const lon = points.reduce((sum, p) => sum + p[0], 0) / points.length;
	const lat = points.reduce((sum, p) => sum + p[1], 0) / points.length;
	return zone(lon, lat);
}
