import { alertKind, KIND_COLORS, type AlertKind, type CapMessage } from "./cap.js";
import { textPath, textWidth, type Weight } from "./font.js";

function esc(value: string): string {
	return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function svg(background: string, body: string): string {
	const doc =
		`<svg xmlns='http://www.w3.org/2000/svg' width='144' height='144' viewBox='0 0 144 144'>` +
		`<rect width='144' height='144' fill='${background}'/>${body}</svg>`;
	return "data:image/svg+xml," + encodeURIComponent(doc);
}

/** One centred line of text, drawn as Tomorrow outlines and shrunk if needed to stay inside the key. */
function line(value: string, y: number, size: number, fill: string, weight: Weight = 700): string {
	const fitted = Math.min(size, (size * 132) / Math.max(textWidth(value, weight, size), 1));
	return `<path d='${textPath(value, weight, fitted, 72, y)}' fill='${fill}'/>`;
}

/** The key's scope shown under the number: "US", "OK", or "OK +2". */
export function scopeLabel(states: string[]): string {
	if (states.length === 0) return "US";
	return states.length <= 2 ? states.join(" ") : `${states[0]} +${states.length - 1}`;
}

export function countImage(count: number | null, scope: string, stale: boolean): string {
	const quiet = !count;
	const background = stale ? "#3a3a3a" : quiet ? "#12263a" : "#b45309";
	return svg(
		background,
		line("IPAWS", 30, 22, "#cbd5e1", 600) +
			line(count === null ? "–" : String(count), 98, 72, "#ffffff") +
			line(stale ? "NO DATA" : scope, 132, 22, stale ? "#fca5a5" : "#cbd5e1", 600),
	);
}

/** One frame of the new-alert flash; `inverted` alternates to make it blink. */
export function flashImage(code: string, state: string, inverted: boolean, kind: AlertKind = "threat"): string {
	const color = KIND_COLORS[kind];
	const [background, ink] = inverted ? ["#ffffff", color] : [color, "#ffffff"];
	return svg(
		background,
		line("NEW", 28, 22, ink, 600) + (state ? line(code, 82, 56, ink) + line(state, 128, 44, ink) : line(code, 100, 60, ink)),
	);
}

export function ageLabel(sent: Date, now: Date): string {
	const minutes = Math.max(0, Math.floor((now.getTime() - sent.getTime()) / 60_000));
	if (minutes < 60) return `${minutes}m ago`;
	if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h ago`;
	return `${Math.floor(minutes / 1440)}d ago`;
}

export function latestImage(alert: CapMessage | null, state: string, now: Date, stale: boolean): string {
	if (stale) return svg("#3a3a3a", line("LATEST", 30, 22, "#cbd5e1", 600) + line("NO DATA", 88, 26, "#fca5a5", 600));
	if (!alert) return svg("#12263a", line("LATEST", 30, 22, "#cbd5e1", 600) + line("none", 90, 34, "#94a3b8", 600));
	return svg(
		KIND_COLORS[alertKind(alert)],
		line(alert.eventCode, 58, 52, "#ffffff") +
			line(state || "—", 100, 36, "#ffffff") +
			line(ageLabel(alert.sent, now), 132, 22, "#ffffff", 600),
	);
}

export function backImage(): string {
	return svg("#09121e", "<path d='M84 36 L48 66 L84 96 Z' fill='#cbd5e1'/>" + line("BACK", 128, 26, "#cbd5e1", 600));
}

/** The corner key on the map page: radar frame time, and how many alerts are on and off the map. */
export function mapInfoImage(radarTime: Date | null, onMap: number, offMap: string[], stale: boolean): string {
	const time = radarTime ? radarTime.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "no radar";
	const alerts = stale ? "NO DATA" : `${onMap} alert${onMap === 1 ? "" : "s"}`;
	return svg(
		"#09121e",
		line("RADAR", 26, 20, "#94a3b8", 600) +
			line(time, 60, 30, radarTime ? "#ffffff" : "#fca5a5") +
			line(alerts, 96, 24, stale ? "#fca5a5" : onMap ? "#fdba74" : "#cbd5e1", 600) +
			(offMap.length ? line("+ " + offMap.join(" "), 130, 22, "#fca5a5", 600) : ""),
	);
}

/** The Test Alert key: "TEST" over the kind of simulated alert the next press will issue, in that kind's colour. */
export function testKeyImage(label: string, color: string): string {
	const words = label.split(" ");
	const names = words.length === 1 ? line(words[0]!, 96, 34, "#ffffff") : line(words[0]!, 82, 30, "#ffffff") + line(words.slice(1).join(" "), 118, 30, "#ffffff");
	return svg(color, line("TEST", 40, 34, "#ffffff") + `<rect x='16' y='50' width='112' height='3' fill='#ffffff' opacity='.6'/>` + names);
}
