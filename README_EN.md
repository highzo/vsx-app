# VSX App (Video Silhouette Narrator · UI)

**Phone + Windows interface. The engine that does the work is [vsx-engine](https://github.com/highzo/vsx-engine); this repo is only the UI.**

[中文](README.md) · Engine repo: [vsx-engine](https://github.com/highzo/vsx-engine) · version 1.2.5

> **The engine must run first**: this project is the interface / remote control. ffmpeg subtitles,
> voice synthesis and asset I/O all happen on the computer. Start
> [vsx-engine](https://github.com/highzo/vsx-engine) first, then connect to it from here.

A uni-app interface for phone + Windows desktop that turns the engine's capabilities into a decent UI.

---

## Three commands

```
npm install           # install dependencies
npm run dev:h5        # browser preview, hot reload
npm run build:win     # produce Windows single-file exe (release/VSX-1.2.5-win-x64.exe)
npm run build:app     # produce App resources for HBuilderX cloud build
```

Full phone build steps are in `BUILD.md` (key point: **replace the `appid` in the root `manifest.json` with your own**).

---

## Five pages

| Page | What it does | Engine APIs used |
|---|---|---|
| Work | Pick/upload video (auto-detect static picture), write narration (editable per section), voice-over, compose (with progress) | `script` `tts` `compose` `job` `split` `parts` `parts/save` `styles` `motion` |
| Publish | Titles/copy for six platforms, copy, cover frame extraction, download final video | `publish/plan` `cover` |
| Ads | 3s intro / 8s mid-roll / 5s outro / none, with copy | `settings` |
| Settings | Connect engine (address + 6-digit token), model key pool (rotation), voice, engine status | `app/info` `settings` `keys` `keys/test` |
| Help | Static guide (how to connect, why voice is system-only, how to build) | none |

---

## Auto-splitting long videos + 23 narration styles

**Videos over 3.5 minutes are auto-split**: on selection, one section every 180 seconds, with cut
points snapped to the nearest real scene change (within ±10s) so a sentence is never cut in half.
Re-splitting with unchanged cut points won't touch scripts you already wrote.

Three ways to write the narration:

- **Generate one section**: pick a style, click "Regenerate section N", only that section is rewritten
- **Generate all**: every section from start to finish, **each section saved immediately** — crash midway and earlier work survives
- **Edit by hand**: every sentence in a section is editable; switching sections auto-saves

23 styles: suspense, roasting, popular science, warm, child's mind, adult's mind, female perspective,
male perspective, elder's mind, American's mind, pupil, top student, mathematician, physicist,
chemist, classical Chinese, gangster, small animal, ancient emperor, ancient scholar, ancient general,
ancient eunuch, Trump. The differences are real (a child says "look look", a general says "the color bars burst like a battlefield"), not a changed opening line.

While writing each section it **samples 4 frames at 25%/45%/65%/85% and feeds them to the model**, so
the script follows the picture instead of inventing plot.

Word count is a hard target: measured 3.9 chars/sec on this machine's system voice, a 180-second
section needs 400–570 chars. If the model writes too little it auto-expands, up to two rounds. When
voice-over runs longer than the picture, compose auto-uses `atempo` to speed it up (max 1.35x) to fit —
otherwise the ending gets cut off by `-shortest`.

---

## Find videos online (search -> download -> edit directly)

In the Work page's "01 Pick video", click **Find online**. Two entries:

1. **Search title / show name**: searches Bilibili, results with cover, duration, view count; click one to download.
2. **Paste a watch-page link**: Bilibili, Douyin, Xiaohongshu, Weibo, Kuaishou and various resource sites work.

Downloads use yt-dlp in the engine, land in the engine's `uploads/`, and **appear in the asset library
automatically** — write narration, voice, compose without leaving the app.

Boundaries you must know:

- **Membership episodes on iQiyi / Youku / Tencent can't be downloaded.** Their full videos are DRM-encrypted;
  decryption is cracking, technically impossible and legally wrong. The app tells you "copyright protected, try another source".
- HD / member content needs login first. The desktop shell has a **Login to Bilibili** button that opens a
  login window; after one login the cookie is saved to the engine's `data/cookies/bilibili.txt` and used
  automatically. The phone app has no such ability (browser can't get the cookie), so the button is hidden.
- Resource-site watch links are the most practical route: any page you can play in a browser and see m3u8
  via right-click can usually be pasted here.

---

## Multiple model keys in rotation

The 2nd card in Settings is a key list, not the old three input boxes.

- Each entry shows: name / model / masked key (`sk-Bkg****1cVX`) / status badge
- Four badges: **Available** (green), **Cooldown 42s** (yellow), **Failed** (red, with a reason line), **Disabled** (grey)
- Each has "Test" (really sends a line to the model, returns latency) and "Delete" (confirm dialog)
- Bottom "+ Add a KEY" expands a form: name / endpoint / model / API key; test before saving
- Rotation rules live on the computer (engine), the App is just a remote: **least recently used first**,
  a failed key cools down and the next is tried automatically

Keys are stored on the computer, not the phone — what you type on the phone is just relayed to the computer.

---

## Static-picture material gets a warning

Many Bilibili "album / soundtrack / song collection" videos show a fixed cover with only the track name
changing. Narrating them makes a video that looks like a slideshow.

After picking a video the App asks the engine to measure the frozen ratio (`/api/motion`, long clips take
tens of seconds, cached):

- **Normal video**: nothing shown, no interruption
- **Basically static** (frozen >= 60%): yellow warning "This video is basically static (cover/text material)"
  and **auto-enables "Slow push-in"**
- Push-in = engine-side `zoompan` slowly zooming to 1.10, giving static frames a little life; turn it off if you don't want it
- Detection failure: just a small line of text, never blocks anything

A real 49-minute "Xiao Ao Jiang Hu" O.S.T measured `freezeTotal 2939.7s / dur 2941.7s = 0.999` —
**99.9% of the time the picture was frozen**. Not a compose bug; the material has no motion.

---

## How the address is found

Three layers, by priority:

1. **Desktop shell**: Electron injects `window.VSX_DESKTOP.engine` via preload. The page runs on a random
   port; without injection it can only guess, and guesses wrong.
2. **Browser**: same origin, just use `location.origin`.
3. **Phone**: user enters `PC-IP:8787` + 6-digit token in Settings.

All network requests go through `common/api.js` — there is not a single `uni.request` in the pages.
Changing addresses, adding the token, and translating errors uniformly all happen in one file.

---

## Where state lives

`common/store.js`'s `S`. These must survive page switches (tabBar recreates page instances):

```
S.file S.title S.dur S.scenes S.mp3 S.voice S.out S.job
```

A copy is also saved to local storage (`vsx.draft`), so closing and reopening the App keeps your draft.

---

## Gotchas — read before changing code

- **Don't use `clock()` for subtitle timecodes**: `00:03` is not valid SRT, libass rejects the whole
  subtitle file but reports "Unable to open xxx.srt" (looks like a missing file). Use `srtTime()` from `fmt.js`.
- **`api.settings()` returns `{ok, settings}`**: stuffing the whole thing into `S.settings` leaves
  `S.settings.base` undefined forever, so the Settings inputs stay empty.
- **`uni-input` is two DOM layers on H5**: padding on the shell leaves the inner input at height 0,
  typed text invisible. `app.css` pins the height — don't delete those lines.
- **Styles live only in `styles/app.css`**, no `<style>` in pages. Add new styles there, not in pages,
  or the three platforms diverge.

---

## Known limitations

See section 5 of `BUILD.md`. In short: system voices only (online voices blocked by Microsoft),
text-only ad slots, and none of the six platforms supports real one-click publishing (individuals can't get open-platform credentials).

---

## License

MIT — see [LICENSE](LICENSE). Requires [vsx-engine](https://github.com/highzo/vsx-engine) to actually do any work.
