import type { Color, PieceSymbol } from 'chess.js';

// Drawn here because the text symbols can't be trusted: many devices show the
// pawn as a black emoji, whatever colour it is given.
const BASE = '<path d="M11 39.5h23v-3.5c0-2.2-1.5-3.5-3.7-3.5H14.7c-2.2 0-3.7 1.3-3.7 3.5z"/>';
const SHAPES: Record<PieceSymbol, string> = {
  p: '<path d="M22.5 9a5.9 5.9 0 0 1 3.9 10.3c1.9.5 3.1 1.5 3.1 2.9h-3.6c.3 4.8 1.9 7.9 4.6 10.3h-16c2.7-2.4 4.3-5.5 4.6-10.3h-3.6c0-1.4 1.2-2.4 3.1-2.9A5.9 5.9 0 0 1 22.5 9z"/>',
  r: '<path d="M12 8.5h5V12h3.3V8.5h4.4V12H28V8.5h5v8l-3.7 3.2 1.2 12.8h-16l1.2-12.8-3.7-3.2z"/><path class="line" d="M15.7 19.7h13.6"/>',
  n: '<path d="M19.5 7.5l3 3.7c7.2.6 11.7 6.6 11.7 15.3 0 2-.2 4-.5 6H15.2c0-4.6 2.6-6.7 5.1-9.2.9-.9 1.3-2 1.1-3.3-2 2-4.3 2.3-5.9 3.3-1.1.7-1.6 2.4-3.1 2.6-1.9.2-3.7-1.9-3.5-3.8.2-2 3.1-5.1 3.9-7.5.7-2.3 1.9-3.8 3.9-4.7z"/><circle class="dot" cx="18.3" cy="15.3" r="1.3"/>',
  b: '<path d="M22.5 10.5c5 3.7 7.6 7.5 7.6 11.4 0 3-1.5 4.9-3.5 5.9l1.7 4.7H16.7l1.7-4.7c-2-1-3.5-2.9-3.5-5.9 0-3.9 2.6-7.7 7.6-11.4z"/><circle cx="22.5" cy="8" r="2.5"/><path class="line" d="M22.5 16.5v7M19.2 20h6.6"/>',
  q: '<path d="M9 15l4.3 11.5c.7 2 1 4 1 6h16.4c0-2 .3-4 1-6L36 15l-6 7.5-.8-11-4.9 10-1.8-11.5-1.8 11.5-4.9-10-.8 11z"/><circle cx="8.8" cy="13.5" r="2.2"/><circle cx="15.6" cy="10" r="2.2"/><circle cx="22.5" cy="8.5" r="2.2"/><circle cx="29.4" cy="10" r="2.2"/><circle cx="36.2" cy="13.5" r="2.2"/>',
  k: '<path d="M21 4h3v2.8h2.8v3H24V14h-3V9.8h-2.8v-3H21z"/><path d="M22.5 13.5c2.6 0 4.2 1.9 4.2 4.3 1.8-1.6 3.7-2.1 5.6-1.6 3.9 1 4.7 5.2 2.8 8.8-1.2 2.3-3.6 4.4-4.1 7.5H14c-.5-3.1-2.9-5.2-4.1-7.5-1.9-3.6-1.1-7.8 2.8-8.8 1.9-.5 3.8 0 5.6 1.6 0-2.4 1.6-4.3 4.2-4.3z"/><path class="line" d="M22.5 18v10"/>',
};

/** A piece as an SVG element; colours come from the classes `piece w` and `piece b`. */
export function drawPiece(type: PieceSymbol, color: Color): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '4 2 37 40');
  svg.setAttribute('class', `piece ${color}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = SHAPES[type] + BASE;
  return svg;
}
