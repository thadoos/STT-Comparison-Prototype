import type { BrowserFamilyId } from "./groups";

const SVG_NS = "http://www.w3.org/2000/svg";

interface Shape {
  tag: "path" | "rect";
  attrs: Record<string, string>;
}

const path = (d: string): Shape => ({ tag: "path", attrs: { d } });

/** Small original line glyphs on a 24 px grid, drawn with `currentColor`. */
const ICONS: Record<BrowserFamilyId, Shape[]> = {
  // Five sound bars of different heights.
  whisper: [path("M4 10v4"), path("M8 7v10"), path("M12 4v16"), path("M16 8v8"), path("M20 11v2")],
  // Three tight bars: the same idea, reduced.
  "distil-whisper": [path("M8 9v6"), path("M12 5v14"), path("M16 9v6")],
  // A crescent moon.
  moonshine: [path("M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z")],
  // A bird's head and beak.
  parakeet: [path("M6 19c0-7 3-13 9-13 3 0 5 2 5 4"), path("M20 10l-3 1"), path("M15 6c-2 3-2 7-1 13")],
  // A microphone.
  "web-speech": [
    { tag: "rect", attrs: { x: "9", y: "3", width: "6", height: "11", rx: "3" } },
    path("M5 11a7 7 0 0 0 14 0"),
    path("M12 18v3"),
  ],
};

/** The glyph for a rail entry, hidden from assistive technology (the label carries the name). */
export function familyIcon(id: BrowserFamilyId): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.classList.add("mb-icon");
  for (const shape of ICONS[id]) {
    const el = document.createElementNS(SVG_NS, shape.tag);
    for (const [k, v] of Object.entries(shape.attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}
