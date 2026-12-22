# Wardy on the dashboard: walking, clicks and the hole

Wardy is Warden's mascot: a 16×16 pixel mole in reading glasses. On the dashboard one Wardy lives on every
page. He walks around on blank space, reacts when the vault does something real, and reacts when you click him.

This page explains everything he does, how it works, and how to change it. For his looks (the sprite, the
palette, the logo) see [DESIGN.md](DESIGN.md#wardy-the-mascot).

- [What you see](#what-you-see)
- [Clicking Wardy](#clicking-wardy)
- [How the walk works](#how-the-walk-works)
- [How a click works](#how-a-click-works)
- [The dig, step by step](#the-dig-step-by-step)
- [Vault reactions](#vault-reactions)
- [Rules that always hold](#rules-that-always-hold)
- [Accessibility and reduced motion](#accessibility-and-reduced-motion)
- [Files](#files)
- [Settings you can change](#settings-you-can-change)
- [Adding a new click reaction](#adding-a-new-click-reaction)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)

---

## What you see

- **Where he starts.** On the printer page he sits on top of the printer. On other pages he starts in the free
  spot nearest the top right of the content.
- **Walking.** Every 3 to 8 seconds he walks to a random free spot no more than 45 cells away, so his walks stay
  short. He moves in 4px pixel steps, about 11 a second, swapping between two foot frames.
- **Blinking.** While calm he blinks once every 5 seconds.
- **Getting out of the way.** When the page changes (new receipts, a window resize, an open panel), he checks
  that he is still on blank space. If not, he hops to the nearest free spot.
- **Reacting to the vault.** He hops and shows a face when something real happens: happy when a payment is
  paid, stern when one is refused, thinking while one waits for you.
- **Reacting to clicks.** Click him and he stops and does one of four things, picked at random (next section).

## Clicking Wardy

When you click him, he stops walking at once and does **one** of these, picked at random with equal chances:

| Reaction | What happens | How long |
|---|---|---|
| **Look left** | His pupils move to the left of his glasses and his head shifts one pixel left. Then he looks ahead again. | 1.2 to 2.2 s, random |
| **Look right** | The same, to the right. | 1.2 to 2.2 s, random |
| **Blink** | He blinks **twice or three times** (random, half the time each), then pauses. | about 1.0 s (two blinks) or 1.3 s (three) |
| **Dig a hole** | He digs a hole in the blank space under him, goes down into it, and the hole closes. After a while he digs out of a **different** blank spot and walks off. | about 5.5 to 9 s in all |

After any reaction he stays still for another 0.6 to 2 seconds (random), then starts walking again.

Details:

- **One thing at a time.** Clicks while he is busy with a reaction are ignored.
- **On the printer he does not dig** (there is no ground there). On the printer page, until he climbs down,
  a click picks one of the other three.
- **Underground he can't be clicked:** there is nothing there to click.
- **Where he comes up** is random as well: any free spot on the page, preferring one you can see right now.
  With none in view, any free spot on the page; if the page has no room at all, the same place he went down.
  Underground he can come up anywhere, even in a space he couldn't walk to.

## How the walk works

The page is turned into a grid, and he only walks on free cells of it.

1. **Measure** (`measure()` in `roam.js`). Every piece of content that he must not touch is collected as a
   rectangle in page pixels:
   - each line of text (measured with a DOM `Range`, so the empty space after a short line stays free),
   - every painted box: anything with a background colour or a shadow (cards, receipts, the printer),
   - every control: `a, button, input, textarea, code, pre, svg, img, .tab, .badge`,
   - the top bar, and the sidebar: its whole column on wide screens (folded or not), and on phones the
     drawer, but only while it's open.
2. **Grid** (`buildGrid()` in `roam-grid.js`). The page is cut into 16px cells. A cell is **blocked** if any
   rectangle, grown by a **12px margin**, touches it. Wardy is 64×64px, which is 4×4 cells. A **spot** is a
   cell where his whole 4×4 body fits on free cells. For each spot the grid also counts how many spots are
   connected to it (its "room"), so he doesn't start in a small nook.
3. **Plan** (`plan()`). Pick a random spot within 45 steps (`randomSpot()`), then the shortest path to it over
   free spots (`findPath()`, breadth first, so the path only goes up, down, left and right).
4. **Walk** (`tick()`). Every 90ms he moves 4px towards the next corner of the path and swaps his feet.
   At the end he stands still for 3 to 8 seconds, then plans again.
5. **Stay correct.** A `MutationObserver`, a `ResizeObserver`, window resizes, the end of page animations and
   a class change on `<body>` (folding the sidebar, or opening the phone drawer) all trigger a new
   measurement, at most once every 200ms. The `<body>` one matters on screens wider than about 1470px: there
   folding the sidebar slides the page sideways without resizing it, so nothing else would notice. If the content is unchanged, nothing happens. If
   something now covers him or his path, he stops and jumps to the nearest free spot.
6. **Leaving the printer** (`climbDown()`). From his seat he moves straight up-and-across or across-and-up to
   the nearest free spot, only if that straight move touches nothing.

## How a click works

The click listener is on his SVG (`svg.addEventListener("click", act)` in `roam.js`). Only the SVG takes
clicks: the box around him keeps `pointer-events: none`.

`act()` is an `async` function:

1. **Guard.** If a reaction is already running, if he isn't placed, or if he is hidden, it returns.
2. **Stop.** It cancels his walking timer, clears any half-finished vault reaction (the hop and its timer),
   drops the rest of his path, puts his feet together and sets his face to calm.
3. **Pick.** `ACTS = ["left", "right", "blink", "dig"]`; on the printer, `"dig"` is left out. One entry is
   picked with `Math.random()`.
4. **Run** the reaction, waiting between steps with `await wait(ms)`.
5. **Finish.** It clears the reaction, asks for a fresh measurement (the page may have changed meanwhile), and
   schedules his next walk 0.6 to 2 seconds later.

**The `acting` id.** Each click gets a new id, stored in `acting` (0 means none). After every wait, the code
checks that `acting` still holds its id. `cancelAct()` sets it to 0, so a reaction cancelled mid-way stops
cleanly at its next step and never moves or shows him again. Reactions are cancelled when:

- you open another page (`arrive()` with a new route), so he starts fresh on the new page,
- "reduce motion" is switched on in the system settings.

**While a reaction runs:**

- `next()` schedules nothing, so his walk can't start in the middle of it.
- `remeasure()` updates the grid but doesn't move him. It also clears the page fingerprint, so the measurement
  after the reaction compares fully and moves him if the page changed under him.
- `react()` (a vault event) is skipped.

**Faces.** The face is chosen by the SVG's `data-mood` attribute. Each face is a group of pixels
(`<g class="f f-…">`), and CSS shows the one that matches:

| `data-mood` | Face shown | Used for |
|---|---|---|
| `calm` | `f-calm`, plus the 5-second blink | normal |
| `happy`, `stern`, `thinking` | their own face | vault reactions |
| `left` / `right` | `f-left` / `f-right`, head shifted 4px | looking |
| `blink` | `f-blink` (eyes shut) | blinking on click |
| `open` | `f-calm` without the 5-second blink | between click blinks, so the automatic blink can't land in the middle |

The eye rows are in `WARDY_EYES` in `sprites.js`. Each face replaces row 5 (brows) and row 7 (eyes) of the
16×16 sprite. In row 7 each lens is three pixels (`E P E` = lens, pupil, lens for calm). Looking left moves
each pupil to the first pixel (`P E E`), looking right to the last (`E E P`).

## The dig, step by step

The dig is driven by a `data-act` attribute on the roamer box (`<div class="roamer">`). `roam.js` decides
**when** each step starts; `style.css` decides **what it looks like**.

The roamer box holds two things, in this order:

```
<div class="roamer" data-act="…">        64×64, positioned on the page
  <svg class="sprite hole">              the hole: 14×5 pixels, drawn 56×20px
  <div class="body">                     a 64×64 box that clips him while he goes in or out
    <svg class="wardy">                  Wardy
```

The hole comes first, so Wardy is drawn on top of it. It is centred under him, with its middle line on his
bottom edge (`left: 4px; top: 54px`). Its lower 10px sticks out below his box, which is still inside the 12px
blank margin that the grid keeps around all content, so the hole never covers text.

| Step (`data-act`) | Time | Hole | Wardy |
|---|---|---|---|
| `dig` | 900 ms (`DIG_MS`) | appears and grows from ¼ size in 4 pixel steps (0.5 s) | shuffles left and right by 4px, five times a second |
| `sink` | 650 ms (`SINK_MS`) | stays open | slides down 64px in 8 steps (0.6 s); the `.body` box clips him at his bottom edge, so he goes into the hole |
| `gone` | 2.5 to 6 s, random | closes in 4 steps (0.5 s) | hidden |
| (move) | instant | | `surface()` moves the roamer box to a new random spot while he is hidden |
| `rise` | 950 ms (`RISE_MS`) | opens again at the new spot (0.5 s) | after 0.3 s, climbs up 64px in 8 steps (0.6 s), clipped the same way |
| `out` | 500 ms (`CLOSE_MS`) | closes in 4 steps | standing |
| (none) | | hidden | calm; walks again after 0.6 to 2 s |

All animations use `steps()`, so they move in whole pixel jumps like the rest of the pixel art.

The hole sprite (`HOLE` in `sprites.js`) uses `O` (ink) inside and two earth browns from the palette for the
rim: `D` (earth, `#6B5137`) and `B` (loose earth, `#8A6A48`).

```
...BDDDDDDB...
.BDOOOOOOOODB.
BDOOOOOOOOOODB
.BDOOOOOOOODB.
...BDDDDDDB...
```

**Where he comes up** (`surface()` in `roam.js`, `anySpot()` in `roam-grid.js`). `anySpot(grid, random,
within)` takes the free spots whose whole body fits inside `within` (here, the part of the page on screen) and
picks one at random. With none on screen it picks from every free spot. With none at all it returns `null`, and
he comes up where he went down. Unlike his walk, this needs no path: he tunnels.

## Vault reactions

`app.js` sends every vault event to both Wardys: the one in the top bar and the roamer (`roamer.react(mood)`).
`happy` when paid, `stern` when refused, `thinking` while a payment waits for approval. The roamer hops, shows
the face for 2.6 s (`REACT_MS`), and holds his walk until it's over.

If the roamer is busy with a click reaction (or underground), he skips that vault reaction. The top-bar Wardy
still shows it, so it isn't lost.

## Rules that always hold

- He only ever stands, walks, digs or comes up on **blank space**: never on text, cards, buttons or the menu.
- The hole stays inside the blank margin around his body.
- Only his own pixels take clicks; nothing on the page is ever blocked by him.
- He is drawn above the page, but under the top bar, the phone menu and the toasts.
- One reaction at a time. A new page or reduced motion cancels a running one at once.
- Every choice is random: which reaction, how long he looks, two or three blinks, how long he stays
  underground, where he comes up, and how long he waits before walking. All use `Math.random()`; nothing
  follows a fixed pattern.

## Accessibility and reduced motion

- Wardy is decoration. The roamer is `aria-hidden="true"`, and clicking him does nothing that matters for using
  Warden, so he isn't focusable and has no keyboard shortcut. Every real action on the dashboard has its own
  button.
- With **reduce motion** turned on in the system (`prefers-reduced-motion: reduce`):
  - he doesn't walk; he sits at his start,
  - all CSS animations are switched off (the general rule in `style.css`),
  - a click still works. Looking and blinking show their faces. A dig becomes: standing by a hole, gone, then
    standing by a hole at another spot. The extra rules at the end of `style.css` hide him and the hole at the
    right moments, because without animations the "slide down" and "close" steps would leave them visible,
  - switching reduce motion on while a reaction runs cancels it.
- The page has a strict Content-Security-Policy (`style-src 'self'`). Every style is in `style.css`. The script
  only sets `left` and `top` through `element.style`, which the policy allows.

## Files

| File | What it has |
|---|---|
| `web/js/roam.js` | `createRoamer(main)`: measuring the page, walking, the click reactions (`act`, `cancelAct`, `surface`), vault reactions. Constants at the top. |
| `web/js/roam-grid.js` | Pure functions, no DOM: `buildGrid`, `freeAt`, `nearestSpot`, `findPath`, `randomSpot`, `anySpot`, `sweepClear`. Types in `roam-grid.d.ts`. |
| `web/js/wardy.js` | `wardy()` builds his SVG with every face (`calm`, `happy`, `stern`, `thinking`, `blink`, `left`, `right`) and the three foot frames. `react()` for the hop. |
| `web/js/sprites.js` | `WARDY`, `WARDY_EYES` (including `left` and `right`), `WARDY_FEET`, `HOLE`, the palette `PAL`. |
| `web/style.css` | The "Wardy" block: faces, the roamer, the hole and the dig steps. The "motion" block: the keyframes `dig`, `sink`, `rise`, `hole-open`, `hole-close`. Reduced-motion rules near the end. |
| `web/js/app.js` | Creates the one roamer (`createRoamer(main)`), calls `arrive()` after each render and `react()` on vault events. |
| `app/test/roam.test.ts` | Tests for the grid functions, including `anySpot`. |

### `createRoamer(main)` API

| Call | When | What it does |
|---|---|---|
| `createRoamer(main)` | once, at start | Adds the roamer to `<body>` and starts watching `main`. Returns `{ arrive, react }`. |
| `arrive(route)` | after every render | A new route resets him to the page's start (and cancels a click reaction). The same route only re-measures. |
| `react(mood)` | on a vault event | Hop and show the mood for 2.6 s, then carry on. Skipped while a click reaction runs. |

## Settings you can change

All in `web/js/roam.js` unless noted.

| Setting | Now | Effect |
|---|---|---|
| `ACTS` | `left, right, blink, dig` | The click reactions. Each entry has the same chance; list one twice to make it twice as likely. |
| `DIG_MS` | 900 | How long he digs before going down. |
| `SINK_MS` | 650 | Time for going down. Keep it longer than the `sink` animation (0.6 s). |
| `CLOSE_MS` | 500 | Time for the hole to close after he climbs out. Matches `hole-close` (0.5 s). |
| `RISE_MS` | 950 | Time for the hole to open and him to climb out. Keep it at least the `rise` delay plus its length (0.3 + 0.6 s). |
| underground time | `rand(2500, 6000)` in `act()` | How long he stays underground. |
| look time | `rand(1200, 2200)` in `act()` | How long he looks left or right. |
| blink count | `Math.random() < 0.5 ? 2 : 3` in `act()` | Two or three blinks. |
| blink speed | 130 ms shut, 170 ms open, in `act()` | How fast he blinks. |
| wait before walking | `600 + random × 1400` ms, end of `act()` | After any reaction. |
| `STEP`, `TICK_MS` | 4 px, 90 ms | Walking speed. |
| `REACT_MS` | 2600 | How long a vault reaction lasts. |
| `MARGIN` (`roam-grid.js`) | 12 px | Blank margin kept around all content. The hole relies on it: it sticks out 10px below him. |
| hole size and place | `HOLE` rows in `sprites.js`, `.roamer .hole` in `style.css` | If you make the hole bigger, keep it inside `MARGIN`. |

If you change an animation length in `style.css`, change the matching time in `roam.js`, or the next step will
start before the animation ends.

## Adding a new click reaction

Example: a "wave".

1. **Art.** For a new face, add rows to `WARDY_EYES` in `sprites.js` and the name to the face list in `wardy()`
   (`wardy.js`), then a CSS rule: `.wardy[data-mood="wave"] .f-wave { display: inline; }`. For a whole-body
   animation, add a `data-act` value with its own keyframes, the way the dig does.
2. **Choice.** Add `"wave"` to `ACTS` in `roam.js`. If it makes no sense on the printer, leave it out in the
   `can` filter in `act()`.
3. **Steps.** Add a branch in `act()`:
   ```js
   } else if (kind === "wave") {
     mood("wave");
     await wait(1500);
   }
   ```
   After every `await`, check `live()` before changing anything on screen, so a cancelled reaction stops.
4. **Reduced motion.** Check that it still looks right with animations off.
5. **Test** it on the dashboard (next section).

## Testing

**Automated.** The grid functions are tested in `app/test/roam.test.ts`, including `anySpot`: it must give a
free spot, inside the view when possible, even somewhere he couldn't walk to, and none when the page is full.

```
npm test            # needs Node 22.18 or newer
npx tsc --noEmit    # type check, including roam-grid.d.ts
```

**By hand**, on the dashboard (`npm run dashboard`, then open the printed link):

1. Click him several times. Within a few clicks you should see each of the four reactions, in no fixed order.
2. Click him while he is busy: nothing new should start.
3. During a dig, switch to another page: he should appear at the new page's start, standing, with no hole.
4. Watch where he comes up: always on blank space, in view if there is room.
5. Turn on "reduce motion" in your system settings, reload, and click him: faces change, and a dig shows him
   by a hole, then gone, then by a hole somewhere else, with no animation.

To force one reaction while testing, run this in the browser console before clicking. The first
`Math.random()` call after a click picks the reaction: below 0.25 = left, 0.25 to 0.5 = right, 0.5 to 0.75 =
blink, 0.75 and above = dig (on the printer, where dig is left out, the three others split the range in thirds).

```js
const real = Math.random; let n = 0;
Math.random = () => (n++ === 0 ? 0.9 : real());   // 0.9 → dig
setTimeout(() => (Math.random = real), 15000);    // put it back
```

## Troubleshooting

| Problem | Likely cause |
|---|---|
| Clicking him does nothing | A reaction is still running: wait for it to end. Otherwise, check the browser console for errors. |
| He never digs | He is on the printer, where digging is left out. Wait until he climbs down, or try another page. |
| The hole covers some text | Something on the page isn't measured as content (for example text drawn as a background image). Add its selector to `SOLID` in `roam.js`. |
| He comes up and then jumps | The page changed while he was underground. After the reaction he moves to the nearest free spot. Expected. |
| A step starts before its animation ends | An animation length in `style.css` was changed without the matching time in `roam.js`. |
| He doesn't move at all | "Reduce motion" is on, the tab is hidden, or the page has no free spot (common on phones). |
