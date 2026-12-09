// Alert details page. Everything from the feed is untrusted text, so it is only ever set with
// textContent, never as HTML. The phone, TV crawl, Weather Radio script and audio player are
// previews of how each channel carries the alert.
(() => {
	"use strict";
	const page = JSON.parse(document.getElementById("data").textContent);
	const alerts = page.alerts;
	const RADAR = "https://opengeo.ncep.noaa.gov/geoserver/conus/conus_cref_qcd/ows";
	const TRIANGLE = "M12 3 1.5 21h21L12 3zm-1 6h2v6h-2V9zm0 8h2v2h-2v-2z";

	/** h("p", { class: "x" }, "text", child) */
	function h(tag, attrs, ...children) {
		const el = document.createElement(tag);
		for (const [key, value] of Object.entries(attrs || {})) {
			if (value === false || value == null) continue;
			if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
			else el.setAttribute(key, value === true ? "" : value);
		}
		for (const child of children.flat()) {
			if (child == null || child === false) continue;
			el.append(child.nodeType ? child : document.createTextNode(String(child)));
		}
		return el;
	}

	function icon(path, size) {
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("viewBox", "0 0 24 24");
		svg.setAttribute("width", size);
		svg.setAttribute("height", size);
		svg.setAttribute("aria-hidden", "true");
		const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
		p.setAttribute("d", path);
		p.setAttribute("fill", "currentColor");
		svg.append(p);
		return svg;
	}

	const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "not given");
	function ago(iso) {
		const minutes = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
		if (minutes < 1) return "now";
		if (minutes < 60) return minutes + "m ago";
		if (minutes < 2880) return Math.floor(minutes / 60) + "h ago";
		return Math.floor(minutes / 1440) + "d ago";
	}

	// ---- What each channel would have carried -------------------------------------------------

	const WEA_TITLES = { threat: "Emergency Alert", safety: "Public Safety Alert", amber: "AMBER Alert", test: "State/Local Test", national: "National Alert" };
	const ORIGINATORS = { CIV: "A Civil Authority", WXR: "The National Weather Service", EAS: "A broadcast station or cable system", PEP: "A Primary Entry Point system" };
	const EVENT_ACTIONS = {
		EVI: "an Immediate Evacuation", FRW: "a Fire Warning", FFW: "a Flash Flood Warning", FLW: "a Flood Warning",
		SVR: "a Severe Thunderstorm Warning", TOR: "a Tornado Warning", TSW: "a Tsunami Warning", CDW: "a Civil Danger Warning",
		CEM: "a Civil Emergency Message", LAE: "a Local Area Emergency", BLU: "a Blue Alert", CAE: "a Child Abduction Emergency",
		LEW: "a Law Enforcement Warning", ADR: "an Administrative Message", SPW: "a Shelter in Place Warning", HMW: "a Hazardous Materials Warning",
		RWT: "a Required Weekly Test", RMT: "a Required Monthly Test", NPT: "a National Periodic Test", EAN: "an Emergency Action Notification",
		DMO: "a Practice/Demo Warning", TOE: "a 911 Telephone Outage Emergency", NUW: "a Nuclear Power Plant Warning", RHW: "a Radiological Hazard Warning",
	};

	function eventAction(a) {
		if (EVENT_ACTIONS[a.code]) return EVENT_ACTIONS[a.code];
		const name = (a.event || "Emergency Alert").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
		return (/^[aeiou]/i.test(name) ? "an " : "a ") + name;
	}

	/** The sender's own name, unless it only gave a number. */
	function senderName(a) {
		if (a.sender && !/^\d+$/.test(a.sender)) return a.sender;
		return a.easStation || a.senderId || "Local Emergency Management";
	}

	/** The EAS scroll: who issued what, for where, until when, then the message. */
	function crawlText(a) {
		let text = `${ORIGINATORS[a.easOrg] || ORIGINATORS.CIV} has issued ${eventAction(a)} for the following areas: ${a.areaDesc || "the affected area"}`;
		if (a.expires) text += `; until ${new Date(a.expires).toLocaleString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, month: "short", day: "numeric" })}`;
		const body = a.easText || [a.description, a.instruction].filter(Boolean).join(" ");
		text += `. ${body}`.trimEnd();
		if (!/[.!?]$/.test(text)) text += ".";
		return (text + ` Message from ${a.easStation || "IPAWSCAP"}.`).toUpperCase();
	}

	/** The Weather Radio script: the headline between pauses, then the message with a pause after each sentence. */
	function nwrScript(a) {
		const parts = [];
		if (a.headline) parts.push(`...${a.headline.toUpperCase()}...`);
		if (a.description) parts.push(a.description.replace(/\. /g, "... "));
		if (a.instruction) parts.push(a.instruction);
		return parts.join("\n\n");
	}

	/** The channels the page can preview, and why this alert did not go out on one (empty when it did). */
	function channels(a) {
		const blocked = (name) => a.blocked.includes(name);
		const hasWea = !!(a.wea.short || a.wea.long);
		return [
			{ key: "wea", name: "Wireless Emergency Alerts", build: weaSection, why: blocked("CMAS") ? "blocked by the sender" : hasWea ? "" : "no wireless alert text" },
			{ key: "eas", name: "Emergency Alert System", build: easSection, why: blocked("EAS") ? "blocked by the sender" : "" },
			{ key: "nwr", name: "NOAA Weather Radio", build: nwrSection, why: blocked("NWEM") ? "blocked by the sender" : "" },
		];
	}

	/** About how many people, to two figures: the estimate is not good for more. */
	function people(n) {
		if (n == null) return null;
		if (n === 0) return "Too few to estimate";
		if (n >= 1e6) return `About ${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "")} million`;
		const step = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1);
		return `About ${(Math.round(n / step) * step).toLocaleString("en-US")}`;
	}

	// ---- Sections -----------------------------------------------------------------------------

	function field(label, value, cls) {
		return h("div", { class: "field" }, h("label", {}, label), h("p", { class: value ? cls || "" : "none" }, value || "Not provided"));
	}

	function link(url) {
		return /^https?:\/\//i.test(url) ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, url) : url;
	}

	function messagePanel(a) {
		const images = a.resources.filter((r) => r.mime.startsWith("image/"));
		const others = a.resources.filter((r) => !r.mime.startsWith("image/") && !r.mime.startsWith("audio/"));
		return h(
			"section",
			{ class: "panel" },
			h("h6", {}, "Message"),
			field("Headline", a.headline, "headline"),
			field("Description", a.description),
			field("Instructions", a.instruction),
			field("Area", a.areaDesc),
			a.web && h("div", { class: "field" }, h("label", {}, "More information"), h("p", {}, link(a.web))),
			a.contact && field("Contact", a.contact),
			(images.length > 0 || others.length > 0) &&
				h(
					"div",
					{ class: "field attachments" },
					h("label", {}, "Attachments"),
					images.map((r) => h("img", { src: r.uri, alt: r.desc || "Image attached to the alert", loading: "lazy" })),
					others.map((r) => h("p", {}, r.desc ? r.desc + ": " : "", r.uri.startsWith("data:") ? `embedded ${r.mime || "file"}` : link(r.uri))),
				),
		);
	}

	// The phone is drawn on a canvas, not built from page elements, so that what is on screen is
	// exactly what "Save as PNG" writes. Sizes are in the phone's own points; the canvas holds three
	// pixels to the point so the saved image is sharp.
	const PHONE = { width: 308, height: 624, scale: 3 };
	const PHONE_FONT = '-apple-system, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

	/** Breaks text into lines no wider than `width`, splitting a word only when it cannot fit on a line by itself. */
	function wrapText(ctx, text, width) {
		const lines = [];
		for (const paragraph of text.split(/\n/)) {
			let line = "";
			for (let word of paragraph.split(/\s+/).filter(Boolean)) {
				while (ctx.measureText(word).width > width) {
					let cut = word.length - 1;
					while (cut > 1 && ctx.measureText((line ? line + " " : "") + word.slice(0, cut)).width > width) cut--;
					lines.push((line ? line + " " : "") + word.slice(0, cut));
					line = "";
					word = word.slice(cut);
				}
				if (line && ctx.measureText(line + " " + word).width > width) {
					lines.push(line);
					line = word;
				} else line = line ? line + " " + word : word;
			}
			lines.push(line);
		}
		return lines;
	}

	function drawPhone(canvas, a, title, body) {
		const ctx = canvas.getContext("2d");
		canvas.width = PHONE.width * PHONE.scale;
		canvas.height = PHONE.height * PHONE.scale;
		ctx.scale(PHONE.scale, PHONE.scale);
		const box = (x, y, w, h, r, fill) => {
			ctx.beginPath();
			ctx.roundRect(x, y, w, h, r);
			ctx.fillStyle = fill;
			ctx.fill();
		};
		const text = (value, x, y, font, fill, align = "left") => {
			ctx.font = font;
			ctx.fillStyle = fill;
			ctx.textAlign = align;
			ctx.fillText(value, x, y);
		};
		// The clock and date a phone in the alert's own area would show, not this computer's.
		const sent = new Date(a.sent);
		const zone = a.timeZone ? { timeZone: a.timeZone } : {};
		const clock = sent.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", ...zone }).replace(/\s?[AP]M$/i, "");

		// Body: side buttons, a metal frame, the black border round the glass.
		const metal = ctx.createLinearGradient(0, 0, PHONE.width, 0);
		metal.addColorStop(0, "#5a5d63");
		metal.addColorStop(0.08, "#2c2e33");
		metal.addColorStop(0.92, "#2c2e33");
		metal.addColorStop(1, "#5a5d63");
		for (const [x, y, h] of [[0, 118, 22], [0, 160, 42], [0, 212, 42], [PHONE.width - 4, 178, 66]]) box(x, y, 4, h, 1.5, "#3b3d42");
		box(3, 0, 302, PHONE.height, 50, metal);
		box(6, 3, 296, PHONE.height - 6, 47, "#000");
		const screen = { x: 13, y: 10, w: 282, h: PHONE.height - 20 };

		ctx.save();
		ctx.beginPath();
		ctx.roundRect(screen.x, screen.y, screen.w, screen.h, 40);
		ctx.clip();
		// Lock screen wallpaper, in dark blues, with a soft glow in the alert's colour.
		const wall = ctx.createLinearGradient(screen.x, screen.y, screen.x + screen.w, screen.y + screen.h);
		wall.addColorStop(0, "#1e3a5f");
		wall.addColorStop(1, "#0d1f2d");
		ctx.fillStyle = wall;
		ctx.fillRect(screen.x, screen.y, screen.w, screen.h);
		const glow = ctx.createRadialGradient(PHONE.width / 2, 470, 10, PHONE.width / 2, 470, 260);
		glow.addColorStop(0, a.color + "55");
		glow.addColorStop(1, a.color + "00");
		ctx.fillStyle = glow;
		ctx.fillRect(screen.x, screen.y, screen.w, screen.h);

		// Status bar: clock, camera cut-out, signal, wifi and battery.
		const mid = PHONE.width / 2;
		text(clock, 50, 37, `600 15px ${PHONE_FONT}`, "#fff", "center");
		box(mid - 44, 20, 88, 26, 13, "#000");
		for (let i = 0; i < 4; i++) box(222 + i * 5, 35 - (4 + i * 2.2), 3.4, 4 + i * 2.2, 1, "#fff");
		ctx.strokeStyle = "#fff";
		ctx.lineWidth = 2;
		ctx.lineCap = "round";
		for (const r of [4, 8, 12]) {
			ctx.beginPath();
			ctx.arc(253, 35.5, r, Math.PI * 1.25, Math.PI * 1.75);
			ctx.stroke();
		}
		box(252, 34, 2, 2, 1, "#fff");
		ctx.lineWidth = 1;
		ctx.globalAlpha = 0.45;
		ctx.beginPath();
		ctx.roundRect(264.5, 25.5, 22, 11, 3.5);
		ctx.stroke();
		box(287.5, 29, 1.6, 4, 0.8, "#fff");
		ctx.globalAlpha = 1;
		box(266, 27, 15, 8, 2, "#fff");

		// Lock, date and the large clock.
		ctx.lineWidth = 1.8;
		ctx.beginPath();
		ctx.arc(mid, 71, 4.2, Math.PI, 0);
		ctx.lineTo(mid + 4.2, 74);
		ctx.moveTo(mid - 4.2, 71);
		ctx.lineTo(mid - 4.2, 74);
		ctx.stroke();
		box(mid - 6.5, 74, 13, 10, 2.5, "#fff");
		text(sent.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", ...zone }), mid, 110, `600 16px ${PHONE_FONT}`, "rgba(255,255,255,.9)", "center");
		text(clock, mid, 178, `600 70px ${PHONE_FONT}`, "#fff", "center");

		// The alert, as a lock screen notification. The type shrinks a little if a long message would not fit.
		const card = { x: screen.x + 9, w: screen.w - 18, pad: 12, icon: 34 };
		const column = card.w - card.pad * 2 - card.icon - 10;
		let size = 13.5;
		let lines;
		do {
			ctx.font = `400 ${size}px ${PHONE_FONT}`;
			lines = wrapText(ctx, body, column);
			size -= 0.5;
		} while (lines.length * (size + 0.5) * 1.32 > 300 && size > 9);
		size += 0.5;
		const leading = size * 1.32;
		card.h = card.pad * 2 + 18 + lines.length * leading + 2;
		card.y = Math.max(200, Math.min(214, 548 - card.h));
		ctx.shadowColor = "rgba(0,0,0,.35)";
		ctx.shadowBlur = 18;
		ctx.shadowOffsetY = 6;
		box(card.x, card.y, card.w, card.h, 22, "rgba(44,44,46,.92)");
		ctx.shadowColor = "transparent";
		box(card.x + card.pad, card.y + card.pad, card.icon, card.icon, 8, "#8e8e93");
		ctx.save();
		ctx.translate(card.x + card.pad + 5, card.y + card.pad + 4);
		ctx.fillStyle = "#fff";
		ctx.fill(new Path2D(TRIANGLE));
		ctx.restore();
		const left = card.x + card.pad + card.icon + 10;
		text(ago(a.sent), card.x + card.w - card.pad, card.y + card.pad + 12, `400 12px ${PHONE_FONT}`, "rgba(255,255,255,.55)", "right");
		text(title, left, card.y + card.pad + 12, `600 13.5px ${PHONE_FONT}`, "#fff");
		lines.forEach((line, i) => text(line, left, card.y + card.pad + 18 + (i + 1) * leading - 3, `400 ${size}px ${PHONE_FONT}`, "rgba(255,255,255,.95)"));

		// Torch and camera buttons, and the home bar.
		for (const x of [screen.x + 46, screen.x + screen.w - 46]) {
			ctx.beginPath();
			ctx.arc(x, 566, 21, 0, Math.PI * 2);
			ctx.fillStyle = "rgba(20,20,22,.5)";
			ctx.fill();
		}
		box(screen.x + 42, 556, 8, 5, 1.5, "#fff");
		box(screen.x + 43.5, 562, 5, 13, 1.5, "#fff");
		box(screen.x + screen.w - 56, 559, 20, 14, 3.5, "#fff");
		ctx.beginPath();
		ctx.arc(screen.x + screen.w - 46, 566, 4, 0, Math.PI * 2);
		ctx.fillStyle = "rgba(20,20,22,.8)";
		ctx.fill();
		box(mid - 55, PHONE.height - 20, 110, 4.5, 2.25, "rgba(255,255,255,.85)");
		ctx.restore();
	}

	/** One phone showing a wireless alert, with a button that saves the picture. `file` names the saved image. */
	function phone(a, title, body, caption, file) {
		const canvas = h("canvas", { class: "phone-canvas", role: "img", "aria-label": `Phone lock screen showing ${title}: ${body}` });
		// The canvas has to be drawn with the page's fonts ready, or the first drawing uses a fallback face.
		drawPhone(canvas, a, title, body);
		const save = h("button", { class: "btn" }, "Save as PNG");
		save.addEventListener("click", () =>
			canvas.toBlob((blob) => {
				if (!blob) return (save.textContent = "Could not save");
				const url = URL.createObjectURL(blob);
				h("a", { href: url, download: file }).click();
				setTimeout(() => URL.revokeObjectURL(url), 1000);
			}, "image/png"),
		);
		return h("figure", { class: "phone-wrap" }, canvas, h("figcaption", {}, caption), save);
	}

	function weaSection(a) {
		const hasSpanish = !!(a.wea.shortEs || a.wea.longEs);
		const phones = h("div", { class: "phones" });
		// Saved pictures are named for the alert: its event code and the first of its identifier.
		const stem = `wea-${a.code || "alert"}-${a.id.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 24)}`;
		const buttons = [];
		function show(spanish) {
			const long = spanish ? a.wea.longEs : a.wea.long;
			const short = spanish ? a.wea.shortEs : a.wea.short;
			const title = WEA_TITLES[a.kind] || WEA_TITLES.threat;
			phones.replaceChildren(
				...[
					long && phone(a, title, long, `360-character message · ${long.length} characters`, `${stem}-360${spanish ? "-es" : ""}.png`),
					short && phone(a, title, short, `90-character message · ${short.length} characters`, `${stem}-90${spanish ? "-es" : ""}.png`),
				].filter(Boolean),
			);
			buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(i === (spanish ? 1 : 0))));
		}
		if (hasSpanish) buttons.push(h("button", { onclick: () => show(false) }, "English"), h("button", { onclick: () => show(true) }, "Español"));
		show(false);
		return h(
			"div",
			{},
			h("div", { class: "section-head" }, h("p", { class: "section-note" }, `How phones in the area show it${a.weaHandling ? " · sent as " + a.weaHandling : ""}.`), hasSpanish && h("div", { class: "lang" }, buttons)),
			phones,
		);
	}

	const time = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "--:--");

	function audioPlayer(resource) {
		const audio = h("audio", { src: resource.uri, preload: "metadata" });
		const bar = h("div", { class: "audio-progress-bar" });
		const seek = h("input", { type: "range", class: "audio-seek", min: 0, max: 100, value: 0, "aria-label": "Seek" });
		const clock = h("span", { class: "audio-time" }, "0:00 / --:--");
		const button = h("button", { class: "audio-play-btn", "aria-label": "Play" }, icon("M8 5v14l11-7z", 20));
		const status = h("p", { class: "audio-status" });
		const update = () => {
			const done = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
			bar.style.width = done + "%";
			seek.value = done;
			clock.textContent = `${time(audio.currentTime)} / ${time(audio.duration)}`;
		};
		const setIcon = () => {
			button.replaceChildren(icon(audio.paused ? "M8 5v14l11-7z" : "M6 5h4v14H6zm8 0h4v14h-4z", 20));
			button.setAttribute("aria-label", audio.paused ? "Play" : "Pause");
		};
		button.addEventListener("click", () => (audio.paused ? audio.play().catch(() => (status.textContent = "This audio could not be played.")) : audio.pause()));
		seek.addEventListener("input", () => audio.duration && (audio.currentTime = (seek.value / 100) * audio.duration));
		for (const event of ["timeupdate", "loadedmetadata", "ended"]) audio.addEventListener(event, update);
		for (const event of ["play", "pause", "ended"]) audio.addEventListener(event, setIcon);
		audio.addEventListener("error", () => (status.textContent = "This audio could not be loaded."));
		return h(
			"div",
			{},
			h("p", { class: "audio-name" }, resource.desc || "Audio attached to the alert", resource.mime ? ` · ${resource.mime}` : ""),
			h("div", { class: "audio-player" }, button, h("div", { class: "audio-progress" }, bar, seek), clock),
			status,
			audio,
		);
	}

	/** A button that reads text in the browser's own voice, for alerts that came with no recording. */
	function speakButton(text) {
		if (!("speechSynthesis" in window)) return null;
		const button = h("button", { class: "btn" }, "Read aloud (computer voice)");
		button.addEventListener("click", () => {
			if (speechSynthesis.speaking) return speechSynthesis.cancel();
			const utterance = new SpeechSynthesisUtterance(text);
			utterance.rate = 0.95;
			utterance.onend = utterance.onerror = () => (button.textContent = "Read aloud (computer voice)");
			button.textContent = "Stop";
			speechSynthesis.speak(utterance);
		});
		return button;
	}

	/** A readable crawl: about 12 characters a second, counting the empty lead-in across the screen. */
	const crawlSeconds = (text) => Math.max(30, Math.ceil((text.length + 60) / 12)) + "s";

	function easSection(a) {
		const text = crawlText(a);
		const crawl = h("div", { class: "tv-crawl-text" }, text);
		crawl.style.animationDuration = crawlSeconds(text);
		const restart = () => {
			crawl.style.animation = "none";
			void crawl.offsetHeight;
			crawl.style.animation = "";
			crawl.style.animationDuration = crawlSeconds(text);
		};
		const audio = a.resources.filter((r) => r.mime.startsWith("audio/"));
		const spoken = a.easText || [a.description, a.instruction].filter(Boolean).join(" ");
		return h(
			"div",
			{},
			h("p", { class: "section-note" }, "How radio and TV stations that relay it would carry it."),
			h(
				"div",
				{ class: "eas-grid" },
				h(
					"div",
					{},
					h(
						"div",
						{ class: "tv-frame" },
						h(
							"div",
							{ class: "tv-screen" },
							h("div", { class: "tv-content" }, h("div", { class: "tv-static-overlay" }), h("div", { class: "tv-station-bug" }, "LOCAL NEWS")),
							h("div", { class: "tv-crawl-bar" }, h("div", { class: "tv-crawl-label" }, icon(TRIANGLE, 16), "ALERT"), h("div", { class: "tv-crawl-track" }, crawl)),
						),
						h("div", { class: "tv-bezel-bottom" }, h("div", { class: "tv-brand" }, "EAS")),
					),
					h("div", { class: "under" }, h("button", { class: "btn", onclick: restart }, "Restart crawl"), h("span", {}, `${text.length} characters · ${a.easText ? "sender's EAS text" : "from description and instructions"}`)),
					h("details", { class: "crawl-full" }, h("summary", {}, "Read the full crawl text"), h("p", {}, text)),
				),
				h(
					"div",
					{},
					h("h6", {}, "Audio"),
					audio.length > 0 ? audio.map(audioPlayer) : [h("p", { class: "section-note" }, "No audio was attached to this alert. Stations would have read the text with their own equipment."), spoken && speakButton(spoken)],
				),
			),
		);
	}

	function nwrSection(a) {
		const script = nwrScript(a);
		const intro = `The following message is transmitted at the request of ${senderName(a)}...`;
		return h(
			"div",
			{},
			h("p", { class: "section-note" }, "The feed does not say whether a Weather Radio transmitter aired this; this is the script it would read."),
			h("div", { class: "nwr-preview-box" }, h("p", { class: "nwr-intro" }, intro), h("div", { class: "nwr-formatted-text" }, script || "...No message text was provided...")),
			script && h("div", { class: "under" }, speakButton(`${intro} ${script.replace(/\.\.\./g, ". ")}`), h("span", {}, "Computer voice, not the Weather Radio voice")),
		);
	}

	// ---- Channel tabs -------------------------------------------------------------------------

	/** The tab last chosen, kept when moving between alerts. */
	let chosenTab = "wea";

	/** A tab for every channel. Those the alert did not go out on are crossed out and cannot be opened; the reasons are listed underneath. */
	function channelTabs(a) {
		const all = channels(a);
		const missed = all.filter((c) => c.why);
		const note = missed.length > 0 && h("p", { class: "not-sent" }, "Not sent on: ", missed.map((c) => `${c.name} (${c.why})`).join(" · "));
		const panel = h("div", { class: "tabpanel", role: "tabpanel", id: "channel-panel", tabindex: 0 });
		const tabs = all.map((c) =>
			h("button", { role: "tab", id: "tab-" + c.key, "aria-controls": "channel-panel", "aria-selected": "false", disabled: !!c.why, title: c.why ? `Not sent: ${c.why}` : null }, c.why && h("span", { class: "tab-x", "aria-hidden": "true" }, "✕"), c.name, c.why && h("span", { class: "sr-only" }, ` (not sent: ${c.why})`)),
		);
		const open = all.map((c, i) => (c.why ? -1 : i)).filter((i) => i >= 0);
		function show(index, byUser) {
			if ("speechSynthesis" in window) speechSynthesis.cancel();
			// Only a choice the user made is remembered, so an alert without that channel does not change it.
			if (byUser) chosenTab = all[index].key;
			tabs.forEach((tab, i) => {
				tab.setAttribute("aria-selected", String(i === index));
				tab.tabIndex = i === index ? 0 : -1;
			});
			panel.setAttribute("aria-labelledby", tabs[index].id);
			panel.replaceChildren(all[index].build(a));
		}
		tabs.forEach((tab, i) => {
			tab.addEventListener("click", () => show(i, true));
			tab.addEventListener("keydown", (event) => {
				const at = open.indexOf(i);
				const to = { ArrowRight: open[(at + 1) % open.length], ArrowLeft: open[(at + open.length - 1) % open.length], Home: open[0], End: open[open.length - 1] }[event.key];
				if (to === undefined) return;
				event.preventDefault();
				show(to, true);
				tabs[to].focus();
			});
		});
		if (open.length > 0) show(open.includes(all.findIndex((c) => c.key === chosenTab)) ? all.findIndex((c) => c.key === chosenTab) : open[0], false);
		else panel.replaceChildren(h("p", { class: "section-note" }, "This alert was not sent on any of these channels."));
		return h("section", { class: "channel-tabs" }, h("div", { class: "tablist", role: "tablist", "aria-label": "Channels" }, tabs), panel, note);
	}

	// ---- Map ----------------------------------------------------------------------------------

	let map = null;
	let mapReady = false;
	let selected = null;

	function geojson() {
		const features = [];
		for (const a of alerts) {
			const properties = { id: a.id, color: a.color, selected: a.id === selected?.id };
			if (a.area.rings.length > 0) {
				const polygons = a.area.rings.map((ring) => {
					const closed = ring.slice();
					const first = closed[0];
					const last = closed[closed.length - 1];
					if (first && (first[0] !== last[0] || first[1] !== last[1])) closed.push(first);
					return [closed];
				});
				features.push({ type: "Feature", properties, geometry: { type: "MultiPolygon", coordinates: polygons } });
			}
			if (a.area.dots.length > 0) features.push({ type: "Feature", properties, geometry: { type: "MultiPoint", coordinates: a.area.dots } });
		}
		// Draw the chosen alert last so it sits on top.
		features.sort((x, y) => Number(x.properties.selected) - Number(y.properties.selected));
		return { type: "FeatureCollection", features };
	}

	function fit(a, duration = 500) {
		const points = [...a.area.rings.flat(), ...a.area.dots];
		if (!map || points.length === 0) return;
		const lons = points.map((p) => p[0]);
		const lats = points.map((p) => p[1]);
		const bounds = [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]];
		if (a.area.rings.length === 0) map.easeTo({ center: [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2], zoom: 5, duration });
		else map.fitBounds(bounds, { padding: 50, maxZoom: 11, duration });
	}

	function initMap(container) {
		if (!window.maplibregl) {
			container.append(h("div", { class: "map-fallback" }, "The interactive map could not be loaded. It needs an internet connection."));
			return;
		}
		// OpenFreeMap's public dark style: OpenStreetMap data, free to use without a key.
		const style = "https://tiles.openfreemap.org/styles/dark";
		// Drawn at no less than two and a half pixels to the point, so the copy the alert graphic
		// takes of this map is still sharp when stretched to the graphic's larger map.
		map = new maplibregl.Map({ container, attributionControl: { compact: true }, center: [-96, 38.5], zoom: 3, style, pixelRatio: Math.max(window.devicePixelRatio || 1, 2.5) });
		map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
		map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-left");
		map.on("error", (event) => console.warn("Map:", event.error && event.error.message));
		// Each time the map settles, the alert graphic takes a fresh copy of it.
		map.on("idle", snapMap);
		// Go straight to the alert without waiting for every tile to arrive.
		if (selected) fit(selected, 0);
		map.on("style.load", () => {
			// Radar and alert areas go above all the land, water and roads but under the run of
			// names that ends the style, so the names stay readable.
			const layers = map.getStyle().layers;
			let top = layers.length;
			while (top > 0 && layers[top - 1].type === "symbol") top--;
			let names = layers[top]?.id;
			// The style draws its names in dark grey on a near-black map, which cannot be read.
			// Every name is redrawn light, with a dark edge so it also holds up over radar.
			for (const layer of layers) {
				if (layer.type !== "symbol" || !layer.layout || !layer.layout["text-field"]) continue;
				const ink = layer.id.startsWith("water") ? "#8fb4dc" : layer.id.startsWith("place") ? "#e6edf3" : "#aab6c2";
				map.setPaintProperty(layer.id, "text-color", ink);
				map.setPaintProperty(layer.id, "text-halo-color", "rgba(8,12,18,0.9)");
				map.setPaintProperty(layer.id, "text-halo-width", 1.4);
			}
			// The style sets nearly every place name at ten points. Cities and towns are set larger,
			// in order of size, so the places an alert covers can be picked out at a glance.
			const placeSizes = { place_city_large: 18, place_city: 15, place_town: 13, place_state: 13, place_village: 11.5, place_suburb: 11.5, place_other: 11 };
			for (const [id, size] of Object.entries(placeSizes)) {
				if (!map.getLayer(id)) continue;
				map.setLayoutProperty(id, "text-size", size);
				if (size >= 15) map.setLayoutProperty(id, "text-font", ["Noto Sans Bold"]);
			}
			// Route numbers go in highway shields, drawn here so they are sharp at any screen density:
			// the red, white and blue Interstate shield, the white US highway shield, and a white
			// oval for state routes. Each comes in a width for every length of number.
			const SHIELD_SCALE = 3;
			const shieldImage = (kind, length) => {
				const w = (kind === "state" ? 16 : 18) + 6 * Math.max(length, 2);
				const h = kind === "state" ? 20 : 26;
				const canvas = document.createElement("canvas");
				canvas.width = w * SHIELD_SCALE;
				canvas.height = h * SHIELD_SCALE;
				const c = canvas.getContext("2d");
				c.scale(SHIELD_SCALE, SHIELD_SCALE);
				c.lineJoin = "round";
				// The outline shared by both shields: a crowned top, straight shoulders, and sides curving to a point.
				const outline = (inset) => {
					const [l, r, t, b, m] = [inset, w - inset, inset, h - inset, w / 2];
					c.beginPath();
					c.moveTo(l, t + 3);
					c.quadraticCurveTo(l + (m - l) / 2, t + 1.5, m, t);
					c.quadraticCurveTo(r - (r - m) / 2, t + 1.5, r, t + 3);
					c.bezierCurveTo(r + 0.5, t + (b - t) * 0.6, r - (r - m) * 0.25, b - 4, m, b);
					c.bezierCurveTo(l + (m - l) * 0.25, b - 4, l - 0.5, t + (b - t) * 0.6, l, t + 3);
					c.closePath();
				};
				if (kind === "interstate") {
					outline(0.5);
					c.fillStyle = "#ffffff";
					c.fill();
					outline(2);
					c.save();
					c.clip();
					c.fillStyle = "#0b3d91";
					c.fillRect(0, 0, w, h);
					c.fillStyle = "#b5202e";
					c.fillRect(0, 0, w, 8.5);
					c.fillStyle = "#ffffff";
					c.fillRect(0, 8, w, 1.2);
					c.restore();
				} else if (kind === "us") {
					outline(0.5);
					c.fillStyle = "#111111";
					c.fill();
					outline(2);
					c.fillStyle = "#ffffff";
					c.fill();
				} else {
					c.beginPath();
					c.ellipse(w / 2, h / 2, w / 2 - 1, h / 2 - 1, 0, 0, Math.PI * 2);
					c.fillStyle = "#ffffff";
					c.fill();
					c.lineWidth = 1.5;
					c.strokeStyle = "#111111";
					c.stroke();
				}
				return c.getImageData(0, 0, canvas.width, canvas.height);
			};
			// Shields sit just under the place names, so where the two would collide the place name is kept.
			const firstPlace = (layers.find((layer) => layer.id.startsWith("place")) || {}).id;
			const shield = (kind, network, longest, minzoom, ink, drop) => {
				for (let length = 1; length <= longest; length++) {
					const name = `shield-${kind}-${length}`;
					if (!map.hasImage(name)) map.addImage(name, shieldImage(kind, length), { pixelRatio: SHIELD_SCALE });
				}
				map.addLayer({
					id: `shield-${kind}`,
					type: "symbol",
					source: "openmaptiles",
					"source-layer": "transportation_name",
					minzoom,
					filter: ["all", ["<=", ["get", "ref_length"], longest], ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false], ["==", ["get", "network"], network]],
					layout: {
						"icon-image": ["concat", `shield-${kind}-`, ["to-string", ["get", "ref_length"]]],
						"icon-rotation-alignment": "viewport",
						"symbol-placement": ["step", ["zoom"], "point", 11, "line"],
						"symbol-spacing": 280,
						"text-field": ["to-string", ["get", "ref"]],
						"text-font": ["Noto Sans Bold"],
						"text-rotation-alignment": "viewport",
						"text-size": 11,
						"text-offset": [0, drop],
					},
					paint: { "text-color": ink },
				}, firstPlace);
			};
			if (map.getSource("openmaptiles")) {
				// The shields replace the style's plain route numbers on motorways.
				if (map.getLayer("highway_name_motorway")) map.setLayoutProperty("highway_name_motorway", "visibility", "none");
				shield("state", "us-state", 6, 9, "#111111", 0.05);
				shield("us", "us-highway", 3, 8, "#111111", 0);
				shield("interstate", "us-interstate", 3, 6, "#ffffff", 0.3);
				// Radar and alert areas, added next, go under the shields as well as under the names.
				names = "shield-state";
			}
			map.addSource("radar", {
				type: "raster",
				tileSize: 256,
				// Radar is fetched at about its own one-kilometre grid and no finer. Past that the map
				// stretches it and blends between cells, instead of NOAA sending hard-edged blocks.
				maxzoom: 7,
				attribution: "Radar: NOAA MRMS",
				tiles: [`${RADAR}?service=WMS&version=1.1.1&request=GetMap&layers=conus_cref_qcd&styles=&format=image/png&transparent=true&srs=EPSG:3857&width=256&height=256&bbox={bbox-epsg-3857}`],
			});
			map.addSource("alerts", { type: "geojson", data: geojson() });
			map.addLayer({ id: "radar", type: "raster", source: "radar", paint: { "raster-opacity": 0.5, "raster-resampling": "linear" }, layout: { visibility: radarToggle.checked ? "visible" : "none" } }, names);
			map.addLayer({ id: "alert-fill", type: "fill", source: "alerts", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.35, 0.12] } }, names);
			map.addLayer({ id: "alert-casing", type: "line", source: "alerts", filter: ["all", ["==", ["geometry-type"], "Polygon"], ["get", "selected"]], paint: { "line-color": "#ffffff", "line-width": 5, "line-opacity": 0.85 } }, names);
			map.addLayer({ id: "alert-line", type: "line", source: "alerts", filter: ["==", ["geometry-type"], "Polygon"], paint: { "line-color": ["get", "color"], "line-width": ["case", ["get", "selected"], 2.5, 1] } }, names);
			map.addLayer({ id: "alert-dot", type: "circle", source: "alerts", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-color": ["get", "color"], "circle-radius": ["case", ["get", "selected"], 9, 6], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
			mapReady = true;
			showRadarImage();
		});
		for (const layer of ["alert-fill", "alert-dot"]) {
			map.on("click", layer, (event) => {
				const hit = alerts.find((a) => a.id === event.features[0]?.properties.id);
				if (hit && hit.id !== selected?.id) select(hit);
			});
			map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
			map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
		}
	}

	// The plugin draws its own smoothed radar image from NOAA's data and leaves it beside this page
	// as a script that calls ipawsRadar(). It can land a few seconds after the page opens, so the
	// page looks for it once a second for a while and shows NOAA's radar tiles in the meantime.
	let radarImage = null;
	let radarLayer = "radar";

	function showRadarImage() {
		if (!mapReady || !radarImage || map.getSource("radar-image")) return;
		const r = radarImage;
		map.addSource("radar-image", { type: "image", url: r.image, coordinates: [[r.west, r.north], [r.east, r.north], [r.east, r.south], [r.west, r.south]] });
		map.addLayer({ id: "radar-image", type: "raster", source: "radar-image", paint: { "raster-opacity": 0.6, "raster-resampling": "linear", "raster-fade-duration": 0 }, layout: { visibility: radarToggle.checked ? "visible" : "none" } }, "radar");
		map.setLayoutProperty("radar", "visibility", "none");
		radarLayer = "radar-image";
		radarNote.textContent = `Radar ${new Date(r.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, smoothed `;
	}

	window.ipawsRadar = (radar) => {
		radarImage = radar;
		showRadarImage();
	};

	function lookForRadar(triesLeft) {
		if (!page.radar || radarImage || triesLeft === 0) return;
		const script = h("script", { src: `${page.radar}?${Date.now()}` });
		script.addEventListener("load", () => script.remove());
		script.addEventListener("error", () => {
			script.remove();
			setTimeout(() => lookForRadar(triesLeft - 1), 1000);
		});
		document.head.append(script);
	}

	const AREA_NOTES = {
		sender: "Area drawn by the sender.",
		zones: "Area from National Weather Service zone boundaries.",
		counties: "Area from the county boundaries the alert names.",
		state: "The alert names only a state, so a marker shows the state.",
	};

	// The map lives outside the per-alert markup so it is built once and kept when the alert changes.
	const mapBox = h("div", { class: "map", role: "application", "aria-label": "Map of the alert area" });
	const mapNote = h("span", {});
	const radarToggle = h("input", { type: "checkbox", checked: true });
	const radarNote = h("span", {}, "Radar ");
	radarToggle.addEventListener("change", () => mapReady && map.setLayoutProperty(radarLayer, "visibility", radarToggle.checked ? "visible" : "none"));
	const mapPanel = h(
		"section",
		{ class: "panel" },
		h("h6", {}, "Alert area"),
		mapBox,
		h(
			"div",
			{ class: "map-tools" },
			mapNote,
			h("span", {}, h("label", {}, radarToggle, " ", radarNote), h("button", { onclick: () => selected && fit(selected) }, "Zoom to alert"), " ", h("button", { onclick: () => map && map.easeTo({ center: [-96, 38.5], zoom: 3 }) }, "Whole country")),
		),
	);

	// ---- Alert graphic ------------------------------------------------------------------------

	// A shareable picture of the alert: a banner with the
	// event, the headline, the facts down the left, the map on the right and a locator map bottom
	// left. Drawn on a canvas at twice its 1020 x 860 size so the saved PNG is sharp.
	const GRAPHIC = { width: 1020, height: 860, scale: 2 };
	const GRAPHIC_FONT = 'Tomorrow, "Segoe UI", Helvetica, Arial, sans-serif';
	const stateOutlines = JSON.parse(document.getElementById("states").textContent);
	const graphicCanvas = h("canvas", { class: "graphic-canvas", role: "img" });
	/** A copy of the map above as it last settled, and the alert it was showing. */
	let mapShot = null;
	let mapShotFor = null;

	/** 1.2M, 950K, 800: a population in short form. */
	function shortCount(n) {
		if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
		if (n >= 1000) return Math.round(n / 1000) + "K";
		return String(n);
	}

	/** Cuts text to fit a width, ending in an ellipsis. */
	function clip(ctx, value, width) {
		if (ctx.measureText(value).width <= width) return value;
		let cut = value.length;
		while (cut > 1 && ctx.measureText(value.slice(0, cut).trimEnd() + "…").width > width) cut--;
		return value.slice(0, cut).trimEnd() + "…";
	}

	/** The locator: the states around the alert, with the alert's own states lit and its area in its colour. */
	function drawLocator(ctx, a, x, y, w, h) {
		const my = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
		const points = [...a.area.rings.flat(), ...a.area.dots, ...a.states.flatMap((s) => (stateOutlines[s] || []).flat())];
		if (points.length === 0) return false;
		let [west, east, south, north] = [Infinity, -Infinity, Infinity, -Infinity];
		for (const [lon, lat] of points) {
			west = Math.min(west, lon);
			east = Math.max(east, lon);
			south = Math.min(south, lat);
			north = Math.max(north, lat);
		}
		// Room around the states, and never closer than a few degrees across.
		const padLon = Math.max((east - west) * 0.2, (4 - (east - west)) / 2, 0.5);
		const padLat = Math.max((north - south) * 0.2, (3 - (north - south)) / 2, 0.5);
		[west, east, south, north] = [west - padLon, east + padLon, Math.max(-80, south - padLat), Math.min(80, north + padLat)];
		const toRad = Math.PI / 180;
		const scale = Math.min(w / ((east - west) * toRad), h / (my(north) - my(south)));
		const cx = x + w / 2 - ((west + east) / 2) * toRad * scale;
		const cy = y + h / 2 + ((my(north) + my(south)) / 2) * scale;
		const trace = (rings) => {
			ctx.beginPath();
			for (const ring of rings) {
				ring.forEach(([lon, lat], i) => ctx[i ? "lineTo" : "moveTo"](cx + lon * toRad * scale, cy - my(lat) * scale));
				ctx.closePath();
			}
		};
		ctx.save();
		ctx.beginPath();
		ctx.roundRect(x, y, w, h, 4);
		ctx.clip();
		ctx.fillStyle = "#16162a";
		ctx.fillRect(x, y, w, h);
		ctx.lineWidth = 1;
		ctx.lineJoin = "round";
		for (const [postal, rings] of Object.entries(stateOutlines)) {
			trace(rings);
			ctx.fillStyle = a.states.includes(postal) ? "#46466e" : "#2d2d44";
			ctx.fill();
			ctx.strokeStyle = "#6a6a92";
			ctx.stroke();
		}
		if (a.area.rings.length > 0) {
			trace(a.area.rings);
			ctx.fillStyle = a.color;
			ctx.fill();
			ctx.strokeStyle = "#fff";
			ctx.stroke();
		}
		// A marker as well when the area is too small to see at this scale, or is only a state.
		const lons = a.area.rings.flat().map((p) => p[0]);
		const lats = a.area.rings.flat().map((p) => p[1]);
		const small = lons.length > 0 && (Math.max(...lons) - Math.min(...lons)) * toRad * scale < 14;
		const marks = a.area.rings.length === 0 ? a.area.dots : small ? [[(Math.max(...lons) + Math.min(...lons)) / 2, (Math.max(...lats) + Math.min(...lats)) / 2]] : [];
		for (const [lon, lat] of marks) {
			ctx.beginPath();
			ctx.arc(cx + lon * toRad * scale, cy - my(lat) * scale, 7, 0, Math.PI * 2);
			ctx.fillStyle = a.color;
			ctx.fill();
			ctx.lineWidth = 2;
			ctx.strokeStyle = "#fff";
			ctx.stroke();
		}
		ctx.restore();
		return true;
	}

	function drawGraphic(a) {
		const canvas = graphicCanvas;
		const ctx = canvas.getContext("2d");
		canvas.width = GRAPHIC.width * GRAPHIC.scale;
		canvas.height = GRAPHIC.height * GRAPHIC.scale;
		ctx.scale(GRAPHIC.scale, GRAPHIC.scale);
		const W = GRAPHIC.width;
		const text = (value, x, y, font, fill, align = "left", spacing = "0px") => {
			ctx.font = `${font} ${GRAPHIC_FONT}`;
			ctx.fillStyle = fill;
			ctx.textAlign = align;
			if ("letterSpacing" in ctx) ctx.letterSpacing = spacing;
			ctx.fillText(value, x, y);
		};
		ctx.fillStyle = "#1a1a2e";
		ctx.fillRect(0, 0, W, GRAPHIC.height);

		// Banner and footer take the alert's colour.
		ctx.fillStyle = a.color;
		ctx.fillRect(0, 0, W, 85);
		ctx.fillRect(0, 821, W, 39);
		ctx.font = `700 28px ${GRAPHIC_FONT}`;
		text(clip(ctx, (a.event || "Emergency Alert").toUpperCase(), a.simulated ? 620 : 970), 25, 52, "700 28px", "#fff");
		if (a.simulated) text("SIMULATED · NOT A REAL ALERT", W - 25, 50, "700 17px", "#fde047", "right");
		ctx.font = `700 22px ${GRAPHIC_FONT}`;
		text(clip(ctx, a.headline || a.event || "Alert", 970), 25, 132, "700 22px", "#fff");

		// The facts, flowing down the left column.
		const left = 25;
		const column = 306;
		let y = 178;
		const block = (label, value, size, maxLines) => {
			if (!value) return;
			text(label, left, y, "600 11px", "#8888aa", "left", "1px");
			ctx.font = `500 ${size}px ${GRAPHIC_FONT}`;
			if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
			let lines = wrapText(ctx, value, column);
			if (lines.length > maxLines) lines = [...lines.slice(0, maxLines - 1), clip(ctx, lines.slice(maxLines - 1).join(" "), column)];
			const leading = Math.round(size * 1.38);
			lines.forEach((line, i) => text(line, left, y + 22 + i * leading, `500 ${size}px`, "#fff"));
			y += 22 + lines.length * leading + 20;
		};
		block("FROM", senderName(a), 14, 2);
		block("AFFECTED AREA", a.areaDesc || a.states.join(", "), 14, 3);
		block("ESTIMATED POPULATION", a.population ? shortCount(a.population) : "", 14, 1);
		block("EXPIRES", a.expires ? new Date(a.expires).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : "", 14, 1);
		const message = a.wea.long || a.wea.short;
		block(message ? "EMERGENCY ALERT MESSAGE" : "MESSAGE", (message || a.description || a.instruction).slice(0, 360), 13, 13);

		// The locator takes whatever height the facts leave, if that is enough to be worth drawing.
		const top = Math.max(y - 4, 525);
		if (801 - top >= 110) drawLocator(ctx, a, 24, top, 308, 801 - top);

		// The main map: a copy of the map on the page, cropped to fill.
		const box = { x: 356, y: 166, w: 648, h: 635 };
		ctx.save();
		ctx.beginPath();
		ctx.roundRect(box.x, box.y, box.w, box.h, 4);
		ctx.clip();
		ctx.fillStyle = "#2d2d44";
		ctx.fillRect(box.x, box.y, box.w, box.h);
		if (mapShot && mapShotFor === a.id) {
			const fill = Math.max(box.w / mapShot.width, box.h / mapShot.height);
			const [w, h] = [mapShot.width * fill, mapShot.height * fill];
			ctx.drawImage(mapShot, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
			ctx.font = `500 10px ${GRAPHIC_FONT}`;
			const credit = "© OpenStreetMap · OpenMapTiles · OpenFreeMap · Radar: NOAA MRMS";
			ctx.fillStyle = "rgba(10,10,20,.7)";
			ctx.fillRect(box.x + box.w - ctx.measureText(credit).width - 14, box.y + box.h - 20, ctx.measureText(credit).width + 14, 20);
			text(credit, box.x + box.w - 7, box.y + box.h - 7, "500 10px", "#d0d0e0", "right");
		} else {
			text("Waiting for the map", box.x + box.w / 2, box.y + box.h / 2, "500 14px", "#8888aa", "center");
		}
		ctx.restore();

		ctx.font = `500 11px ${GRAPHIC_FONT}`;
		text(clip(ctx, senderName(a), 600), 35, 845, "500 11px", "#fff");
		text(`FEMA IPAWS · sent ${when(a.sent)}`, W - 25, 845, "500 11px", "#fff", "right");
		canvas.setAttribute("aria-label", `Alert graphic: ${a.event || "Alert"}. ${a.headline || ""} ${a.areaDesc || ""}`);
	}

	/** Copies the map as it is now into the graphic. Runs while the map is drawing a frame, the only time its picture can be read. */
	function snapMap() {
		if (!mapReady || !selected) return;
		const a = selected;
		map.once("render", () => {
			const source = map.getCanvas();
			if (a !== selected || source.width === 0) return;
			mapShot = mapShot || document.createElement("canvas");
			mapShot.width = source.width;
			mapShot.height = source.height;
			mapShot.getContext("2d").drawImage(source, 0, 0);
			mapShotFor = a.id;
			drawGraphic(a);
		});
		map.triggerRepaint();
	}

	const graphicSave = h("button", { class: "btn" }, "Save as PNG");
	graphicSave.addEventListener("click", () => {
		if (!selected) return;
		const a = selected;
		graphicCanvas.toBlob((blob) => {
			if (!blob) return (graphicSave.textContent = "Could not save");
			const url = URL.createObjectURL(blob);
			h("a", { href: url, download: `alert-${a.code || "alert"}-${a.id.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 24)}.png` }).click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		}, "image/png");
	});
	const graphicPanel = h(
		"section",
		{ class: "panel graphic" },
		h("div", { class: "section-head" }, h("h6", {}, "Alert graphic"), graphicSave),
		graphicCanvas,
		h("p", { class: "section-note" }, "The map in the graphic copies the map above: move or zoom that one to reframe it."),
	);
	// The graphic's type is the page's own embedded face, which has to be ready before it is drawn.
	if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => selected && drawGraphic(selected));

	// ---- Page ---------------------------------------------------------------------------------

	const list = document.getElementById("list");
	const detail = document.getElementById("detail");

	function fact(label, value) {
		return value ? h("div", { class: "fact" }, h("span", {}, label), value) : null;
	}

	function select(a) {
		if ("speechSynthesis" in window) speechSynthesis.cancel();
		selected = a;
		history.replaceState(null, "", "#" + encodeURIComponent(a.id));
		for (const item of list.children) item.setAttribute("aria-current", String(item.dataset.id === a.id));
		document.documentElement.style.setProperty("--kind", a.color);
		mapNote.textContent = AREA_NOTES[a.area.source] || "";
		detail.replaceChildren(
			h("div", { class: "title" }, h("span", { class: "chip" }, a.code), h("h2", {}, a.headline || a.event || "Alert"), a.simulated && h("span", { class: "simulated" }, "SIMULATED · NOT A REAL ALERT")),
			h("p", { class: "meta" }, `${a.event || "Alert"} · ${senderName(a)} · ${a.states.join(", ") || "no state given"}`),
			h(
				"div",
				{ class: "facts" },
				fact("Sent", `${when(a.sent)} (${ago(a.sent)})`),
				fact("Expires", when(a.expires)),
				fact("Type", a.msgType),
				fact("Severity", a.severity),
				fact("Urgency", a.urgency),
				fact("Certainty", a.certainty),
				fact("Response", a.responseType),
				fact("People in area", people(a.population)),
			),
			h("div", { class: "columns" }, messagePanel(a), mapPanel),
			channelTabs(a),
			graphicPanel,
			h(
				"details",
				{ class: "raw" },
				h("summary", {}, "Alert record"),
				h(
					"dl",
					{},
					[
						["Identifier", a.id],
						["Sender", a.senderId],
						["Sender name", a.sender],
						["Category", a.category],
						["Event code", a.code],
						["EAS originator", a.easOrg],
						["EAS station ID", a.easStation],
						["WEA handling", a.weaHandling],
						["Blocked channels", a.blocked.join(", ")],
						["States", a.states.join(", ")],
						["People in area", a.population == null ? "" : `${a.population.toLocaleString("en-US")} residents, 2020 Census (${a.area.source === "counties" || a.area.source === "state" ? "the counties or states named" : "census tracts centred inside the area"})`],
					]
						.filter(([, value]) => value)
						.flatMap(([label, value]) => [h("dt", {}, label), h("dd", {}, value)]),
				),
			),
		);
		drawGraphic(a);
		detail.scrollTop = 0;
		if (!map) initMap(mapBox);
		else map.resize();
		if (mapReady) map.getSource("alerts").setData(geojson());
		if (map) fit(a);
	}

	// The pressed key's alerts come first, under what the key covers; every other active alert follows.
	const mine = alerts.filter((a) => a.mine);
	const others = alerts.filter((a) => !a.mine);
	const group = (title, n) => list.append(h("h2", { class: "list-group" }, title, h("span", {}, String(n))));
	if (others.length > 0) group(`This key · ${page.scope}`, mine.length);
	if (others.length > 0 && mine.length === 0) list.append(h("p", { class: "list-none" }, "No active alerts for this key."));
	for (const a of alerts) {
		if (a === others[0]) group("Other active alerts", others.length);
		const item = h(
			"button",
			{ class: "list-item", "data-id": a.id, onclick: () => select(a) },
			h("strong", {}, h("span", { class: "chip" }, a.code), a.headline || a.event || "Alert"),
			h("small", {}, `${a.areaDesc || a.states.join(", ") || "Area not given"}`),
			h("small", {}, `${ago(a.sent)} · expires ${when(a.expires)}`),
		);
		item.style.setProperty("--item-kind", a.color);
		list.append(item);
	}

	lookForRadar(30);
	if (alerts.length === 0) {
		detail.append(h("p", { class: "empty" }, "There are no active alerts."));
	} else {
		const wanted = decodeURIComponent(location.hash.slice(1));
		// A link to one alert wins; otherwise the page opens on the key's first alert.
		select(alerts.find((a) => a.id === wanted) || alerts[0]);
		list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
	}
})();
