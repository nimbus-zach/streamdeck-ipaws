import { XMLParser } from "fast-xml-parser";

/** State and territory postal codes keyed by two-digit FIPS code. */
export const STATE_BY_FIPS: Record<string, string> = {
	"01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE",
	"11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA",
	"20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
	"28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM",
	"36": "NY", "37": "NC", "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI",
	"45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
	"54": "WV", "55": "WI", "56": "WY", "60": "AS", "66": "GU", "69": "MP", "72": "PR", "78": "VI",
};

/** One CAP message from the IPAWS feed, reduced to what the keys need. */
export interface CapMessage {
	id: string;
	sender: string;
	senderName: string;
	sent: Date;
	status: string;
	msgType: string;
	/** Identifiers of earlier messages this one updates or cancels. */
	references: string[];
	event: string;
	/** Three-letter SAME event code, or an abbreviation of the event name when the alert has none. */
	eventCode: string;
	headline: string;
	description: string;
	instruction: string;
	areaDesc: string;
	/** Postal codes of the states covered; "US" means the whole country. */
	states: string[];
	expires: Date | null;
	isNws: boolean;
	/** Boundaries drawn by the sender, as rings of [longitude, latitude]. */
	polygons: [number, number][][];
	circles: { lon: number; lat: number; km: number }[];
	/** Five-digit county FIPS codes covered; a code ending 000 means the whole state. */
	fips: string[];
	/** NWS UGC codes covered: zones such as OKZ025 and counties such as OKC109. */
	ugc: string[];
	/** The alert's WEAHandling parameter, e.g. "Imminent Threat"; empty when it was not sent as a WEA. */
	weaHandling: string;
	severity: string;
	urgency: string;
	certainty: string;
	category: string;
	responseType: string;
	web: string;
	contact: string;
	/** The wireless alert text the sender wrote: 90- and 360-character versions, English and Spanish. */
	wea: { short: string; long: string; shortEs: string; longEs: string };
	/** The text the sender wrote for broadcast (EASText), empty when it left that to the description. */
	easText: string;
	/** Who SAME says originated it: CIV, WXR, EAS or PEP. */
	easOrg: string;
	easStation: string;
	/** Channels the sender asked IPAWS not to use (BLOCKCHANNEL): EAS, NWEM, CMAS, PUBLIC. */
	blocked: string[];
	/** Files attached to the alert, such as recorded audio or a picture. */
	resources: { desc: string; mime: string; uri: string }[];
}

/** Values for the fields an alert may not carry, and for log entries saved before they were kept. */
export const CAP_DEFAULTS = {
	polygons: [],
	circles: [],
	fips: [],
	ugc: [],
	weaHandling: "",
	severity: "",
	urgency: "",
	certainty: "",
	category: "",
	responseType: "",
	web: "",
	contact: "",
	wea: { short: "", long: "", shortEs: "", longEs: "" },
	easText: "",
	easOrg: "",
	easStation: "",
	blocked: [],
	resources: [],
} satisfies Partial<CapMessage>;

/** Attached files larger than this once encoded are left out rather than bloating the alert log. */
const MAX_EMBEDDED = 2_000_000;

/** What sort of alert this is, which decides the colour it flashes and is drawn in. */
export type AlertKind = "test" | "safety" | "amber" | "threat" | "national";

export const KIND_COLORS: Record<AlertKind, string> = {
	test: "#6b7280",
	safety: "#2563eb",
	amber: "#d97706",
	threat: "#b91c1c",
	national: "#7c3aed",
};

export interface AlertFilter {
	/** Upper-case postal codes; empty means every state. */
	states: string[];
	includeNws: boolean;
	/** Only alerts sent to phones as Wireless Emergency Alerts. */
	weaOnly?: boolean;
	/** Leave out routine tests and demonstrations. */
	hideTests?: boolean;
}

/** The settings every key, dial and map tile offers for choosing alerts. */
export type FilterSettings = { states?: string; includeNws?: boolean; weaOnly?: boolean; hideTests?: boolean };

/** Ids of alerts made by the Test Alert key start with this. */
export const SIMULATED_PREFIX = "SIMULATED-";

const parser = new XMLParser({
	ignoreAttributes: true,
	removeNSPrefix: true,
	parseTagValue: false,
	trimValues: true,
	isArray: (name) => ["alert", "info", "area", "geocode", "eventCode", "parameter", "resource"].includes(name),
});

function text(value: unknown): string {
	return typeof value === "string" ? value : value == null ? "" : String(value);
}

function date(value: unknown): Date | null {
	const d = new Date(text(value));
	return Number.isNaN(d.getTime()) ? null : d;
}

/** "Civil Emergency Message" -> "CEM", for alerts that carry no SAME event code. */
function abbreviate(event: string): string {
	const letters = event
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((w) => w[0]!.toUpperCase())
		.join("");
	return letters.slice(0, 4) || "ALRT";
}

function statesFrom(areas: any[]): string[] {
	const found = new Set<string>();
	for (const area of areas) {
		for (const geocode of area?.geocode ?? []) {
			if (text(geocode?.valueName).toUpperCase() !== "SAME") continue;
			// SAME location codes are PSSCCC: part, state FIPS, county FIPS.
			const value = text(geocode?.value).padStart(6, "0");
			if (value === "000000") found.add("US");
			else if (STATE_BY_FIPS[value.slice(1, 3)]) found.add(STATE_BY_FIPS[value.slice(1, 3)]!);
		}
	}
	return [...found].sort();
}

/** CAP writes positions as "lat,lon"; returns [lon, lat] or null. */
function point(value: string): [number, number] | null {
	const [lat, lon] = value.split(",").map(Number);
	return Number.isFinite(lat) && Number.isFinite(lon) ? [lon!, lat!] : null;
}

function list(value: unknown): unknown[] {
	return Array.isArray(value) ? value : value == null ? [] : [value];
}

function geometryFrom(areas: any[]): Pick<CapMessage, "polygons" | "circles" | "fips" | "ugc"> {
	const polygons: [number, number][][] = [];
	const circles: CapMessage["circles"] = [];
	const fips = new Set<string>();
	const ugc = new Set<string>();
	for (const area of areas) {
		for (const polygon of list(area?.polygon)) {
			const ring = text(polygon).split(/\s+/).map(point).filter((p) => p !== null);
			if (ring.length >= 3) polygons.push(ring);
		}
		for (const circle of list(area?.circle)) {
			const [centre, radius] = text(circle).split(/\s+/);
			const p = point(centre ?? "");
			if (p && Number.isFinite(Number(radius))) circles.push({ lon: p[0], lat: p[1], km: Number(radius) });
		}
		for (const geocode of area?.geocode ?? []) {
			const name = text(geocode?.valueName).toUpperCase();
			if (name === "UGC" && /^[A-Z]{2}[CZ]\d{3}$/.test(text(geocode?.value).toUpperCase())) ugc.add(text(geocode?.value).toUpperCase());
			if (name !== "SAME") continue;
			const value = text(geocode?.value).padStart(6, "0");
			if (value !== "000000") fips.add(value.slice(1));
		}
	}
	return { polygons, circles, fips: [...fips], ugc: [...ugc] };
}

/** Parses the XML returned by the IPAWS public feed. Throws if it is not an alerts document. */
export function parseFeed(xml: string): CapMessage[] {
	const doc = parser.parse(xml);
	if (!doc || typeof doc !== "object" || !("alerts" in doc)) {
		throw new Error("Response was not an IPAWS alerts document");
	}
	const alerts: any[] = doc.alerts?.alert ?? [];
	const messages: CapMessage[] = [];

	for (const alert of alerts) {
		const id = text(alert?.identifier);
		const sent = date(alert?.sent);
		if (!id || !sent) continue;

		const infos: any[] = alert.info ?? [];
		const info = infos.find((i) => /^en/i.test(text(i?.language))) ?? infos[0] ?? {};
		const areas: any[] = info.area ?? [];
		const same = (info.eventCode ?? []).find((c: any) => text(c?.valueName).toUpperCase() === "SAME");
		const event = text(info.event);
		const spanish = infos.find((i) => /^es/i.test(text(i?.language))) ?? {};
		const params = (from: any, name: string): string[] =>
			(from.parameter ?? []).filter((p: any) => text(p?.valueName).toLowerCase() === name.toLowerCase()).map((p: any) => text(p?.value));
		const param = (from: any, name: string) => params(from, name)[0] ?? "";
		const resources = (info.resource ?? [])
			.map((r: any) => {
				const mime = text(r?.mimeType);
				const embedded = text(r?.derefUri).replace(/\s+/g, "");
				const uri = /^https?:/i.test(text(r?.uri)) ? text(r?.uri) : embedded && embedded.length <= MAX_EMBEDDED ? `data:${mime};base64,${embedded}` : "";
				return { desc: text(r?.resourceDesc), mime, uri };
			})
			.filter((r: { uri: string }) => r.uri);
		const sender = text(alert.sender);
		const senderName = text(info.senderName);

		messages.push({
			id,
			sender,
			senderName,
			sent,
			status: text(alert.status),
			msgType: text(alert.msgType),
			// Each reference is "sender,identifier,sent"; identifiers never contain whitespace.
			references: text(alert.references)
				.split(/\s+/)
				.map((r) => r.split(",")[1] ?? "")
				.filter(Boolean),
			event,
			eventCode: text(same?.value).toUpperCase() || abbreviate(event),
			headline: text(info.headline),
			description: text(info.description),
			instruction: text(info.instruction),
			areaDesc: areas.map((a) => text(a?.areaDesc)).filter(Boolean).join("; "),
			states: statesFrom(areas),
			expires: date(info.expires),
			...geometryFrom(areas),
			weaHandling: param(info, "WEAHandling"),
			severity: text(info.severity),
			urgency: text(info.urgency),
			certainty: text(info.certainty),
			category: list(info.category).map(text).join(", "),
			responseType: list(info.responseType).map(text).join(", "),
			web: text(info.web),
			contact: text(info.contact),
			wea: { short: param(info, "CMAMtext"), long: param(info, "CMAMlongtext"), shortEs: param(spanish, "CMAMtext"), longEs: param(spanish, "CMAMlongtext") },
			easText: param(info, "EASText"),
			easOrg: param(info, "EAS-ORG").toUpperCase(),
			easStation: param(info, "EAS-STN-ID"),
			blocked: params(info, "BLOCKCHANNEL").map((c) => c.toUpperCase()),
			resources,
			isNws: /noaa\.gov$/i.test(sender) || /^NWS\b|National Weather Service/i.test(senderName),
		});
	}
	return messages;
}

/** SAME codes for routine tests and demos. They are counted like any alert but shown in grey. */
const TEST_CODES = new Set(["RWT", "RMT", "NPT", "NAT", "NST", "DMO"]);

/**
 * A wireless alert takes its kind from its WEA handling; anything else is a test if it carries a
 * routine test code, and otherwise is treated as an imminent threat.
 */
export function alertKind(message: Pick<CapMessage, "weaHandling" | "eventCode">): AlertKind {
	const handling = (message.weaHandling ?? "").toLowerCase();
	if (handling) {
		if (handling.includes("test")) return "test";
		if (handling.includes("public safety")) return "safety";
		if (handling.includes("amber") || handling.includes("child abduction")) return "amber";
		if (handling.includes("presidential") || handling.includes("national")) return "national";
		return "threat";
	}
	return TEST_CODES.has(message.eventCode) ? "test" : "threat";
}

/** True for an issued alert or update, routine tests included; false for cancellations and for messages marked as system tests or exercises. */
export function isRealAlert(message: CapMessage): boolean {
	return message.status === "Actual" && (message.msgType === "Alert" || message.msgType === "Update");
}

/** True when the alert went out to phones: it carries wireless alert text and the sender did not block that channel. */
export function sentAsWea(message: Pick<CapMessage, "wea" | "blocked">): boolean {
	return !!(message.wea.short || message.wea.long) && !message.blocked.includes("CMAS");
}

export function readFilter(settings: FilterSettings): AlertFilter {
	return { states: parseStates(settings.states), includeNws: settings.includeNws === true, weaOnly: settings.weaOnly === true, hideTests: settings.hideTests === true };
}

export function matchesFilter(message: CapMessage, filter: AlertFilter): boolean {
	if (message.isNws && !filter.includeNws) return false;
	// The Test Alert key's alerts are there to be seen, whatever a key is set to leave out.
	if (!message.id.startsWith(SIMULATED_PREFIX)) {
		if (filter.weaOnly && !sentAsWea(message)) return false;
		if (filter.hideTests && alertKind(message) === "test") return false;
	}
	if (filter.states.length === 0) return true;
	return message.states.includes("US") || message.states.some((s) => filter.states.includes(s));
}

/**
 * The alerts in force at `now`: issued alerts and updates that have not expired
 * and have not been replaced or cancelled by a later message. Newest first.
 */
export function activeAlerts(messages: Iterable<CapMessage>, now: Date, filter: AlertFilter): CapMessage[] {
	const all = [...messages];
	const superseded = new Set<string>();
	for (const m of all) {
		if (m.status === "Actual" && (m.msgType === "Cancel" || m.msgType === "Update")) {
			m.references.forEach((r) => superseded.add(r));
		}
	}
	return all
		.filter((m) => isRealAlert(m) && !superseded.has(m.id))
		// An alert with no expiry is treated as lasting 24 hours, the CAP convention IPAWS follows.
		.filter((m) => (m.expires ?? new Date(m.sent.getTime() + 24 * 3600_000)) > now)
		.filter((m) => matchesFilter(m, filter))
		.sort((a, b) => b.sent.getTime() - a.sent.getTime());
}

/** "OK", "OK+2" for several states, "US" for nationwide, "" when the alert names no state. */
export function stateLabel(message: CapMessage, filter?: AlertFilter): string {
	if (message.states.includes("US")) return "US";
	// Prefer a state the key is watching, so an OK key shows OK for an OK/TX alert.
	const first = message.states.find((s) => filter?.states.includes(s)) ?? message.states[0];
	if (!first) return "";
	return message.states.length > 1 ? `${first}+${message.states.length - 1}` : first;
}

/** Parses the "OK, TX" setting into upper-case postal codes. */
export function parseStates(value: unknown): string[] {
	return text(value)
		.toUpperCase()
		.split(/[^A-Z]+/)
		.filter((s) => s.length === 2);
}
