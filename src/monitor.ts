import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { CAP_DEFAULTS, isRealAlert, parseFeed, type CapMessage } from "./cap.js";

const FEED = "https://apps.fema.gov/IPAWSOPEN_EAS_SERVICE/rest/public/recent/";
/**
 * How often the feed is checked. FEMA's fact sheet for the feed gives no number, only that users
 * "cannot stress IPAWS servers with excessive requests"; raise this if FEMA starts refusing requests.
 */
const POLL_MS = 15_000;
/** The count is marked out of date once the feed has gone this long without a good answer. */
const STALE_MS = 2 * 60_000;
/** How far back to ask for; the feed only returns alerts that have not yet expired. */
const LOOKBACK_MS = 14 * 24 * 3600_000;
/** Messages are dropped from the local log this long after they were sent. */
const RETAIN_MS = 30 * 24 * 3600_000;
/** Only alerts sent this recently flash, so starting up never flashes hours-old alerts. */
const FLASH_WINDOW_MS = 30 * 60_000;

/** Identifier prefix of alerts made by the Test Alert key. They are never written to the log. */
export { SIMULATED_PREFIX } from "./cap.js";
import { SIMULATED_PREFIX } from "./cap.js";

export interface MonitorUpdate {
	/** Recently issued alerts first seen in this poll. */
	newAlerts: CapMessage[];
}

type Listener = (update: MonitorUpdate) => void;

/**
 * Polls the IPAWS feed once for every key and keeps its own log of every message seen.
 * The feed drops messages long before they expire, so the log, not the feed, is the record of
 * what is active. It is saved to disk so it survives restarts of Stream Deck.
 */
export class Monitor {
	readonly messages = new Map<string, CapMessage>();
	/** When the feed last answered successfully. */
	lastSuccess: Date | null = null;
	/** The most recent failure, cleared by the next success. */
	lastError: string | null = null;

	private listeners = new Set<Listener>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private polling = false;
	private log: (message: string) => void;
	private storePath: string | null;

	constructor(log: (message: string) => void = () => {}, storePath: string | null = null) {
		this.log = log;
		this.storePath = storePath;
		this.load();
	}

	private load(): void {
		if (!this.storePath) return;
		try {
			const saved: any[] = JSON.parse(readFileSync(this.storePath, "utf8"));
			for (const m of saved) {
				// Entries saved by an earlier version lack the fields added since.
				this.messages.set(m.id, { ...CAP_DEFAULTS, ...m, sent: new Date(m.sent), expires: m.expires ? new Date(m.expires) : null });
			}
		} catch (error: any) {
			if (error?.code !== "ENOENT") this.log(`Could not read the alert log, starting empty: ${error}`);
		}
	}

	private save(): void {
		if (!this.storePath) return;
		try {
			mkdirSync(dirname(this.storePath), { recursive: true });
			const real = [...this.messages.values()].filter((m) => !m.id.startsWith(SIMULATED_PREFIX));
			writeFileSync(this.storePath, JSON.stringify(real));
		} catch (error) {
			this.log(`Could not save the alert log: ${error}`);
		}
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		if (!this.timer) {
			this.timer = setInterval(() => void this.poll(), POLL_MS);
			void this.poll();
		}
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0 && this.timer) {
				clearInterval(this.timer);
				this.timer = null;
			}
		};
	}

	/** Adds a simulated alert and tells every key about it, as if it had just arrived in the feed. */
	inject(message: CapMessage): void {
		this.messages.set(message.id, message);
		this.notify({ newAlerts: [message] });
	}

	/** Adds a feed document to the log and returns the recently issued alerts not seen before. */
	ingest(xml: string, now = new Date()): CapMessage[] {
		const fresh: CapMessage[] = [];
		let changed = false;
		for (const message of parseFeed(xml)) {
			if (this.messages.has(message.id)) continue;
			this.messages.set(message.id, message);
			changed = true;
			const recent = now.getTime() - message.sent.getTime() <= FLASH_WINDOW_MS;
			if (recent && message.msgType === "Alert" && isRealAlert(message)) fresh.push(message);
		}
		for (const [id, message] of this.messages) {
			if (now.getTime() - message.sent.getTime() > RETAIN_MS) {
				this.messages.delete(id);
				changed = true;
			}
		}
		if (changed) this.save();
		return fresh;
	}

	async poll(): Promise<void> {
		// A slow answer can outlast the gap between polls; never run two requests at once.
		if (this.polling) return;
		this.polling = true;
		let newAlerts: CapMessage[] = [];
		try {
			const since = new Date(Date.now() - LOOKBACK_MS).toISOString().replace(/\.\d+Z$/, "Z");
			const response = await fetch(FEED + since, { signal: AbortSignal.timeout(45_000) });
			if (!response.ok) throw new Error(`FEMA feed returned HTTP ${response.status}`);
			newAlerts = this.ingest(await response.text());
			this.lastSuccess = new Date();
			this.lastError = null;
		} catch (error) {
			this.lastError = error instanceof Error ? error.message : String(error);
			this.log(`Poll failed: ${this.lastError}`);
		} finally {
			this.polling = false;
		}
		this.notify({ newAlerts });
	}

	/** Tells every listener. One listener failing must not stop the others, or take the plugin down. */
	private notify(update: MonitorUpdate): void {
		for (const listener of this.listeners) {
			try {
				listener(update);
			} catch (error) {
				this.log(`A listener failed: ${error}`);
			}
		}
	}

	/** True when the count on screen can no longer be trusted: no good answer for two minutes. */
	get stale(): boolean {
		return this.lastError !== null && (!this.lastSuccess || Date.now() - this.lastSuccess.getTime() > STALE_MS);
	}
}
