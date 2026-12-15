// Stream E: strict SVG sanitiser for imported graphics. Original work.
//
// POLICY. An SVG is never stored or drawn as given. It is parsed with a small tokenizer
// (no DOM, no browser, so it runs on the server and in tests), checked, and REBUILT from
// an allow-list of elements and attributes. The rebuilt text is what gets stored and
// what the renderer turns into an image, so nothing the input said outside the allow-list
// survives. Rejected (not repaired) inputs are the ones that signal an attack:
//   - script, foreignObject, iframe, object, embed, image, link, meta, video, audio,
//     animate*, set, handler (they can run code, load remote content or mutate the document)
//   - any DOCTYPE / ENTITY declaration, CDATA section or processing instruction other
//     than the leading <?xml ...?> prolog (entity expansion and parser tricks)
//   - any attribute named on* (event handlers)
//   - any href / xlink:href that is not a same-document "#id" fragment
//   - any value containing javascript:, vbscript:, data:, expression(, @import, an
//     entity (&), a CSS escape (\) or url(...) that is not exactly url(#local-id)
// Everything else that is not on the allow-list (title, desc, metadata, style, text, use,
// filter, nested svg, class, data-*, editor namespaces ...) is dropped silently. Gradients
// and clip paths are supported through same-document url(#id) references only, and a
// reference to an id that does not exist is rejected. Size is bounded (input, output,
// node count, depth, per-attribute length). Sanitising is idempotent: the output of
// `sanitizeSvg` sanitises to itself, which `validateStoredSvg` relies on.

export const MAX_SVG_INPUT_CHARS = 200_000;
export const MAX_SVG_OUTPUT_CHARS = 20_000;
export const MAX_SVG_NODES = 400;
export const MAX_SVG_DEPTH = 12;
export const MAX_SVG_ATTRIBUTES = 40;
export const MAX_SVG_ATTRIBUTE_CHARS = 12_000;

export type SvgErrorCode =
  | "VIDEO_EDITOR_SVG_INVALID"
  | "VIDEO_EDITOR_SVG_UNSAFE"
  | "VIDEO_EDITOR_SVG_TOO_LARGE";

export interface SvgViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SvgSanitizeResult =
  | { ok: true; svg: string; viewBox: SvgViewBox; nodes: number }
  | { ok: false; code: SvgErrorCode; reason: string };

const UNSAFE_ELEMENTS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "image",
  "link",
  "meta",
  "video",
  "audio",
  "animate",
  "animatetransform",
  "animatemotion",
  "animatecolor",
  "set",
  "handler",
  "listener",
  "canvas",
  "applet",
  "frame",
  "frameset",
]);

const PRESENTATION = [
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "fill-rule",
  "clip-rule",
  "transform",
  "clip-path",
  "id",
];
const ALLOWED: Record<string, readonly string[]> = {
  svg: ["viewBox", "width", "height", "preserveAspectRatio"],
  g: PRESENTATION,
  path: [...PRESENTATION, "d"],
  rect: [...PRESENTATION, "x", "y", "width", "height", "rx", "ry"],
  circle: [...PRESENTATION, "cx", "cy", "r"],
  ellipse: [...PRESENTATION, "cx", "cy", "rx", "ry"],
  line: [...PRESENTATION, "x1", "y1", "x2", "y2"],
  polyline: [...PRESENTATION, "points"],
  polygon: [...PRESENTATION, "points"],
  defs: [],
  lineargradient: [
    "id",
    "x1",
    "y1",
    "x2",
    "y2",
    "gradientUnits",
    "gradientTransform",
    "spreadMethod",
  ],
  radialgradient: [
    "id",
    "cx",
    "cy",
    "r",
    "fx",
    "fy",
    "gradientUnits",
    "gradientTransform",
    "spreadMethod",
  ],
  stop: ["offset", "stop-color", "stop-opacity"],
  clippath: ["id", "clipPathUnits", "transform"],
};
/** Canonical (camelCase) element names for output. */
const CANONICAL: Record<string, string> = {
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  clippath: "clipPath",
};
/** Style-property names an inline `style="..."` may set (mapped to attributes). */
const STYLE_PROPS = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "fill-rule",
  "clip-rule",
  "stop-color",
  "stop-opacity",
]);

const NUMBER = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?";
const LENGTH = new RegExp(`^${NUMBER}(?:px|%|em|pt|mm|cm|in)?$`);
const PLAIN_NUMBER = new RegExp(`^${NUMBER}$`);
const NUMBER_LIST = /^[\d\s,.eE+-]+$/;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz\d\s,.eE+-]+$/;
const TRANSFORM =
  /^(?:\s*(?:matrix|translate|scale|rotate|skewX|skewY)\s*\(\s*[\d\s,.eE+-]+\)\s*,?)+\s*$/;
const COLOR_FN = /^rgba?\(\s*[\d.%\s,/]+\)$/i;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_NAME = /^[a-zA-Z]{3,20}$/;
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const URL_REF = /^url\(#([A-Za-z][A-Za-z0-9_-]{0,63})\)$/;
const ENUMS: Record<string, readonly string[]> = {
  "stroke-linecap": ["butt", "round", "square"],
  "stroke-linejoin": ["miter", "round", "bevel", "miter-clip", "arcs"],
  "fill-rule": ["nonzero", "evenodd"],
  "clip-rule": ["nonzero", "evenodd"],
  gradientUnits: ["userSpaceOnUse", "objectBoundingBox"],
  clipPathUnits: ["userSpaceOnUse", "objectBoundingBox"],
  spreadMethod: ["pad", "reflect", "repeat"],
};
const PAINT_ATTRIBUTES = new Set(["fill", "stroke", "stop-color"]);
const LENGTH_ATTRIBUTES = new Set([
  "x",
  "y",
  "width",
  "height",
  "rx",
  "ry",
  "cx",
  "cy",
  "r",
  "fx",
  "fy",
  "x1",
  "y1",
  "x2",
  "y2",
  "stroke-width",
  "stroke-miterlimit",
  "stroke-dashoffset",
]);
const OPACITY_ATTRIBUTES = new Set(["opacity", "fill-opacity", "stroke-opacity", "stop-opacity"]);

class Reject extends Error {
  constructor(
    readonly code: SvgErrorCode,
    readonly reason: string,
  ) {
    super(reason);
  }
}
const invalid = (reason: string): never => {
  throw new Reject("VIDEO_EDITOR_SVG_INVALID", reason);
};
const unsafe = (reason: string): never => {
  throw new Reject("VIDEO_EDITOR_SVG_UNSAFE", reason);
};
const tooLarge = (reason: string): never => {
  throw new Reject("VIDEO_EDITOR_SVG_TOO_LARGE", reason);
};

interface SvgNode {
  name: string;
  attributes: Array<[string, string]>;
  children: SvgNode[];
}

function squashUnsafeCharacters(value: string): string {
  let output = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || /\s/u.test(character)) continue;
    output += character;
  }
  return output;
}

/** True when a raw value could smuggle code or a remote reference. */
function hostileValue(value: string): boolean {
  const squashed = squashUnsafeCharacters(value).toLowerCase();
  if (/javascript:|vbscript:|data:|expression\(|@import|&|\\/.test(squashed)) return true;
  const urls = squashed.match(/url\(/g)?.length ?? 0;
  if (urls === 0) return false;
  // Every url( must be the exact same-document form url(#id).
  const local = squashed.match(/url\(#[a-z][a-z0-9_-]{0,63}\)/g)?.length ?? 0;
  return local !== urls;
}

function validColorOrPaint(value: string, allowUrl: boolean): boolean {
  if (value === "none" || value === "currentColor" || value === "transparent") return true;
  if (HEX_COLOR.test(value) || COLOR_FN.test(value)) return true;
  if (allowUrl && URL_REF.test(value)) return true;
  return COLOR_NAME.test(value) && value.toLowerCase() !== "url";
}

const isPercentOrNumber = (value: string) =>
  PLAIN_NUMBER.test(value) || /^\d+(?:\.\d+)?%$/.test(value);

type AttributeCheck = (value: string, bad: () => never) => string;

function validViewBox(value: string, bad: () => never): string {
  if (!NUMBER_LIST.test(value)) return bad();
  const parts = value
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isFinite(part)) ||
    parts[2]! <= 0 ||
    parts[3]! <= 0
  )
    return bad();
  return parts.join(" ");
}

const ATTRIBUTE_CHECKS: Record<string, AttributeCheck> = {
  id: (value, bad) => (ID.test(value) ? value : bad()),
  d: (value, bad) => (PATH_DATA.test(value) ? value : bad()),
  points: (value, bad) => (NUMBER_LIST.test(value) ? value : bad()),
  "stroke-dasharray": (value, bad) => (value === "none" || NUMBER_LIST.test(value) ? value : bad()),
  transform: (value, bad) => (TRANSFORM.test(value) ? value : bad()),
  gradientTransform: (value, bad) => (TRANSFORM.test(value) ? value : bad()),
  "clip-path": (value, bad) => (value === "none" || URL_REF.test(value) ? value : bad()),
  viewBox: validViewBox,
  preserveAspectRatio: (value, bad) =>
    /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max))(?: (?:meet|slice))?$/.test(value) ? value : bad(),
  offset: (value, bad) => (isPercentOrNumber(value) ? value : bad()),
};

/** Validates one allow-listed attribute value; returns the value to store. */
function checkAttribute(element: string, name: string, raw: string): string {
  const value = raw.trim();
  if (value.length > MAX_SVG_ATTRIBUTE_CHARS) tooLarge(`Attribute ${name} is too long.`);
  const bad = (): never => invalid(`Attribute ${name} on <${element}> has an unsupported value.`);
  const check = ATTRIBUTE_CHECKS[name];
  if (check) return check(value, bad);
  const enumeration = ENUMS[name];
  if (enumeration) return enumeration.includes(value) ? value : bad();
  if (PAINT_ATTRIBUTES.has(name))
    return validColorOrPaint(value, name !== "stop-color") ? value : bad();
  if (OPACITY_ATTRIBUTES.has(name)) return isPercentOrNumber(value) ? value : bad();
  if (LENGTH_ATTRIBUTES.has(name)) return LENGTH.test(value) ? value : bad();
  return bad();
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function parseTree(source: string): { root: SvgNode; nodes: number } {
  const s = source.replace(/^﻿/, "");
  const length = s.length;
  if (/<!doctype|<!entity|<!\[cdata\[/i.test(s))
    unsafe("DOCTYPE, ENTITY and CDATA are not allowed.");
  let index = 0;
  let nodes = 0;
  let root: SvgNode | null = null;
  // Each stack entry is a parsed element; node is null while inside a dropped subtree.
  const stack: Array<{ name: string; node: SvgNode | null }> = [];
  const ids = new Set<string>();
  const refs: string[] = [];

  const skipSpace = () => {
    while (index < length && /\s/.test(s[index]!)) index += 1;
  };

  while (index < length) {
    const open = s.indexOf("<", index);
    if (open === -1) break;
    index = open;
    if (s.startsWith("<!--", index)) {
      const end = s.indexOf("-->", index + 4);
      if (end === -1) invalid("Unterminated comment.");
      index = end + 3;
      continue;
    }
    if (s.startsWith("<!", index)) unsafe("Declarations are not allowed.");
    if (s.startsWith("<?", index)) {
      const end = s.indexOf("?>", index + 2);
      if (end === -1) invalid("Unterminated processing instruction.");
      const body = s.slice(index + 2, end);
      if (!/^xml(?:\s|$)/i.test(body) || root !== null || stack.length > 0) {
        unsafe("Processing instructions are not allowed.");
      }
      index = end + 2;
      continue;
    }
    if (s.startsWith("</", index)) {
      const end = s.indexOf(">", index);
      if (end === -1) invalid("Unterminated closing tag.");
      const name = s.slice(index + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== name) invalid("Mismatched closing tag.");
      index = end + 1;
      continue;
    }
    // Start tag.
    index += 1;
    const nameMatch = /^[A-Za-z_][\w:.-]*/.exec(s.slice(index, index + 80));
    if (!nameMatch) invalid("Malformed tag.");
    const rawName = nameMatch![0];
    index += rawName.length;
    const local = (
      rawName.includes(":") ? rawName.slice(rawName.lastIndexOf(":") + 1) : rawName
    ).toLowerCase();
    if (UNSAFE_ELEMENTS.has(local)) unsafe(`<${local}> is not allowed.`);
    const attributes = new Map<string, string>();
    let selfClosing = false;
    for (;;) {
      skipSpace();
      if (index >= length) invalid("Unterminated tag.");
      if (s[index] === ">") {
        index += 1;
        break;
      }
      if (s[index] === "/" && s[index + 1] === ">") {
        selfClosing = true;
        index += 2;
        break;
      }
      const attributeMatch = /^[^\s=/>"'<]+/.exec(s.slice(index, index + 120));
      if (!attributeMatch) invalid("Malformed attribute.");
      const attributeName = attributeMatch![0];
      index += attributeName.length;
      skipSpace();
      if (s[index] !== "=") invalid("Attributes need a value.");
      index += 1;
      skipSpace();
      const quote = s[index];
      if (quote !== '"' && quote !== "'") invalid("Attribute values must be quoted.");
      const close = s.indexOf(quote!, index + 1);
      if (close === -1) invalid("Unterminated attribute value.");
      const value = s.slice(index + 1, close);
      index = close + 1;
      if (attributes.has(attributeName)) invalid("Duplicate attribute.");
      if (attributes.size >= MAX_SVG_ATTRIBUTES) tooLarge("Too many attributes on one element.");
      if (value.includes("<")) invalid("Attribute values may not contain <.");
      attributes.set(attributeName, value);
    }
    // Hostile content check on every attribute of every element, kept or dropped.
    for (const [attributeName, value] of attributes) {
      const lowerName = attributeName.toLowerCase();
      const attributeLocal = lowerName.includes(":")
        ? lowerName.slice(lowerName.lastIndexOf(":") + 1)
        : lowerName;
      if (/^on[a-z]/.test(attributeLocal)) unsafe("Event handler attributes are not allowed.");
      if (attributeLocal === "href" && !/^#[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value.trim())) {
        unsafe("External or script references are not allowed.");
      }
      if (hostileValue(value)) unsafe(`Attribute ${attributeName} carries a forbidden value.`);
    }
    const parent = stack[stack.length - 1];
    const parentDropped = parent !== undefined && parent.node === null;
    const allowed = ALLOWED[local];
    const isRoot = stack.length === 0;
    let node: SvgNode | null = null;
    const nameOk = !rawName.includes(":") && allowed !== undefined;
    if (!parentDropped && nameOk && (isRoot ? local === "svg" : local !== "svg")) {
      if (isRoot && root !== null) invalid("More than one root element.");
      nodes += 1;
      if (nodes > MAX_SVG_NODES) tooLarge("Too many elements.");
      node = { name: CANONICAL[local] ?? local, attributes: [], children: [] };
      const kept = new Map<string, string>();
      const allow = (allowed ?? []) as readonly string[];
      const collectStyle = (value: string) => {
        for (const declaration of value.split(";")) {
          const colon = declaration.indexOf(":");
          if (colon === -1) continue;
          const property = declaration.slice(0, colon).trim().toLowerCase();
          if (!STYLE_PROPS.has(property)) continue;
          if (
            allow.includes(property) ||
            (property === "stop-color" && allow.includes("stop-color"))
          )
            kept.set(property, checkAttribute(local, property, declaration.slice(colon + 1)));
        }
      };
      const addId = (value: string) => {
        if (ids.has(value)) invalid("Duplicate id.");
        ids.add(value);
      };
      // Inline style first so explicit attributes... lose to it as in CSS.
      for (const [attributeName, value] of attributes) {
        if (attributeName.toLowerCase() === "style" && local !== "svg") collectStyle(value);
      }
      for (const [attributeName, value] of attributes) {
        if (!allow.includes(attributeName)) continue;
        if (kept.has(attributeName)) continue;
        kept.set(attributeName, checkAttribute(local, attributeName, value));
      }
      for (const [attributeName, value] of kept) {
        if (attributeName === "id") addId(value);
        const reference = URL_REF.exec(value);
        if (reference) refs.push(reference[1]!);
        node.attributes.push([attributeName, value]);
      }
      if (isRoot) root = node;
      else parent!.node!.children.push(node);
    }
    if (!selfClosing) {
      stack.push({ name: rawName, node });
      if (stack.length > MAX_SVG_DEPTH) tooLarge("Elements are nested too deeply.");
    }
  }
  if (stack.length > 0) invalid("Unclosed element.");
  if (!root) invalid("No <svg> root element.");
  for (const reference of refs)
    if (!ids.has(reference)) invalid("A paint or clip reference points at a missing id.");
  return { root: root!, nodes };
}

function numberOf(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(px)?$/.exec(value.trim());
  return match ? Number(match[1]) : null;
}

function serialize(node: SvgNode): string {
  const attributes = node.attributes
    .map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`)
    .join("");
  if (node.children.length === 0) return `<${node.name}${attributes}/>`;
  return `<${node.name}${attributes}>${node.children.map(serialize).join("")}</${node.name}>`;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Parses, checks and rebuilds an SVG. Never throws; inspect `ok`. */
export function sanitizeSvg(input: string): SvgSanitizeResult {
  try {
    if (typeof input !== "string" || input.trim().length === 0) invalid("The SVG is empty.");
    if (input.length > MAX_SVG_INPUT_CHARS) tooLarge("The SVG file is too large.");
    const { root, nodes } = parseTree(input);
    const attribute = (name: string) => root.attributes.find(([key]) => key === name)?.[1];
    let viewBox: SvgViewBox;
    const rawViewBox = attribute("viewBox");
    if (rawViewBox) {
      const [x, y, width, height] = rawViewBox.split(" ").map(Number) as [
        number,
        number,
        number,
        number,
      ];
      viewBox = { x: round(x), y: round(y), width: round(width), height: round(height) };
    } else {
      const width = numberOf(attribute("width"));
      const height = numberOf(attribute("height"));
      if (width === null || height === null || width <= 0 || height <= 0)
        return invalid("The SVG needs a viewBox or a pixel width and height.");
      viewBox = { x: 0, y: 0, width: round(width), height: round(height) };
    }
    if (viewBox.width > 100_000 || viewBox.height > 100_000)
      tooLarge("The SVG canvas is too large.");
    const aspect = attribute("preserveAspectRatio");
    const rebuilt: SvgNode = {
      name: "svg",
      attributes: [
        ["xmlns", "http://www.w3.org/2000/svg"],
        ["viewBox", `${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`],
        ["width", String(viewBox.width)],
        ["height", String(viewBox.height)],
        ...(aspect ? ([["preserveAspectRatio", aspect]] as Array<[string, string]>) : []),
      ],
      children: root.children,
    };
    const svg = serialize(rebuilt);
    if (svg.length > MAX_SVG_OUTPUT_CHARS)
      tooLarge("The sanitised SVG is larger than the stored limit.");
    return { ok: true, svg, viewBox, nodes };
  } catch (error) {
    if (error instanceof Reject) return { ok: false, code: error.code, reason: error.reason };
    return { ok: false, code: "VIDEO_EDITOR_SVG_INVALID", reason: "The SVG could not be read." };
  }
}

/** The data URL the renderer loads. Callers must pass sanitised markup only. */
export function svgDataUrl(sanitizedSvg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitizedSvg)}`;
}

const storedCache = new Map<string, boolean>();

/**
 * True when `stored` is exactly what the sanitiser would produce. A document validator
 * uses it so markup written by any route other than the operations is still checked.
 */
export function validateStoredSvg(
  stored: string,
): { ok: true } | { ok: false; code: SvgErrorCode } {
  const cached = storedCache.get(stored);
  if (cached === true) return { ok: true };
  const result = sanitizeSvg(stored);
  if (!result.ok) return { ok: false, code: result.code };
  if (result.svg !== stored) return { ok: false, code: "VIDEO_EDITOR_SVG_UNSAFE" };
  if (storedCache.size >= 64) storedCache.clear();
  storedCache.set(stored, true);
  return { ok: true };
}
