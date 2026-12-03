import { describe, expect, test } from "vitest";
import { MAX_SVG_OUTPUT_CHARS, sanitizeSvg, svgDataUrl, validateStoredSvg } from "./svg";

const GOOD =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2L2 22h20z" fill="#ff0000" stroke="#000" stroke-width="2"/></svg>';

function rejected(input: string) {
  const result = sanitizeSvg(input);
  if (result.ok) throw new Error(`expected rejection, got ${result.svg}`);
  return result;
}

describe("sanitizeSvg accepts clean artwork", () => {
  test("rebuilds the markup with a fixed root", () => {
    const result = sanitizeSvg(GOOD);
    expect(result).toMatchObject({ ok: true, viewBox: { x: 0, y: 0, width: 24, height: 24 } });
    if (result.ok) {
      expect(result.svg).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path d="M12 2L2 22h20z" fill="#ff0000" stroke="#000" stroke-width="2"/></svg>',
      );
    }
  });

  test("is idempotent and validateStoredSvg only accepts sanitised output", () => {
    const result = sanitizeSvg(GOOD);
    if (!result.ok) throw new Error("expected ok");
    expect(sanitizeSvg(result.svg)).toMatchObject({ ok: true, svg: result.svg });
    expect(validateStoredSvg(result.svg)).toEqual({ ok: true });
    expect(validateStoredSvg(GOOD).ok).toBe(false);
  });

  test("supports shapes, groups, gradients and clip paths by local reference", () => {
    const rich =
      '<?xml version="1.0"?><!-- note --><svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f00"/><stop offset="100%" style="stop-color:#00f;stop-opacity:.5"/></linearGradient><clipPath id="c1"><rect x="0" y="0" width="50" height="50"/></clipPath></defs><g transform="translate(5 5) rotate(10)" clip-path="url(#c1)"><circle cx="20" cy="20" r="10" fill="url(#g1)"/><ellipse cx="60" cy="25" rx="10" ry="5" style="fill:rgb(10,20,30);stroke:#fff"/><line x1="0" y1="0" x2="10" y2="10" stroke="red"/><polygon points="0,0 10,0 5,8" fill="none"/><polyline points="0 0 4 4 8 0" stroke="blue"/></g></svg>';
    const result = sanitizeSvg(rich);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.viewBox).toEqual({ x: 0, y: 0, width: 100, height: 50 });
      expect(result.svg).toContain('fill="url(#g1)"');
      expect(result.svg).toContain('stop-color="#00f"');
      expect(result.svg).toContain('fill="rgb(10,20,30)"');
      expect(sanitizeSvg(result.svg)).toMatchObject({ ok: true, svg: result.svg });
    }
  });

  test("drops unknown elements and attributes silently, including their subtrees", () => {
    const result = sanitizeSvg(
      '<svg viewBox="0 0 10 10" class="x" data-a="1" xmlns:inkscape="urn:x"><title>t</title><metadata><rdf>x</rdf></metadata><style>.a{fill:red}</style><text x="1">hi</text><g inkscape:label="a" class="c"><path d="M0 0L5 5" sodipodi:nodetypes="cc"/><foo><path d="M1 1"/></foo></g><svg><path d="M2 2"/></svg></svg>',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.svg).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10"><g><path d="M0 0L5 5"/></g></svg>',
      );
    }
  });

  test("a missing viewBox is derived from pixel width and height", () => {
    const result = sanitizeSvg(
      '<svg width="30px" height="15"><rect width="30" height="15"/></svg>',
    );
    expect(result).toMatchObject({ ok: true, viewBox: { x: 0, y: 0, width: 30, height: 15 } });
  });

  test("a leading byte-order mark is tolerated", () => {
    expect(sanitizeSvg(`﻿${GOOD}`).ok).toBe(true);
  });

  test("the data URL is percent-encoded markup", () => {
    const url = svgDataUrl("<svg a='1'/>");
    expect(url.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    expect(url).not.toContain("<");
  });
});

const HOSTILE: Array<[string, string]> = [
  ["script element", '<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>'],
  ["mixed-case script", '<svg viewBox="0 0 1 1"><ScRiPt>alert(1)</ScRiPt></svg>'],
  ["prefixed script", '<svg viewBox="0 0 1 1"><x:script>alert(1)</x:script></svg>'],
  [
    "foreignObject",
    '<svg viewBox="0 0 1 1"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject></svg>',
  ],
  ["iframe", '<svg viewBox="0 0 1 1"><iframe src="http://evil"/></svg>'],
  ["embedded image", '<svg viewBox="0 0 1 1"><image href="http://evil/x.png"/></svg>'],
  ["event handler on root", '<svg viewBox="0 0 1 1" onload="alert(1)"/>'],
  ["event handler on a path", '<svg viewBox="0 0 1 1"><path d="M0 0" onclick="x()"/></svg>'],
  ["uppercase event handler", '<svg viewBox="0 0 1 1"><path d="M0 0" ONMOUSEOVER="x()"/></svg>'],
  [
    "animate",
    '<svg viewBox="0 0 1 1"><a><animate attributeName="href" to="javascript:alert(1)"/></a></svg>',
  ],
  ["set", '<svg viewBox="0 0 1 1"><set attributeName="onload" to="x"/></svg>'],
  ["external href", '<svg viewBox="0 0 1 1"><use href="http://evil/a.svg#x"/></svg>'],
  [
    "xlink external href",
    '<svg viewBox="0 0 1 1" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="//evil/a.svg#x"/></svg>',
  ],
  [
    "javascript href",
    '<svg viewBox="0 0 1 1"><a href="javascript:alert(1)"><path d="M0 0"/></a></svg>',
  ],
  [
    "spaced javascript scheme",
    '<svg viewBox="0 0 1 1"><a href="  java\tscript:alert(1)"><path d="M0 0"/></a></svg>',
  ],
  [
    "entity-encoded javascript",
    '<svg viewBox="0 0 1 1"><a href="&#106;avascript:alert(1)"/></svg>',
  ],
  [
    "doctype with entities",
    '<!DOCTYPE svg [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><svg viewBox="0 0 1 1"><path d="M0 0" fill="&b;"/></svg>',
  ],
  [
    "doctype only",
    '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://evil/x.dtd"><svg viewBox="0 0 1 1"/>',
  ],
  ["cdata", '<svg viewBox="0 0 1 1"><![CDATA[<script>x</script>]]></svg>'],
  [
    "stylesheet processing instruction",
    '<?xml-stylesheet href="http://evil/x.css"?><svg viewBox="0 0 1 1"/>',
  ],
  [
    "css url in attribute",
    '<svg viewBox="0 0 1 1"><path d="M0 0" fill="url(http://evil/x)"/></svg>',
  ],
  ["quoted css url", '<svg viewBox="0 0 1 1"><path d="M0 0" fill="url(\'#a\')"/></svg>'],
  [
    "css url in style",
    '<svg viewBox="0 0 1 1"><path d="M0 0" style="fill:url(https://evil/x)"/></svg>',
  ],
  [
    "data url",
    '<svg viewBox="0 0 1 1"><path d="M0 0" fill="url(data:image/png;base64,AAAA)"/></svg>',
  ],
  ["css escape", '<svg viewBox="0 0 1 1"><path d="M0 0" style="fill:\\75rl(http://evil)"/></svg>'],
  ["@import", '<svg viewBox="0 0 1 1"><path d="M0 0" style="x:@import url(http://evil)"/></svg>'],
  [
    "expression()",
    '<svg viewBox="0 0 1 1"><path d="M0 0" style="width:expression(alert(1))"/></svg>',
  ],
];

describe("sanitizeSvg rejects hostile input (nothing is repaired)", () => {
  for (const [name, input] of HOSTILE) {
    test(name, () => {
      expect(rejected(input).code).toBe("VIDEO_EDITOR_SVG_UNSAFE");
    });
  }
});

describe("sanitizeSvg malformed and bounded input", () => {
  test("empty, not svg, unclosed, mismatched and multiple roots are invalid", () => {
    for (const input of [
      "",
      "   ",
      "hello",
      "<html></html>",
      '<svg viewBox="0 0 1 1">',
      '<svg viewBox="0 0 1 1"><g></svg>',
      '<svg viewBox="0 0 1 1"/><svg viewBox="0 0 1 1"/>',
      "<svg",
      '<svg viewBox="0 0 1 1" a=b/>',
    ]) {
      expect(rejected(input).code, input).toBe("VIDEO_EDITOR_SVG_INVALID");
    }
  });

  test("bad attribute values are invalid", () => {
    for (const input of [
      '<svg viewBox="0 0 0 0"/>',
      '<svg viewBox="a b c d"/>',
      '<svg viewBox="0 0 1 1"><path d="alert(1)"/></svg>',
      '<svg viewBox="0 0 1 1"><path d="M0 0" fill="#12"/></svg>',
      '<svg viewBox="0 0 1 1"><rect width="1em;x"/></svg>',
      '<svg viewBox="0 0 1 1"><g transform="evil(1)"/></svg>',
      '<svg viewBox="0 0 1 1"><g id="a"/><g id="a"/></svg>',
      '<svg viewBox="0 0 1 1"><path d="M0 0" fill="url(#missing)"/></svg>',
      '<svg viewBox="0 0 1 1"><path d="M0 0" d="M1 1"/></svg>',
      "<svg><rect/></svg>",
    ]) {
      expect(rejected(input).code, input).toBe("VIDEO_EDITOR_SVG_INVALID");
    }
  });

  test("oversized input, too many nodes, too deep nesting and output over the stored limit are too large", () => {
    expect(rejected(`<svg viewBox="0 0 1 1">${" ".repeat(250_000)}</svg>`).code).toBe(
      "VIDEO_EDITOR_SVG_TOO_LARGE",
    );
    expect(rejected(`<svg viewBox="0 0 1 1">${'<path d="M0 0"/>'.repeat(401)}</svg>`).code).toBe(
      "VIDEO_EDITOR_SVG_TOO_LARGE",
    );
    expect(
      rejected(`<svg viewBox="0 0 1 1">${"<g>".repeat(20)}${"</g>".repeat(20)}</svg>`).code,
    ).toBe("VIDEO_EDITOR_SVG_TOO_LARGE");
    const big = `<svg viewBox="0 0 1 1"><path d="M0 0 ${"L1 1 ".repeat(MAX_SVG_OUTPUT_CHARS / 6 + 100)}"/></svg>`;
    expect(rejected(big).code).toBe("VIDEO_EDITOR_SVG_TOO_LARGE");
    expect(rejected('<svg viewBox="0 0 999999 1"/>').code).toBe("VIDEO_EDITOR_SVG_TOO_LARGE");
  });

  test("never throws on garbage", () => {
    for (const input of [
      "<",
      "<<<>>>",
      "<svg viewBox='0 0 1 1'><",
      "<!--",
      "<?xml",
      "\u0000\u0001",
      "<svg/>".repeat(3),
      "&&&&",
    ]) {
      expect(() => sanitizeSvg(input)).not.toThrow();
    }
  });
});
