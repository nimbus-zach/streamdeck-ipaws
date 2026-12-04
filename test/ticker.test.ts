import { expect, test } from "vitest";

import { CAP_DEFAULTS, type CapMessage } from "../src/cap.js";
import { SEGMENT, TickerBand, shorten } from "../src/ticker.js";

const NOW = new Date("2026-12-03T18:00:00Z");

function alert(id: string, fields: Partial<CapMessage>): CapMessage {
	return {
		...CAP_DEFAULTS,
		id,
		sender: "x",
		senderName: "x",
		sent: new Date(NOW.getTime() - 42 * 60_000),
		status: "Actual",
		msgType: "Alert",
		references: [],
		event: "Evacuation Immediate",
		eventCode: "EVI",
		headline: "",
		description: "",
		instruction: "",
		areaDesc: "Oklahoma County, OK",
		states: ["OK"],
		expires: null,
		isNws: false,
		...fields,
	} as CapMessage;
}

/** The SVG inside a segment image. */
const svgOf = (image: string) => Buffer.from(image.split(",")[1]!, "base64").toString();

const EVI = alert("a", { weaHandling: "Imminent Threat" });
const CAE = alert("b", { event: "Child Abduction Emergency", eventCode: "CAE", weaHandling: "Child Abduction Emergency", areaDesc: "Georgia" });

test("each alert is drawn in its own colour and can be found again from where it sits on the band", () => {
	const band = TickerBand.ofAlerts([EVI, CAE], NOW);
	expect(band.scrolls).toBe(true);
	expect(band.startOf("a")).toBe(0);
	const second = band.startOf("b")!;
	expect(second).toBeGreaterThan(SEGMENT);
	expect(band.alertAt(10)).toBe("a");
	expect(band.alertAt(second + 10)).toBe("b");
	// The gap after an alert belongs to neither.
	expect(band.alertAt(second - 10)).toBeNull();
	expect(svgOf(band.slice(0))).toContain("#b91c1c");
	expect(svgOf(band.slice(second))).toContain("#d97706");
	expect(svgOf(band.slice(0))).not.toContain("#d97706");
});

test("the band repeats, so the ticker loops without a jump", () => {
	const band = TickerBand.ofAlerts([EVI, CAE], NOW);
	expect(band.slice(137)).toBe(band.slice(137 + band.width));
	expect(band.slice(-63)).toBe(band.slice(band.width - 63));
	expect(band.alertAt(band.width + 10)).toBe("a");
	// A segment over the end of the band shows the first alert coming round again.
	const wrap = svgOf(band.slice(band.width - 50));
	expect(wrap).toContain("translate(50 0)");
	expect(wrap).toContain("#b91c1c");
});

test("neighbouring dials show neighbouring parts of the same band", () => {
	const band = TickerBand.ofAlerts([EVI], NOW);
	// The code chip starts the band: it is on the first segment and gone from the one to its right.
	expect(svgOf(band.slice(0))).toContain("<g transform='translate(0 0)'><rect x='0' y='14'");
	expect(svgOf(band.slice(SEGMENT))).not.toContain("y='14'");
	expect(svgOf(band.slice(SEGMENT))).toContain(`translate(-${SEGMENT} 0)`);
});

test("a rebuilt band can be lined up on the alert that was being read", () => {
	const before = TickerBand.ofAlerts([EVI, CAE], NOW);
	const second = before.startOf("b")!;
	expect(before.anchorAt(second + 120)).toEqual({ id: "b", past: 120 });
	// In the gap before an alert, the anchor is the alert about to arrive.
	expect(before.anchorAt(second - 30)).toEqual({ id: "b", past: -30 });
	// A newer alert goes in front and pushes "b" along; the same place in "b" is found again.
	const after = TickerBand.ofAlerts([alert("n", { sent: NOW }), EVI, CAE], NOW);
	expect(after.startOf("b")!).toBeGreaterThan(second);
	expect(after.alertAt(after.startOf("b")! + 120)).toBe("b");
	expect(TickerBand.ofMessage("No active alerts", "#94a3b8", 800).anchorAt(10)).toBeNull();
});

test("only an alert sent in the last ten minutes is tagged as new", () => {
	const fresh = alert("c", { sent: new Date(NOW.getTime() - 3 * 60_000) });
	expect(TickerBand.ofAlerts([fresh], NOW).width).toBeGreaterThan(TickerBand.ofAlerts([alert("c", {})], NOW).width);
	expect(svgOf(TickerBand.ofAlerts([fresh], NOW).slice(0))).toContain("fill='#ffffff'/><path");
});

test("with no alerts the strip shows a message that stays put", () => {
	const band = TickerBand.ofMessage("No active alerts", "#94a3b8", 800);
	expect(band.scrolls).toBe(false);
	expect(band.width).toBe(800);
	expect(band.alertAt(400)).toBeNull();
	// The words sit in the middle two segments; the outer two are blank.
	expect(svgOf(band.slice(0))).not.toContain("<path");
	expect(svgOf(band.slice(200))).toContain("<path");
	expect(svgOf(band.slice(400))).toContain("<path");
	expect(svgOf(band.slice(600))).not.toContain("<path");
});

test("a paused segment carries a pause mark", () => {
	const band = TickerBand.ofAlerts([EVI], NOW);
	expect(svgOf(band.slice(0, true))).toContain("#fbbf24");
	expect(svgOf(band.slice(0))).not.toContain("#fbbf24");
});

test("long text is cut at a word", () => {
	expect(shorten("  Tulsa,\n Creek and   Osage Counties ", 60)).toBe("Tulsa, Creek and Osage Counties");
	expect(shorten("Adair, Cherokee, Delaware, Mayes, Ottawa and Wagoner Counties", 30)).toBe("Adair, Cherokee, Delaware...");
});

test("text outlines never contain a broken coordinate", () => {
	// This message, at this size and place, made the font library write "NaN" into the outline.
	expect(svgOf(TickerBand.ofMessage("No active alerts - US", "#94a3b8", 800).slice(200))).not.toContain("NaN");
	expect(svgOf(TickerBand.ofAlerts([EVI, CAE], NOW).slice(0))).not.toContain("NaN");
});
