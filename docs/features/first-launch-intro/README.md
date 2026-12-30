# First launch intro

`firstLaunchIntro` (Cloud and self-hosted, off). Owner: benjaminshafii.

The first time someone opens the desktop app, a short film plays in the dithered blue of the home page. The picture stays in pixels throughout, like a hologram, and the odd square drops out. Each line gets one camera move, which dissolves into the next:

- OpenWork is where you work: a low glide over a desk, with a terminal typing on the screen
- OpenWork is where you chat: two towers signal across the dunes and a paper plane carries the message
- OpenWork is where you play: a piano the size of a coastline. Moving the pointer plays the keys under it; left alone, it plays itself
- OpenWork is where you share: paper planes over dunes

It ends on the OpenWork mark, then dissolves outwards from the chat box of the app that started behind it. It takes about 20 seconds. Skip or Escape ends it at once and leaves the cursor in the chat box.

The shots are drawn live in a worker, with no video or image files. Detail drops by itself on a slower computer. Each shot has its own `*.glsl.ts` file. The dithering in `print.glsl.ts` follows `HomeFold` in `ee/apps/landing/components/home-fold.tsx`.

![The five shots in light and dark](intro.png)

## Who sees it

Only a desktop profile with no saved preferences, once. It does not play when:

- the switch is off, or its answer takes more than four seconds
- the person has already clicked or typed
- the organization uses its own name or logo
- the computer asks for reduced motion, or cannot draw it (no WebGL 2)

It never holds up startup: the app starts behind it. If the app is not usable when the mark forms, the intro waits there and shows the startup status. If startup fails, the intro closes and the usual recovery screen appears.

## Try it

In a development build, run `window.__openworkControl.execute("eval.first_launch_intro.play")`. It plays over the current screen, any number of times.

Turning the switch off stops it for new profiles. Nothing else changes and nothing needs cleaning up.
