import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown } from '../src/markdown.ts';

describe('parseInline', () => {
  it('reads emphasis, code and links', () => {
    expect(parseInline('a **b** *c* `d` [e](https://x.example/e)')).toEqual([
      'a ',
      { type: 'strong', text: 'b' },
      ' ',
      { type: 'em', text: 'c' },
      ' ',
      { type: 'code', text: 'd' },
      ' ',
      { type: 'link', text: 'e', href: 'https://x.example/e' },
    ]);
  });

  it('links bare URLs without the full stop after them', () => {
    expect(parseInline('Viz https://x.example/a.')).toEqual([
      'Viz ',
      { type: 'link', text: 'https://x.example/a', href: 'https://x.example/a' },
      '.',
    ]);
  });

  it.each([
    '[x](javascript:alert)',
    '[x](JaVaScRiPt:alert)',
    '[x](data:text/html,a)',
    '[x](/relative)',
    '![x](https://x.example/track.gif)',
    '<b onclick="x">a</b>',
    '2 * 3 * 4',
  ])('keeps %s as text', (text) => {
    const links = parseInline(text).filter((n) => typeof n !== 'string' && n.type === 'link');
    expect(links.filter((l) => typeof l !== 'string' && l.text === 'x')).toEqual([]);
    expect(
      parseInline(text)
        .map((n) => (typeof n === 'string' ? n : n.text))
        .join(''),
    ).toBe(text);
  });

  it('stays fast on hostile input', () => {
    const started = performance.now();
    for (const piece of ['[', '*', '**a', '`', '![](', 'https://'])
      parseMarkdown(piece.repeat(5000));
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('parseMarkdown', () => {
  it('splits paragraphs, headings, lists and code', () => {
    expect(parseMarkdown('# T\n\np1\np1b\n- a\n- b\n\n1. x\n2. y\n\n```js\n<b>\n```')).toEqual([
      { type: 'heading', content: ['T'] },
      { type: 'paragraph', content: ['p1\np1b'] },
      { type: 'list', ordered: false, start: 1, items: [['a'], ['b']] },
      { type: 'list', ordered: true, start: 1, items: [['x'], ['y']] },
      { type: 'code', text: '<b>' },
    ]);
  });

  it('shows an unfinished code block while streaming', () => {
    expect(parseMarkdown('```\nabc')).toEqual([{ type: 'code', text: 'abc' }]);
  });
});
