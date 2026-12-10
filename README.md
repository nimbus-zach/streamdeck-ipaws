# IPAWS Alerts for Stream Deck

A Stream Deck plugin that watches FEMA's public IPAWS feed and shows the emergency alerts that are active right now: tornado warnings, evacuation orders, AMBER alerts and everything else sent through the Integrated Public Alert and Warning System.

![The map page on a Stream Deck XL](map-preview.png)

> **This is a monitor, not an alerting system.** It can be late, wrong or offline. Do not rely on it for your safety. Official alerts reach you through your phone, radio, television and local officials.

## What it does

| Key | What it shows |
| --- | --- |
| **Active Alert Count** | How many alerts are active, for the whole country or the states you pick. Flashes the event code and state when a new alert is issued. |
| **Latest Alert** | The event code, state and age of the most recent alert. |
| **Map Tile** | A US map with live radar and alert locations. One key shows the whole country; put several side by side and the map spreads across them. A bundled page fills a Stream Deck XL (8 × 4). |
| **Alert Ticker** | For the touch strip of a Stream Deck +. Scrolls the active alerts along the strip: code, event, area, the sender's short message and age. Put it on neighbouring dials to join them into one ticker. Turn a dial to move it, press to pause, touch an alert to open it. |
| **Test Alert** | Issues a simulated alert so you can see the count, flash and map working. Simulated alerts expire after two minutes and are marked as not real. |

Pressing a count or latest key opens a details page in your browser with:

- the full message, sender, timing and affected area for every active alert
- an interactive map of the alert area with smoothed radar
- an estimate of the people living in the area (2020 Census)
- previews of how the alert reads as a Wireless Emergency Alert, on the Emergency Alert System and on NOAA Weather Radio, with the channels it was not sent on marked
- a shareable alert graphic, and one-click PNG export of the phone previews and the graphic

## Install

You need the Stream Deck app, version 6.6 or later, on Windows 10 or later or macOS 12 or later, and an internet connection. No account or API key is needed.

1. Open the [latest release](https://github.com/nimbus-zach/streamdeck-ipaws/releases/latest) and download `com.alertdeck.ipaws.streamDeckPlugin` from its **Assets** list.
2. Double-click the downloaded file. Stream Deck opens and asks whether to install **IPAWS Alerts**. Choose **Install**.
3. In the Stream Deck app, find the **IPAWS Alerts** category in the list of actions on the right. Use the search box if you have many plugins.

### Add the keys

Drag an action from the **IPAWS Alerts** category onto an empty key. Click the key to see its settings below the deck.

- **Active Alert Count** and **Latest Alert**: leave **States** empty for the whole country, or enter two-letter codes separated by commas, such as `OK, TX`. Tick **Include National Weather Service alerts** to count those as well; they are left out unless you do. Tick **Only Wireless Emergency Alerts** to leave out alerts that were not sent to phones, and **Hide tests and demonstrations** to leave out routine tests such as the Required Weekly Test. The ticker and the map tiles have the same two options. **Flash for** sets how long a key flashes when a new alert is issued (30 seconds unless you change it; 0 turns flashing off).
- **Test Alert**: press it to issue a simulated alert and watch the other keys react. Nothing is sent anywhere; the alert exists only on your deck and expires after two minutes.

A key showing a number means the plugin is working. `NO DATA` means the FEMA feed could not be reached for two minutes; the key recovers by itself.

### Add the map page (Stream Deck XL)

Installing the plugin adds a profile named **IPAWS Map XL**. Pick it from the profile list at the top of the Stream Deck app to turn all 32 keys into the map. To build your own layout instead, drag **Map Tile** onto every key of a page; each key draws its own piece.

### Add a smaller map (any Stream Deck)

Drag **Map Tile** onto one key for the whole country on that key, or onto a block of neighbouring keys to spread the map across them. Tiles that do not touch are separate maps. Two keys side by side fit the country well. Press a tile to open the alerts shown on it.

To zoom the map to your own area, click the tile and enter one or more states in **Zoom to**, such as `MI`. The map then fills the tile with those states, with their counties drawn in. Tick **Include National Weather Service alerts** to show those on it as well. Tiles that touch join into one map, so set this on any one tile of a block. Tiles set to different states stay separate maps even when they touch, so you can put Oklahoma and North Carolina side by side. Radar covers the lower 48 states only.

### Add the ticker (Stream Deck + and + XL)

Drag **Alert Ticker** onto a dial. Put it on neighbouring dials to join them into one ticker across the strip. Set its options on any one of the dials; if several are set, the leftmost is used.

### Update or remove

Plugins installed from a file do not update themselves. To update, download the new file from the releases page and double-click it; your keys and settings are kept.

To remove the plugin, open Stream Deck's preferences, go to **Plugins**, select **IPAWS Alerts** and choose **Remove**.

### If something is not working

- **The category does not appear:** quit Stream Deck fully (from its icon in the system tray or menu bar) and open it again.
- **Keys stay on `NO DATA`:** check that the computer can reach `apps.fema.gov`. Some work networks block it.
- **Anything else:** [open an issue](https://github.com/nimbus-zach/streamdeck-ipaws/issues) and attach the log files from the plugin's `logs` folder. On Windows that is `%APPDATA%\Elgato\StreamDeck\Plugins\com.alertdeck.ipaws.sdPlugin\logs`; on macOS, `~/Library/Application Support/com.elgato.StreamDeck/Plugins/com.alertdeck.ipaws.sdPlugin/logs`.



| Platform | Status |
| --- | --- |
| Windows 10 and 11 | Tested |
| macOS 12 and later | Untested. It should work; please open an issue with what you find. |
| Stream Deck + touch strip (Alert Ticker) | A user reports it displays and scrolls on a Stream Deck +. Touching an alert and the Stream Deck + XL are unconfirmed; please open an issue with what you find. |

## Where the data comes from

Everything is fetched straight from public sources. The plugin has no server of its own, needs no account and sends nothing about you anywhere.

| Data | Source |
| --- | --- |
| Alerts | [FEMA IPAWS OPEN](https://www.fema.gov/emergency-managers/practitioners/integrated-public-alert-warning-system/technology-developers) public feed |
| Radar | [NOAA MRMS](https://www.nssl.noaa.gov/projects/mrms/) composite reflectivity, from NOAA's public data on AWS |
| Forecast zone outlines | [National Weather Service API](https://www.weather.gov/documentation/services-web-api) |
| County and state outlines | US Census Bureau, via [us-atlas](https://github.com/topojson/us-atlas) |
| Population | US Census Bureau, 2020 Census centers of population by tract |
| Background map | [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://www.openmaptiles.org/), data from [OpenStreetMap](https://www.openstreetmap.org/copyright) |

Good to know:

- The radar picture on the details page covers the lower 48 states and is fixed at the moment you pressed the key.
- A channel shown as available means the sender did not block it. It is not confirmation that a station aired the alert.
- Population is the number of residents in the area, not the number of people who received the alert.
- The time on the phone previews is the local time in the alert's area. States that keep two time zones are split along an approximate line.
- This has only been tested on StreamDeck XL (8x4).

## Build it yourself

Needs Node.js 22.12 or later to build and test. (The plugin itself runs on the Node.js 20 that Stream Deck provides.)

```
npm install
npm test
npm run pack
```

`npm run pack` builds the plugin and writes `com.alertdeck.ipaws.streamDeckPlugin`.

Two data files in the repository are generated and only need rebuilding when the source data changes: `node scripts/geodata.mjs` (state and county outlines) and `node scripts/popdata.mjs` (population).

## Credits

- [MapLibre GL JS](https://maplibre.org/) (BSD-3-Clause), loaded from unpkg when the details page opens
- [Tomorrow](https://fonts.google.com/specimen/Tomorrow) typeface (SIL Open Font License)
- [Elgato Stream Deck SDK](https://docs.elgato.com/streamdeck/sdk/introduction/getting-started/) (MIT), [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) (MIT), [pngjs](https://github.com/pngjs/pngjs) (MIT)

This project is not affiliated with or endorsed by FEMA, NOAA, the National Weather Service or Elgato.

## Licence

[MIT](LICENSE). The bundled Tomorrow typeface is under the SIL Open Font License; its licence is in `com.alertdeck.ipaws.sdPlugin/fonts/LICENSE.txt`.
