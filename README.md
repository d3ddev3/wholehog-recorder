# Whole Hog Recorder

A browser extension that records your own play of [Whole Hog](https://game.playwholehog.com/) and saves short clips of the good moments by itself: kills, revives, captured towns and more. No other program to start, no upload, no account.

**This is a fan project. It is not an official part of the game.** The name Whole Hog and everything you see in the game belong to its developer.

## Install

Works in Chrome, Edge and Brave on a PC.

1. Download the zip file from [Releases](../../releases) and unzip it to a place where it can stay, for example Documents.
2. Open `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder that has `manifest.json` in it.
4. Reload the game. The top left corner shows **REC**.
5. In the game press **Shift+F9** and stand still for about a minute. This finds the way of recording that costs you the least fps.

**Update:** replace the files in the same folder, click the reload icon on the extensions page, reload the game. Do not click *Remove*: that deletes the clips which are still inside the extension.

## Use

Just play. A moment becomes a clip from about 10 seconds before to 6 seconds after it. Moments close together share one clip. Click the extension's icon to see your clips, choose which moments count, cut, download or delete them.

| Key | What it does |
|---|---|
| F8 | save the last 2 minutes (or 1 or 5) |
| Shift+F8 | recording off or on |
| Alt+H | take HUD, map and menus into the picture (unlock it once on the clips page) |
| F9 | the same without unlocking, the browser asks each time |
| Shift+F9 | test which way of recording is fastest |

Instead of moments you can let it save everything you play (about 6 GB an hour in full size), or only what you mark with F8.

Clips take at most 5 GB, you can change that. Above it the oldest are deleted, except those set to *Keep*. **Save all in one file** puts every clip into one zip in your downloads.

## What is recorded, and what is not

- Only the tab with `game.playwholehog.com`. The extension has access to no other website.
- Nothing is sent anywhere. Clips stay on your PC until you share them.
- Your microphone is never recorded. While other players speak, the sound of the recording is silent.
- Without the HUD no player names from the HUD are in the picture. With it (Alt+H or F9), names and chat of other players are visible. Look before you share.
- It only watches. It changes nothing in the game and presses no keys.

Two permissions are optional and asked for only when you use them: *tabCapture* for Alt+H (the browser's wording speaks of all websites, the extension refuses every tab but the game) and *downloads* for saving all clips at once.

## Contribute

Bugs and ideas: open an issue. Helpful to add: browser, window size, and the two lines at the bottom of the clips page.

Code: plain JavaScript, no build step. Load the `extension` folder as above, change a file, reload. How it works inside is in [docs/how-it-works.md](docs/how-it-works.md). Please keep these three rules: no request leaves the extension, no access to other websites, nothing in the game is changed.

Tests run the extension in a real Chrome against a stand-in page, never against the game. They need Node, `openssl`, `unzip` and [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) (branded Chrome does not load extensions from the command line):

```
npm install
node test/run.cjs <path to chrome> out
PART=moments node test/run.cjs <path to chrome> out
```

`PART` can be `sign`, `moments`, `revive`, `all`, `move`, `limits`, `key` or `speed`. The out folder is emptied at each start.

### For the game's developer

The extension reads moments from the HUD's HTML, so renamed elements break them. A sturdier way is already understood:

```js
window.dispatchEvent(new CustomEvent('wholehog:moment', { detail: 'kill' }));
```

Known: `kill`, `headshot`, `assist`, `capture`, `defuse`, `heal`, `build`, `deliver`, `shooting`, `down`, `revived` (got back up), `revive` (as medic), `death`, `respawn`.

## License

[MIT](LICENSE). `extension/mediabunny.min.mjs` is [Mediabunny](https://mediabunny.dev/) 1.66.8, unchanged, under [MPL-2.0](extension/mediabunny.LICENSE.txt).
