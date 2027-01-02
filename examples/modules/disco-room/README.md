# Disco Room

Build a four-bar loop by typing directions, humming a melody or singing a part. The same score drives a nine-track mixer, a tunnel of notes and the MIDI export. This example adds one sidebar page to OpenWork. It runs in the client and has no extension backend.

![Disco Room playing a synthetic vocal over an organ, bass, drums and a 16-note lead](./studio.webp)

## Play it without an account

From the root of an [OpenWork checkout](../../../packages/docs/extensions/overview.mdx#set-up-the-examples) with Node 24.24+ in the 24.x series and pnpm 11.4.0:

```sh
pnpm install --frozen-lockfile
node examples/modules/disco-room/preview.mjs
```

Open the printed loopback URL in a current Chromium browser. Choose **Play demo**. Two synthetic voices build an original groove over 28 bars, about 58 seconds. Press `N` to see upcoming notes or `F` for the full-screen projection. Change a mixer control to take over. **Undo** reverses an edit.

Try these directions one at a time in the text field:

1. `Start with warm disco chords`
2. `Make the chords sound like an organ`
3. `Two bars of A minor seven, then G major seven`
4. `Give me a bouncing bass line`
5. `Add drums` followed by `Mute the drums for the last bar`

Use **Steps** to edit individual notes. **Song → Build song** turns a loop into six four-bar sections. **Export** can save the project, a stereo WAV, multitrack MIDI or, on supported browsers, a video of the projection and mix.

The preview serves the compiled extension on `127.0.0.1` with the microphone and Cloud chat disabled. Try **Export → Load hum** or **Load vocal** with a short local file. Save your project before stopping the preview with Ctrl+C. A new preview can use a different port and browser storage.

## Review the native extension

Run these from the checkout root. The music tests use Bun. The preview test builds the client twice and compares the served code with the CLI build.

```sh
studio=examples/modules/disco-room
cli=packages/cli/bin/openwork.mjs
out="$(mktemp -d)"
pnpm exec tsc --noEmit -p "$studio"
bun test "$studio"/test/*.test.ts
node --test "$studio"/test/preview.test.mjs
node "$cli" extensions sdk --out "$out/openwork.d.ts"
diff -u "$studio/openwork.d.ts" "$out/openwork.d.ts"
node "$cli" extensions build "$studio" --out "$out/release.json"
node "$cli" extensions review "$out/release.json" --json
```

Compare the release digests, inspect the generated `client.code` and review the purposes in [openwork.json](./openwork.json). Native code runs with the privileges of the signed-in page. Keep the client under 768 KiB and the whole release under 1 MiB. The tests, screenshot and preview host stay outside the release.

For the optional browser test, install Playwright Core in the example. It uses Chrome on macOS. For other installations set `OPENWORK_TEST_CHROMIUM` to the path of a Chromium executable. The test checks that the studio fills its panel on desktop and phone widths, resizes under an update notice, plays the demo and restores an edit after reopening.

```sh
npm install --prefix examples/modules/disco-room --ignore-scripts --no-package-lock
node --test examples/modules/disco-room/test/studio.test.mjs
```

To test inside OpenWork, follow [Start with one tester](../../../packages/docs/extensions/install.mdx#start-with-one-tester) in a disposable organization with `openworkModules` enabled. Use the reviewed release above and the ID `disco-room` for audience and removal commands. Check the dry run before installing. An assigned member opens **Disco Room** in the sidebar. Older clients may need a restart or refresh.

## Microphone, storage and chat

- **Talk** recognizes a short English command locally. **Hands-free** accepts successive requests. Try "organ" and "add bass" with headphones. The recognizer has a limited vocabulary and can miss short words or mistake other sounds for commands. Use the text field for precise changes and **Stop mic** to end listening. A hands-free session ends when the page is hidden, after 45 seconds of silence or after three minutes.
- **Hum** turns a single-note line into editable pitches. **Sing** records one vocal shared across sections. The installed client requests `openwork:media` access from a user action. Letting voice commands start takes requires a separate opt-in each session. A personal take switches the demo to a shorter instrumental version that preserves the recording.
- The browser saves the score and sections locally, including notes inferred from a hum. **Save project** also includes the original vocal, even if muted. WAV and video can include the audible vocal. MIDI omits recorded audio.
- **Ask OpenWork** sends the typed request and score, including notes, to a private Cloud chat after confirmation. Audio stays on the device. Review the proposed changes before applying them. Older hosts require pasting the reply into the review field. Model usage may incur charges.

## Where to start in the code

| To change… | Read… |
| --- | --- |
| The sidebar entry, page and undo history | [client.tsx](./client.tsx) |
| How the studio fits the available space | [panel.ts](./panel.ts) measures the space below any update notice. [skin.ts](./skin.ts) adapts the mixer and projection to the room. |
| How a request changes the music | [directions.ts](./directions.ts) maps phrases to edits. [score.ts](./score.ts) validates score data and arranges 64 steps. |
| Sound and visuals | [sound.ts](./sound.ts) schedules synthesis on the audio clock. [tunnel.ts](./tunnel.ts) draws the corresponding notes. |
| Microphone lifetime and recognition | [capture.ts](./capture.ts), [gate.ts](./gate.ts), [listen.ts](./listen.ts) and [progression.ts](./progression.ts) |
| Pitch detection and effects | [voice.ts](./voice.ts) and [formants.ts](./formants.ts) |
| Chat review, arrangements and export | [ideas.tsx](./ideas.tsx), [song.ts](./song.ts) and [files.ts](./files.ts) |

### Built-in data

The demo follows a script in `stageTour`. Its spoken cues never enter the command recognizer. [example.ts](./example.ts) synthesizes the hum and runs it through the same pitch detector as microphone input.

Three files contain Base85 data. [packed.ts](./packed.ts) decodes it; [the input tests](./test/inputs.test.ts) verify the decoded SHA-256 values.

- [speakers.ts](./speakers.ts) contains nine spoken cues in one mono Ogg Opus stream. [verse.ts](./verse.ts) contains the four original lyric lines as a mono MP3. Both were made with local [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) speech synthesis. The vocal was retimed and pitched in Praat.
- [intent.ts](./intent.ts) contains 160 labels and compressed numeric weights for a small command classifier trained on synthetic speech from Kokoro and [eSpeak NG](https://github.com/espeak-ng/espeak-ng). The client inflates the weights and classifies 48 log-Mel bands over 160 frames. It includes no training recordings, speech synthesizer models or voice banks.
