import { expect, test } from "vitest";

import { parseFeed } from "../src/cap.js";
import { alertRecord, detailsPage } from "../src/details.js";
import { areaPopulation } from "../src/population.js";

const param = (name: string, value: string) => `<parameter><valueName>${name}</valueName><value>${value}</value></parameter>`;

/** One alert shaped like those in the live feed, with every channel field the page uses. */
const XML = `<?xml version="1.0"?><ns1:alerts xmlns:ns1="http://gov.fema.ipaws.services/feed"><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
<identifier>A-1</identifier><sender>eoc@example.org</sender><sent>2026-11-25T12:12:00-06:00</sent><status>Actual</status><msgType>Alert</msgType>
<info><language>en-US</language><category>Safety</category><event>Civil Emergency Message</event><responseType>Monitor</responseType>
<urgency>Immediate</urgency><severity>Extreme</severity><certainty>Observed</certainty>
<eventCode><valueName>SAME</valueName><value>CEM</value></eventCode><expires>2026-11-25T13:12:00-06:00</expires><senderName>Example EOC</senderName>
<headline>Water main break</headline><description>Boil water &lt;/script&gt; before use.</description><instruction>Use bottled water.</instruction><web>https://example.org/water</web>
${param("EAS-ORG", "CIV")}${param("BLOCKCHANNEL", "NWEM")}${param("BLOCKCHANNEL", "EAS")}${param("WEAHandling", "Public Safety")}
${param("CMAMtext", "Boil water notice.")}${param("CMAMlongtext", "Boil water notice for the east side until further notice.")}${param("EAS-STN-ID", "EXEOC")}${param("EASText", "Boil your water.")}
<resource><resourceDesc>EAS Broadcast Content</resourceDesc><mimeType>audio/mp3</mimeType><uri>https://example.org/alert.mp3</uri></resource>
<resource><resourceDesc>Embedded</resourceDesc><mimeType>audio/wav</mimeType><derefUri>QUJD</derefUri></resource>
<area><areaDesc>East side</areaDesc><polygon>44.86,-93.35 44.86,-93.19 44.78,-93.19 44.86,-93.35</polygon><geocode><valueName>SAME</valueName><value>027053</value></geocode></area></info>
<info><language>es-US</language><event>Mensaje</event>${param("CMAMtext", "Hierva el agua.")}${param("CMAMlongtext", "Aviso de hervir el agua.")}</info>
</alert></ns1:alerts>`;

test("the feed's channel fields are kept", () => {
	const [m] = parseFeed(XML);
	expect(m!.wea).toEqual({ short: "Boil water notice.", long: "Boil water notice for the east side until further notice.", shortEs: "Hierva el agua.", longEs: "Aviso de hervir el agua." });
	expect(m!.blocked).toEqual(["NWEM", "EAS"]);
	expect([m!.easText, m!.easOrg, m!.easStation, m!.weaHandling]).toEqual(["Boil your water.", "CIV", "EXEOC", "Public Safety"]);
	expect([m!.severity, m!.urgency, m!.certainty, m!.responseType, m!.web]).toEqual(["Extreme", "Immediate", "Observed", "Monitor", "https://example.org/water"]);
	expect(m!.resources).toEqual([
		{ desc: "EAS Broadcast Content", mime: "audio/mp3", uri: "https://example.org/alert.mp3" },
		{ desc: "Embedded", mime: "audio/wav", uri: "data:audio/wav;base64,QUJD" },
	]);
});

test("the page record carries the sender's boundary and the alert's colour", () => {
	const record = alertRecord(parseFeed(XML)[0]!, () => undefined);
	expect(record.area.source).toBe("sender");
	expect(record.area.rings[0]![0]).toEqual([-93.35, 44.86]);
	expect([record.kind, record.color, record.simulated]).toEqual(["safety", "#2563eb", false]);
});

test("alert text cannot break out of the page's data block", () => {
	const html = detailsPage(parseFeed(XML), "US", new Date("2026-11-25T18:15:00Z"));
	const data = html.slice(html.indexOf('id="data">') + 10);
	const json = data.slice(0, data.indexOf("</script>"));
	expect(JSON.parse(json).alerts[0].description).toBe("Boil water </script> before use.");
	expect(html).toContain("1 active IPAWS alert · US");
});

test("people in the area are counted from census tracts", () => {
	// Named counties and states are exact 2020 Census counts.
	expect(areaPopulation({ fips: ["40109"], states: ["OK"] }, { rings: [], source: "counties" })).toBe(796292);
	expect(areaPopulation({ fips: [], states: ["WY"] }, { rings: [], source: "state" })).toBe(576851);
	// A drawn boundary counts the tracts centred inside it: here, a box around Dallas County.
	const box = areaPopulation({ fips: [], states: [] }, { rings: [[[-97.04, 32.99], [-96.52, 32.99], [-96.52, 32.55], [-97.04, 32.55]]], source: "sender" })!;
	expect(box).toBeGreaterThan(2_300_000);
	expect(box).toBeLessThan(2_900_000);
	expect(alertRecord(parseFeed(XML)[0]!, () => undefined).population).toBeGreaterThan(0);
});

test("a page for every alert marks which belong to the key that was pressed", () => {
	const [a] = parseFeed(XML);
	const b = { ...a!, id: "A-2" };
	const html = detailsPage([b, a!], "OK", null, undefined, null, new Set(["A-2"]));
	const data = html.slice(html.indexOf('id="data">') + 10);
	const page = JSON.parse(data.slice(0, data.indexOf("</script>")));
	expect(page.alerts.map((r: any) => [r.id, r.mine])).toEqual([["A-2", true], ["A-1", false]]);
	expect(page.scope).toBe("OK");
	expect(html).toContain("<h1>2 active IPAWS alerts</h1>");
});
