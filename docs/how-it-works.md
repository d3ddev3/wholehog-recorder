# How it works

- **Way of a frame:** game canvas -> copy in a 2D canvas -> `captureStream` -> WebCodecs (graphics card first, then processor) -> `store.html`, an unseen frame in a process of its own, keeps the last minutes in memory -> one mp4 in the extension's own storage (OPFS), written with Mediabunny.
- **Why a copy:** the game's canvas has an alpha channel, so capturing it directly gives BGRA frames that are read back by the processor. A copy without alpha stays on the graphics card. On one PC at 2560x1311 the game ran at 165 fps without recording, 164 with the copy, and 26 to 86 fps slower with the direct ways.
- **Shift+F9** tries eight ways for a few seconds each and keeps the best looking one that costs less than a tenth of the frame rate, otherwise the cheapest.
- **Alt+H** uses `chrome.tabCapture`, which asks nothing once granted. `background.js` refuses every address but the game.
- **F9** uses `getDisplayMedia`, because HUD, map and menus are HTML above the canvas. The captured tab must carry this page's capture handle, so any other tab or window is refused.
- **Sound** is a copy of the game's output (`sound.js`). The microphone is left out. While the game decodes another player's voice the copy is silent, because voices are mixed in and cannot be removed.
- **Save all** builds one zip (`zip.js`) that only points at the clips on disk. A browser set to ask where to save would otherwise ask once per clip. Clips are deleted only after the browser reports the file complete, present and of full size. A folder picker is no way out, Brave ships without it.

## Moments

`moments.js` watches the HUD with MutationObservers:

| Element | Moment |
|---|---|
| `#mid .skulls` | kill, headshot |
| `#mid .lines` | "Town Captured", "Trench complete", "Revived ...", "Healed ...", deliveries, assists, defused charges |
| `#dead`, `#hud` | down, revived, death, respawn |
| `#ammo` | shooting: eight shots within 8 seconds |

`#dead` has the class `down` while a player lies on the ground. It shows with `down`: *down*. It hides while `#hud` is back: *revived*, and the clip reaches back to before the hit. It shows without `down`: *death*.

Length and joining of clips are set in `store.js` (`BEFORE`, `AFTER`, `NEAR`, `LONGEST`), pauses between frequent moments in `recorder.js` (`PAUSE`). Player names are never stored.

## The files

`wholehog-<event>-<YYYY-MM-DD>-<HHMMSS>.mp4`, H.264 (HEVC or AV1 if the card offers only those), AAC or Opus. `<event>` is the scene if one was picked, else the moment, else `clip`. Other tools read these names, please keep the form.

The mp4's `comment` tag holds the moments, `at` in seconds from the start:

```
{"app":"wholehog","marks":[{"at":8.26,"event":"kill"},{"at":11.27,"event":"headshot"}]}
```

Read it with `ffprobe -v quiet -show_entries format_tags=comment -of json FILE`. A mark without `event` comes from F8.

## Limits of the tests

The stand-in page draws with WebGL in software. What only a real PC shows: the WebGPU picture, the cost for the frame rate, hardware encoders, AAC on Windows and the browser's real questions.
