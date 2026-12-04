import { SingletonAction, type KeyDownEvent, type WillAppearEvent } from "@elgato/streamdeck";

import { CAP_DEFAULTS, KIND_COLORS, alertKind, type CapMessage } from "./cap.js";
import { SIMULATED_PREFIX } from "./monitor.js";
import { testKeyImage } from "./render.js";
import { logger, monitor } from "./shared.js";

/** How long a simulated alert stays active. */
const LIFETIME_MS = 2 * 60_000;

type Sample = Pick<CapMessage, "eventCode" | "event" | "states" | "fips" | "ugc" | "polygons" | "weaHandling" | "areaDesc"> & { label: string; blocked?: string[] };

/** One sample per colour, each in a different part of the map, in the order the key steps through them. */
const SAMPLES: Sample[] = [
	{ label: "Imminent Threat", eventCode: "EVI", event: "Evacuation Immediate", states: ["OK"], fips: ["40109"], ugc: ["OKZ025", "OKZ024"], polygons: [], weaHandling: "Imminent Threat", areaDesc: "Oklahoma and Canadian zones, OK (NWS zone boundaries)" },
	{
		label: "Public Safety",
		eventCode: "CEM",
		event: "Civil Emergency Message",
		states: ["TX"],
		fips: ["48113"],
		ugc: [],
		polygons: [[[-97.4, 33.3], [-96.2, 33.3], [-96.2, 32.3], [-97.4, 32.3]]],
		weaHandling: "Public Safety",
		areaDesc: "Dallas area, TX (drawn boundary)",
	},
	{ label: "Test", eventCode: "RWT", event: "Required Weekly Test", states: ["CA"], fips: ["06037", "06059", "06065", "06071"], ugc: [], polygons: [], weaHandling: "", blocked: ["NWEM"], areaDesc: "Los Angeles, Orange, Riverside and San Bernardino Counties, CA" },
	{ label: "AMBER", eventCode: "CAE", event: "Child Abduction Emergency", states: ["GA"], fips: ["13000"], ugc: [], polygons: [], weaHandling: "Child Abduction Emergency", areaDesc: "Georgia (statewide)" },
	{ label: "National", eventCode: "EAN", event: "National Emergency Message", states: ["DC"], fips: ["11001"], ugc: [], polygons: [], weaHandling: "Presidential", areaDesc: "District of Columbia" },
];

/**
 * A key for checking the plugin without waiting for a real alert. Each press issues one simulated
 * alert, stepping through the five colours. Simulated alerts count, flash and appear on the map
 * like real ones, expire after two minutes, and are never saved to the alert log.
 */
export class TestKey extends SingletonAction {
	override readonly manifestId = "com.alertdeck.ipaws.test";
	private next = 0;

	override onWillAppear(ev: WillAppearEvent): void {
		this.show(ev.action);
	}

	override async onKeyDown(ev: KeyDownEvent): Promise<void> {
		const sample = SAMPLES[this.next % SAMPLES.length]!;
		this.next++;
		const now = new Date();
		const { label: _label, ...fields } = sample;
		// Wireless alert text only for the samples sent as one; the first also carries Spanish.
		const wea = sample.weaHandling
			? {
					short: `SIMULATED ${sample.event} in this area. Not a real alert.`,
					long: `SIMULATED ${sample.event} for ${sample.areaDesc}. This was created by the Test Alert key on a Stream Deck and is not a real alert. No action is needed.`,
					shortEs: sample.eventCode === "EVI" ? "SIMULACRO de evacuacion inmediata en esta area. No es una alerta real." : "",
					longEs: sample.eventCode === "EVI" ? `SIMULACRO de evacuacion inmediata para ${sample.areaDesc}. No es una alerta real. No se requiere ninguna accion.` : "",
				}
			: CAP_DEFAULTS.wea;
		monitor.inject({
			...CAP_DEFAULTS,
			...fields,
			wea,
			easOrg: "CIV",
			easStation: "SIMULATE",
			severity: sample.eventCode === "RWT" ? "Minor" : "Extreme",
			urgency: "Immediate",
			certainty: "Observed",
			category: "Safety",
			responseType: sample.eventCode === "EVI" ? "Evacuate" : "Monitor",
			id: `${SIMULATED_PREFIX}${now.getTime()}`,
			sender: "simulated",
			senderName: "SIMULATED - not a real alert",
			sent: now,
			status: "Actual",
			msgType: "Alert",
			references: [],
			headline: `SIMULATED ${sample.event} - not a real alert`,
			description: "This alert was created by the Test Alert key on your Stream Deck. It was not issued through IPAWS and will disappear two minutes after it was created.",
			instruction: "No action is needed. This is a test of the Stream Deck plugin, not an emergency.",
			expires: new Date(now.getTime() + LIFETIME_MS),
			isNws: false,
		});
		this.show(ev.action);
		await ev.action.showOk();
	}

	private show(action: WillAppearEvent["action"]): void {
		if (!action.isKey()) return;
		const sample = SAMPLES[this.next % SAMPLES.length]!;
		const kind = alertKind(sample);
		action.setImage(testKeyImage(sample.label, KIND_COLORS[kind])).catch((error) => logger.error(`setImage failed: ${error}`));
	}
}
