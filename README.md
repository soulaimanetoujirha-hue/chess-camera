# Chess camera

Play chess on a real board while your phone watches. This is step 1: the camera
follows the game and shows every move, like `e2 – e4`.

## Open it

<https://soulaimanetoujirha-hue.github.io/chess-camera/> - every push publishes it
again once the tests pass. The camera picture stays on your phone.

## Run it on your computer

```bash
npm install
npm run dev
```

Open the `https://…` **Network** address on your phone, on the same Wi-Fi as the
computer. The phone warns about the certificate because it is made locally;
continue anyway. Phones only allow the camera on https pages.

1. Set up the pieces. Put the phone on a stand, as high as you can, looking down
   at the board (within about 45° of straight down).
2. Tap the four corners of the squares, in any order.
3. Check that a1 is at White's left corner, then play. Take your hand away after
   each move; it shows up about a second later.

When castling, move the king first. Otherwise the rook's move counts as a move.

## How it works

The app never recognises pieces. The start position is known, so after each move
it compares the board with how it looked before, and picks the legal move that
best explains what changed.

| File | Job |
| --- | --- |
| `src/geometry.ts` | Maps the tapped corners to squares; finds where the camera is |
| `src/vision.ts` | Finds what changed; scores every legal move against it |
| `src/tracker.ts` | Follows the game: waits for hands to leave, plays, undoes |
| `src/main.ts` | Camera, corner tapping and the page itself |
| `test/sim.ts` | Draws a fake 3D board, so tests can play whole games |

```bash
npm test
```
