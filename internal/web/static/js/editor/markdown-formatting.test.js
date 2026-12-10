import {describe, expect, test} from 'bun:test';

await import('./markdown-formatting.js');

const {format} = globalThis.VylkMarkdownFormatting;

describe('Markdown formatting', () => {
  test('wraps selected inline text and places the cursor after it', () => {
    expect(format('some text here', 5, 9, 'bold')).toEqual({
      value: 'some **text** here',
      cursor: 13,
    });
  });

  test('toggles headings and line prefixes', () => {
    expect(format('Heading', 7, 7, 'h2')).toEqual({value: '## Heading', cursor: 10});
    expect(format('## Heading', 10, 10, 'h1')).toEqual({value: '# Heading', cursor: 9});
    expect(format('## Heading', 10, 10, 'h2')).toEqual({value: 'Heading', cursor: 7});
    expect(format('## Heading', 10, 10, 'h5')).toEqual({value: '##### Heading', cursor: 13});
    expect(format('one\ntwo', 0, 7, 'ul')).toEqual({value: '- one\n- two', cursor: 11});
  });

  test('ignores unknown formats', () => {
    expect(format('unchanged', 0, 0, 'missing')).toBeNull();
    expect(format('unchanged', 0, 0, 'codeblock')).toBeNull();
  });
});
