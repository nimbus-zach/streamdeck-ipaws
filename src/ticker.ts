import { alertKind, KIND_COLORS, stateLabel, type CapMessage } from "./cap.js";
import { textPath, textWidth, type Weight } from "./font.js";
import { ageLabel } from "./render.js";

/**
 * The alert ticker for the touch strip of a Stream Deck +. Each dial owns one segment of the strip,
 * so the ticker is laid out once as a long band and every dial is handed the part of the band that
 * is passing its segment.
 */

/** The size of one dial's segment of the touch strip. */
export const SEGMENT = 200;
export const HEIGHT = 100;

const BACKGROUND = "#09121e";
/** Baseline shared by all text on the band. */
const BASELINE = 61;
/** An alert sent this recently carries a NEW tag. */
const NEW_MS = 10 * 60_000;
/** Space after each alert before the next one starts. */
const ITEM_GAP = 90;

/** Something drawn on the band, at band coordinates, with the stretch of the band it covers. */
interface Piece {
	x: number;
	w: number;
	svg: string;
}

/** Collapses whitespace and cuts long text at a word, so one alert cannot hold the strip for minutes. */
export function shorten(value: string, max: number): string {
	const text = value.replace(/\s+/g, " ").trim();
	if (text.length <= max) return text;
	const cut = text.slice(0, max + 1);
	return cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 15)).replace(/[\s,;:.-]+$/, "") + "...";
}

class Layout {
	x = 0;
	readonly pieces: Piece[] = [];

	/** Text, one piece per word, so a segment is only sent the words that are on it. */
	text(value: string, size: number, fill: string, weight: Weight = 700): void {
		const space = textWidth("n n", weight, size) - textWidth("nn", weight, size);
		for (const word of value.split(" ").filter(Boolean)) {
			const w = textWidth(word, weight, size);
			this.pieces.push({ x: this.x, w, svg: `<path d='${textPath(word, weight, size, this.x + w / 2, BASELINE)}' fill='${fill}'/>` });
			this.x += w + space;
		}
		this.x -= space;
	}

	/** A filled box with a short label in it. */
	chip(label: string, background: string, ink: string): void {
		const w = Math.ceil(textWidth(label, 700, 44)) + 28;
		this.pieces.push({
			x: this.x,
			w,
			svg: `<rect x='${this.x}' y='14' width='${w}' height='62' rx='6' fill='${background}'/><path d='${textPath(label, 700, 44, this.x + w / 2, BASELINE)}' fill='${ink}'/>`,
		});
		this.x += w;
	}

	dot(): void {
		this.x += 24;
		this.pieces.push({ x: this.x - 6, w: 12, svg: `<circle cx='${this.x}' cy='45' r='6' fill='#64748b'/>` });
		this.x += 24;
	}
}

/** The band of alerts that scrolls along the strip, or a fixed message when there is nothing to scroll. */
export class TickerBand {
	private constructor(
		/** Length of the band in pixels. A scrolling band repeats after this distance. */
		readonly width: number,
		readonly scrolls: boolean,
		private readonly pieces: Piece[],
		private readonly spans: { from: number; to: number; id: string }[],
	) {}

	/** One line per alert, newest first: code, event, area, the sender's short message, and age. */
	static ofAlerts(alerts: CapMessage[], now: Date): TickerBand {
		const layout = new Layout();
		const spans: { from: number; to: number; id: string }[] = [];
		for (const alert of alerts) {
			const from = layout.x;
			const color = KIND_COLORS[alertKind(alert)];
			if (now.getTime() - alert.sent.getTime() < NEW_MS) {
				layout.chip("NEW", "#ffffff", color);
				layout.x += 10;
			}
			layout.chip(alert.eventCode, color, "#ffffff");
			layout.x += 20;
			layout.text(shorten(alert.event, 48).toUpperCase(), 46, "#ffffff");
			const area = shorten(alert.areaDesc, 70) || stateLabel(alert);
			if (area) {
				layout.dot();
				layout.text(area, 38, "#cbd5e1", 600);
			}
			const message = shorten(alert.wea.short || alert.headline, 140);
			if (message && message.toLowerCase() !== alert.event.toLowerCase()) {
				layout.dot();
				layout.text(message, 38, "#ffffff", 600);
			}
			layout.dot();
			layout.text(ageLabel(alert.sent, now), 38, "#94a3b8", 600);
			const to = Math.ceil(layout.x);
			// A bar in the alert's colour runs under all of it, so the colour shows after the code has scrolled off.
			layout.pieces.push({ x: from, w: to - from, svg: `<rect x='${from}' y='92' width='${to - from}' height='8' fill='${color}'/>` });
			spans.push({ from, to, id: alert.id });
			layout.x = to + ITEM_GAP;
		}
		return new TickerBand(Math.max(Math.ceil(layout.x), 1), alerts.length > 0, layout.pieces, spans);
	}

	/** A message that sits still, centred on a strip `stripWidth` wide and shrunk to fit it. */
	static ofMessage(message: string, fill: string, stripWidth: number): TickerBand {
		const size = Math.min(40, (40 * (stripWidth - 40)) / Math.max(textWidth(message, 600, 40), 1));
		const w = textWidth(message, 600, size);
		const x = (stripWidth - w) / 2;
		// One piece per segment it crosses would save little; the whole message is short.
		const piece = { x, w, svg: `<path d='${textPath(message, 600, size, stripWidth / 2, 45 + size * 0.36)}' fill='${fill}'/>` };
		return new TickerBand(stripWidth, false, [piece], []);
	}

	/**
	 * The image for one dial's segment, whose left edge is `offset` pixels along the band. With
	 * `paused`, a pause mark is drawn in the corner.
	 */
	slice(offset: number, paused = false): string {
		const o = this.scrolls ? ((Math.round(offset) % this.width) + this.width) % this.width : Math.round(offset);
		let body = "";
		// A scrolling band repeats, so a segment near its end also shows the start of the next round.
		const rounds = this.scrolls ? Math.floor((o + SEGMENT - 1) / this.width) : 0;
		for (let k = 0; k <= rounds; k++) {
			const shift = k * this.width - o;
			const seen = this.pieces.filter((p) => p.x + shift < SEGMENT && p.x + p.w + shift > 0);
			if (seen.length > 0) body += `<g transform='translate(${shift} 0)'>${seen.map((p) => p.svg).join("")}</g>`;
		}
		if (paused) body += `<rect x='8' y='4' width='4' height='10' fill='#fbbf24'/><rect x='15' y='4' width='4' height='10' fill='#fbbf24'/>`;
		const doc =
			`<svg xmlns='http://www.w3.org/2000/svg' width='${SEGMENT}' height='${HEIGHT}' viewBox='0 0 ${SEGMENT} ${HEIGHT}'>` +
			`<rect width='${SEGMENT}' height='${HEIGHT}' fill='${BACKGROUND}'/>${body}</svg>`;
		return "data:image/svg+xml;base64," + Buffer.from(doc).toString("base64");
	}

	/** The id of the alert drawn `x` pixels along the band, or null between alerts. */
	alertAt(x: number): string | null {
		if (!this.scrolls) return null;
		const at = ((x % this.width) + this.width) % this.width;
		return this.spans.find((s) => at >= s.from && at < s.to)?.id ?? null;
	}

	/**
	 * The alert at `x` pixels along the band, or the next one after it, and how far `x` is past that
	 * alert's start (negative in the gap before it). Lets a rebuilt band be lined up with the old one.
	 */
	anchorAt(x: number): { id: string; past: number } | null {
		const first = this.spans[0];
		if (!this.scrolls || !first) return null;
		const at = ((x % this.width) + this.width) % this.width;
		const span = this.spans.find((s) => at < s.to);
		return span ? { id: span.id, past: at - span.from } : { id: first.id, past: at - this.width };
	}

	/** Where along the band an alert starts, or null if it is not on the band. */
	startOf(id: string): number | null {
		return this.spans.find((s) => s.id === id)?.from ?? null;
	}
}
