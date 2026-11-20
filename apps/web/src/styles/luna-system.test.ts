import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function readProjectFile(relative: string): string {
  const file = [
    resolve(process.cwd(), `apps/web/${relative}`),
    resolve(process.cwd(), relative),
  ].find((candidate) => existsSync(candidate));
  if (!file) throw new Error(`missing ${relative}`);
  return readFileSync(file, 'utf8');
}

const css = readProjectFile('src/styles/luna-system.css').replace(/\/\*[\s\S]*?\*\//gu, '');

// Every selector in the file; at-rule headers (@media, @keyframes) and keyframe steps are not selectors.
function selectors(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/([^{}]+)\{/gu)) {
    const head = match[1]!.trim();
    if (!head || head.startsWith('@') || /^(\d+%|from|to)$/u.test(head)) continue;
    for (const part of head.split(',')) {
      const selector = part.trim();
      if (selector) out.push(selector);
    }
  }
  return out;
}

describe('luna-system.css scope', () => {
  const list = selectors(css);

  it('actually reads the stylesheet (guard is not vacuous)', () => {
    expect(list.length).toBeGreaterThan(15);
    expect(list).toContain('.luna-system-card');
  });

  it('only styles LUNA system screens and the in-shell page loader', () => {
    const allowed =
      /^(\.app-shell:has\(> \.luna-system-page\)( > \.site-header)?|html:has\(\.luna-system-page\)|\.luna-system-[a-z-]+|\.luna-page-loading)/u;
    const offenders = list.filter((selector) => !allowed.test(selector));
    expect(offenders).toEqual([]);
  });

  it('never targets global elements, the Owner shell or the Worker shell', () => {
    for (const selector of list) {
      // The one permitted html rule only turns off reserved scrollbar space on system screens.
      if (selector !== 'html:has(.luna-system-page)') {
        expect(selector).not.toMatch(/^(html|body|:root|\*|button|a|p|h1)\b/u);
      }
      expect(selector).not.toMatch(/\.owner-|\.worker-app|\.luna-stock|\.luna-onboarding/u);
    }
  });

  it('uses the official LUNA background, brand ribbon colours and purple primary action', () => {
    expect(css).toContain('/brand/luna/luna-background.webp');
    for (const colour of ['#23c3c0', '#2f5bd3', '#f07c2b', '#d72f7f', '#f4c21b']) {
      expect(css).toContain(colour);
    }
    expect(css).toContain('#7b3f98');
    expect(css).toMatch(/Futura/u);
  });

  it('respects reduced motion and has a visible keyboard focus ring', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none/u);
    expect(css).toMatch(/:focus-visible[\s\S]*outline: 3px solid/u);
  });

  it('keeps buttons at least 44px tall and fits a 320px phone', () => {
    expect(css).toMatch(/\.luna-system-button \{[^}]*min-height: 2\.75rem/u);
    expect(css).toMatch(/width: min\(100%, 30rem\)/u);
    expect(css).toMatch(/@media \(max-width: 30rem\)/u);
  });
});

// WCAG 2.x contrast, computed from the colours the stylesheet actually declares.
type Rgb = readonly [number, number, number];
const hex = (value: string): Rgb => [
  parseInt(value.slice(1, 3), 16),
  parseInt(value.slice(3, 5), 16),
  parseInt(value.slice(5, 7), 16),
];
const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb => [
  Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
  Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
  Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
];

describe('luna-system.css contrast (WCAG AA 4.5:1)', () => {
  const ink = hex('#121212');
  const muted = hex('#4a4a52');
  const purple = hex('#7b3f98');
  const panel: Rgb = [229, 229, 231];
  // The panel is 92% opaque over whatever part of the LUNA background is behind it: test the extremes.
  const grounds: Rgb[] = [
    [255, 255, 255],
    [128, 128, 128],
    [0, 0, 0],
  ];

  it('declares the colours this test checks', () => {
    for (const value of ['#121212', '#4a4a52', '#7b3f98', 'rgb(229 229 231 / 92%)']) {
      expect(css).toContain(value);
    }
  });

  it.each(grounds)('headings, body text and the quiet button read clearly over %j', (...ground) => {
    const surface = over(panel, 0.92, ground as unknown as Rgb);
    expect(contrast(ink, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(purple, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('the purple primary button text, the icon chips and the alert text are all readable', () => {
    expect(contrast(hex('#ffffff'), purple)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(purple, hex('#f4edf7'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hex('#9b2525'), hex('#fbeaea'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hex('#7a1f1f'), hex('#fbeaea'))).toBeGreaterThanOrEqual(4.5);
  });
});
