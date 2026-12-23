# Chess camera

There are two versions:

- **Chess by voice** (`talk/`): say your move, hear Claude's. Showing the board to
  the camera is optional: any angle, no corners to set. It runs as a page inside
  Claude, on the player's own Claude account, so there is no API key. Build it with
  `npm run build:talk` and publish `dist-talk` as a Claude artifact that may use
  `sample` (with images), `tts`, `speech` and `camera`.
- **The camera version** (everything below): the phone sits on a stand and follows
  a real board move by move.

Play chess against Claude on a real board. Your phone's camera reads your moves,
and the page tells you which piece to move for Claude. With voice on, it tells
you out loud and you can talk back.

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
4. On Claude's turn, move the piece the arrow shows. The camera checks it.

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
| `src/engine.ts` | Talks to the chess engine, which runs on the phone |
| `src/opponent.ts` | Easy, medium, hard: which of the engine's moves are allowed |
| `src/claude.ts` | Lets Claude pick one of those moves and comment on the game |
| `src/speech.ts` | Talks and listens with the browser's own speech tools |
| `src/spoken.ts` | Understands spoken moves and orders |
| `src/look.ts` | Matches a photo of a board with the game |
| `src/main.ts` | Camera, corner tapping and the page itself |
| `test/sim.ts` | Draws a fake 3D board, so tests can play whole games |

```bash
npm test
```

## Claude's comments

Without a key, the chess engine plays by itself and stays quiet. With a
[Claude API key](https://platform.claude.com/settings/keys), typed in under
"Claude's comments", Claude chooses from the engine's shortlist and talks about
the game. The key is kept in that browser's storage and sent only to Anthropic.
Give it its own spending limit, and use Forget key on a shared phone.

## Voice

Tap **Turn voice on** during a game. Claude's moves are read aloud, and with a key
you can talk: ask why it moved there, ask for a hint, say "take that back", or
just chat. Tap the button to cut Claude off.

- Use Safari on iPhone and Chrome on Android, in a normal tab.
- The microphone opens when Claude stops talking. On Android it closes again after
  about 12 quiet seconds, because Android beeps each time it opens; tap to talk.
- Listening while Claude talks is off on Android by default (see "Claude's
  comments") and not possible on iPhone.
- The browser turns speech into text, which can mean sending the sound to Google
  or Apple. Claude only gets the text.

## Licences

`public/engine` holds an unmodified build of
[Stockfish.js](https://github.com/nmrugg/stockfish.js), under the GPL-3.0.
