# Switching conversations in Electron

Build both revisions with the same lockfile and `pnpm install --frozen-lockfile && pnpm build:ui`. Save each `apps/app/dist` outside the checkout before switching. From the candidate root, set `BASE` and `HEAD_DIST` to the two absolute output directories. Use an idle machine on AC power. Each process uses an empty profile and a loopback fixture server. Output goes to stdout as JSON lines.

```sh
runner=apps/app/scripts/thread-switch/electron.mjs
electron=apps/desktop/node_modules/.bin/electron
for block in A1 B1 B2 A2; do
  case "$block" in A*) export DIST="$BASE" ;; B*) export DIST="$HEAD_DIST" ;; esac
  N=50 R=5 "$electron" "$runner" > "$block.log"
  case "$block" in
    ?1) MODE=cold EVICT=1 "$electron" "$runner" > "$block-cold.log" ;;
    ?2) MODE=cold "$electron" "$runner" > "$block-cold.log" ;;
  esac
done
```

The production renderer runs in a 1280 × 850 Electron window with synthetic HTTP and server-sent events. This isolates the shared renderer from the desktop main process and real providers. The driver clicks actual sidebar rows through Chromium's input API. The measurement is a requestAnimationFrame approximation of presentation. DOM probes, storage instrumentation and observers add work on both sides.

- Exclude only the warm-up (`i=0`) from short, live and manual distributions. Report that first manual return separately. Compare 100 → 20 messages and 20 → 1,000 messages at the live end or at message 400. Record history reads on every attempt. A revisit may refresh the cache.
- `selected`, `readable`, `correct` and `sustained` are milliseconds since click. The last is the start of the final uninterrupted correct interval through the observation window (80 ms after first correct, 3,200 ms for delayed reads). Missing values are failed samples. Sort individual successful times and take one-based rank ceil(n × percentile). Include attempts and failures.
- `peak` includes offscreen layout before a mounted target becomes readable. `readingDrift` starts when it becomes readable. Both compare with −36 CSS px. `missing` counts frames where the target stops being visible. Report resets when drift exceeds 4 px. The positive control displaces the view by 48 px for one frame and restores it. Growth adds 240 px above the target.
- Delayed trials append 20 messages while away, let the two-second freshness interval expire and delay message responses by two seconds. Draft samples measure beforeinput to the next frame while three background conversations receive ten updates per second. Verify the draft after switching away and back.
- For live-end trials, `maxBottomGap` records the largest distance from the bottom in CSS pixels across visible target frames, starting at first readability. A value over 2 catches a transient miss even if the scroll position recovers before the window ends.
- Cold trials open 15 distinct short conversations per block without hover. The first block for each build also cycles through them for 100 switches. Heap, DOM nodes, listeners and renderer working set are sampled after forced GC. Keep separate from the repeated two-conversation run.
- `blank` counts samples from destination selection through first readability with no visible message row, skeleton or loading icon in the viewport. `firstBlank` and `skeleton` record their first appearance in milliseconds from click. Check `wrong` separately to catch an old conversation on screen. DOM geometry cannot detect compositor failures.
- Set `HIDDEN=1` to run with a hidden window and emulated focus when sharing a machine. Use the same setting for both builds.
