import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { activeAlerts, alertKind, parseFeed, parseStates, stateLabel } from "../src/cap.js";
import { Monitor } from "../src/monitor.js";

const alert = (o: { id: string; type?: string; status?: string; refs?: string; code?: string; event?: string; same?: string[]; expires?: string; sender?: string; senderName?: string; sent?: string }) => `
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${o.id}</identifier><sender>${o.sender ?? "ok@example.gov"}</sender>
<sent>${o.sent ?? "2026-11-24T10:00:00-06:00"}</sent><status>${o.status ?? "Actual"}</status><msgType>${o.type ?? "Alert"}</msgType><scope>Public</scope>
${o.refs ? `<references>${o.refs}</references>` : ""}
${o.type === "Cancel" ? "" : `<info><language>en-US</language><event>${o.event ?? "Evacuation Immediate"}</event>
${o.code === "" ? "" : `<eventCode><valueName>SAME</valueName><value>${o.code ?? "EVI"}</value></eventCode>`}
<expires>${o.expires ?? "2026-11-24T18:00:00-06:00"}</expires><senderName>${o.senderName ?? "Oklahoma EM"}</senderName><headline>h</headline>
<area><areaDesc>Somewhere</areaDesc>${(o.same ?? ["040109"]).map((s) => `<geocode><valueName>SAME</valueName><value>${s}</value></geocode>`).join("")}</area></info>`}
</alert>`;
const feed = (...alerts: string[]) => `<?xml version="1.0"?><ns1:alerts xmlns:ns1="http://gov.fema.ipaws.services/feed">${alerts.join("")}</ns1:alerts>`;
const NOW = new Date("2026-11-24T17:00:00Z");
const ALL = { states: [], includeNws: false };

test("reads event code and state, giving the EVI - OK label", () => {
	const [m] = parseFeed(feed(alert({ id: "A" })));
	expect([m!.eventCode, stateLabel(m!)]).toEqual(["EVI", "OK"]);
});

test("multi-state, nationwide and code-less alerts", () => {
	const [multi, us, bare] = parseFeed(feed(
		alert({ id: "A", same: ["040109", "048113", "048085"] }),
		alert({ id: "B", same: ["000000"] }),
		alert({ id: "C", code: "", event: "Civil Emergency Message" }),
	));
	expect(stateLabel(multi!)).toBe("OK+1");
	expect(stateLabel(multi!, { states: ["TX"], includeNws: false })).toBe("TX+1");
	expect(stateLabel(us!)).toBe("US");
	expect(bare!.eventCode).toBe("CEM");
});

test("cancelled, updated, expired, test and weather alerts are not counted", () => {
	const messages = parseFeed(feed(
		alert({ id: "live" }),
		alert({ id: "cancelled" }),
		alert({ id: "X", type: "Cancel", refs: "ok@example.gov,cancelled,2026-11-24T10:00:00-06:00" }),
		alert({ id: "old" }),
		alert({ id: "new", type: "Update", refs: "ok@example.gov,old,2026-11-24T10:00:00-06:00" }),
		alert({ id: "expired", expires: "2026-11-24T10:30:00-06:00" }),
		alert({ id: "test", status: "Test" }),
		alert({ id: "weekly", code: "RWT", event: "Required Weekly Test" }),
		alert({ id: "wx", sender: "w-nws.webmaster@noaa.gov", senderName: "NWS Norman OK" }),
	));
	// The weekly test is counted like any other alert.
	expect(activeAlerts(messages, NOW, ALL).map((m) => m.id).sort()).toEqual(["live", "new", "weekly"]);
	expect(activeAlerts(messages, NOW, { states: [], includeNws: true })).toHaveLength(4);
	expect(activeAlerts(messages, NOW, { states: ["TX"], includeNws: false })).toHaveLength(0);
	expect(activeAlerts(messages, NOW, { states: ["OK"], includeNws: false })).toHaveLength(3);
});

test("real feed sample: a lone cancellation means zero active", () => {
	const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ns1:alerts xmlns:ns1="http://gov.fema.ipaws.services/feed"><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>TXDOT-82bfc02c</identifier><sender>helpalerts@ilogcorp.com</sender><sent>2026-11-24T10:37:14-06:00</sent><status>Actual</status><msgType>Cancel</msgType><source>091903v6.0</source><scope>Public</scope><code>IPAWSv1.0</code><references>helpalerts@ilogcorp.com,TXDOT-7a1618bd,2026-11-24T08:52:45-06:00</references></alert></ns1:alerts>`;
	const messages = parseFeed(xml);
	expect(messages[0]!.references).toEqual(["TXDOT-7a1618bd"]);
	expect(activeAlerts(messages, NOW, ALL)).toHaveLength(0);
	expect(parseFeed(feed())).toEqual([]);
	expect(() => parseFeed("<html>Service unavailable</html>")).toThrow();
});

test("monitor flashes each recent alert once, and its log outlives the feed and a restart", () => {
	const store = join(mkdtempSync(join(tmpdir(), "ipaws-")), "log.json");
	const recent = "2026-11-24T10:50:00-06:00";
	const monitor = new Monitor(undefined, store);
	// An alert already an hour old when first seen is logged but does not flash.
	expect(monitor.ingest(feed(alert({ id: "A" })), NOW)).toEqual([]);
	const fresh = monitor.ingest(feed(alert({ id: "B", sent: recent }), alert({ id: "T", status: "Test", sent: recent }), alert({ id: "X", type: "Cancel", refs: "s,A,t", sent: recent })), NOW);
	expect(fresh.map((m) => m.id)).toEqual(["B"]);
	// B has left the feed but has not expired: still active, and not flashed again.
	expect(monitor.ingest(feed(), NOW)).toEqual([]);
	expect(activeAlerts(monitor.messages.values(), NOW, ALL).map((m) => m.id)).toEqual(["B"]);

	const restarted = new Monitor(undefined, store);
	expect(activeAlerts(restarted.messages.values(), NOW, ALL).map((m) => m.id)).toEqual(["B"]);
	expect(restarted.ingest(feed(alert({ id: "B", sent: recent })), NOW)).toEqual([]);
	expect(activeAlerts(restarted.messages.values(), new Date("2026-11-25T01:00:00Z"), ALL)).toEqual([]);
});

test("colour follows WEA handling, with grey for routine tests and red by default", () => {
	const wea = (handling: string, code = "CEM") =>
		parseFeed(feed(alert({ id: "A", code }).replace("<expires>", "<parameter><valueName>WEAHandling</valueName><value>" + handling + "</value></parameter><expires>")))[0]!;
	expect(wea("Imminent Threat").weaHandling).toBe("Imminent Threat");
	const handlings = ["State/Local WEA Test", "Public Safety", "Child Abduction Emergency", "AMBER", "Imminent Threat", "Earthquake", "Presidential", "National Alert"];
	expect(handlings.map((h) => alertKind(wea(h)))).toEqual(["test", "safety", "amber", "amber", "threat", "threat", "national", "national"]);
	// A WEA's handling wins over its event code; without WEA handling, test codes are grey and the rest red.
	expect(alertKind(wea("Public Safety", "RWT"))).toBe("safety");
	const [rwt, evi] = parseFeed(feed(alert({ id: "A", code: "RWT" }), alert({ id: "B" })));
	expect([alertKind(rwt!), alertKind(evi!)]).toEqual(["test", "threat"]);
});

test("simulated alerts reach the keys but are never saved", () => {
	const store = join(mkdtempSync(join(tmpdir(), "ipaws-")), "log.json");
	const monitor = new Monitor(undefined, store);
	monitor.ingest(feed(alert({ id: "real" })), NOW);
	const [sample] = parseFeed(feed(alert({ id: "SIMULATED-1" })));
	monitor.inject(sample!);
	expect(activeAlerts(monitor.messages.values(), NOW, ALL).map((m) => m.id).sort()).toEqual(["SIMULATED-1", "real"]);
	monitor.ingest(feed(alert({ id: "another" })), NOW);
	expect([...new Monitor(undefined, store).messages.keys()].sort()).toEqual(["another", "real"]);
});

test("state setting parsing", () => {
	expect(parseStates(" ok, tx;Oklahoma ")).toEqual(["OK", "TX"]);
	expect(parseStates(undefined)).toEqual([]);
});

test("a key can be set to wireless alerts only, and to leave out tests", async () => {
	const { CAP_DEFAULTS, matchesFilter, readFilter } = await import("../src/cap.js");
	const make = (fields: object) => ({ ...CAP_DEFAULTS, id: "x", states: ["OK"], isNws: false, eventCode: "CEM", ...fields }) as any;
	const wea = make({ wea: { short: "Take shelter now", long: "", shortEs: "", longEs: "" }, weaHandling: "Imminent Threat" });
	const easOnly = make({});
	const blocked = make({ wea: { short: "Take shelter now", long: "", shortEs: "", longEs: "" }, blocked: ["CMAS"] });
	const weeklyTest = make({ eventCode: "RWT" });
	const weaTest = make({ wea: { short: "This is a test", long: "", shortEs: "", longEs: "" }, weaHandling: "WEA Test" });
	const simulated = make({ id: "SIMULATED-1", eventCode: "RWT" });

	const everything = readFilter({});
	expect([wea, easOnly, blocked, weeklyTest, weaTest].every((m) => matchesFilter(m, everything))).toBe(true);

	// Wireless only: the alert needs wireless text and must not have had that channel blocked.
	const weaOnly = readFilter({ weaOnly: true });
	expect([wea, easOnly, blocked, weeklyTest, weaTest].map((m) => matchesFilter(m, weaOnly))).toEqual([true, false, false, false, true]);

	const noTests = readFilter({ hideTests: true });
	expect([wea, easOnly, blocked, weeklyTest, weaTest].map((m) => matchesFilter(m, noTests))).toEqual([true, true, true, false, false]);

	// Both together, and the Test Alert key's alerts always get through.
	const both = readFilter({ weaOnly: true, hideTests: true, states: "ok" });
	expect([wea, weaTest, simulated].map((m) => matchesFilter(m, both))).toEqual([true, false, true]);
	expect(both.states).toEqual(["OK"]);
});
