// Text marks written as tags, and comments, in the Rich editor.
import {describe, expect, test} from 'vitest';
import {createZen} from './zen-fixture.js';
import {becomes, press} from './zen-marked.js';

const type = (text) => (zen) => zen.type(text);
const back = (zen) => zen.press('deleteContentBackward');
const del = (zen) => zen.press('deleteContentForward');
const bold = ({editor}) => editor.applyFormat('strong');
const html = (source) => createZen(source).element;
const line = (source) => html(source).querySelector('[data-zen-line]');

describe.each(['u', 'kbd', 'mark', 'sub', 'sup'])('<%s>', (tag) => {
  const [open, close] = [`<${tag}>`, `</${tag}>`];

  test('shows as its mark, with other marks in and around it', () => {
    const shown = line(`a ${open}b **c**${close} *${open}d${close}* [${open}e${close}](/f)`);
    expect(shown.textContent).toBe('a b c d e');
    const marks = [...shown.querySelectorAll(tag)];
    expect(marks.map((mark) => mark.textContent)).toEqual(['b c', 'd', 'e']);
    expect(marks[0].querySelector('strong').textContent).toBe('c');
    expect(marks[1].closest('em')).toBeTruthy();
    expect(marks[2].closest('a').getAttribute('href')).toBe('/f');
  });

  test('shows in list items, quotes, headings and table cells', () => {
    const text = `${open}x${close}`;
    const shown = html(`# ${text}\n\n- ${text}\n\n> ${text}\n\n| ${text} |\n| --- |\n| ${text} |`);
    expect(shown.querySelectorAll(tag)).toHaveLength(5);
    expect(shown.textContent).not.toContain('<');
  });

  test('a link in it keeps its address', () => {
    expect(line(`${open}[b](/c)${close}`).querySelector(`${tag} a`).getAttribute('href')).toBe(
      '/c',
    );
  });

  test('stays text when it is open, empty, in code or has attributes', () => {
    for (const source of [
      `a ${open}b`,
      `a b${close}`,
      `a ${open}${close} b`,
      `a <${tag} class="x">b${close}`,
    ]) {
      expect(line(source).textContent, source).toBe(source);
      expect(line(source).querySelector(tag), source).toBeNull();
    }
    expect(line(`\`${open}b${close}\``).textContent).toBe(`${open}b${close}`);
  });

  test('typing at its end goes on in it, and before it does not', () => {
    becomes(`a ${open}b|${close} c`, type('X y'), `a ${open}bX y${close}| c`);
    becomes(`a ${open}|b${close} c`, type('X'), `a X${open}|b${close} c`);
    becomes(`a ${open}b|c${close}`, type('X'), `a ${open}bX|c${close}`);
  });

  test('deleting takes what shows, and the tags with the last character', () => {
    press(back, `a ${open}bc${close}| d`, `a ${open}b${close}| d`);
    press(back, `a ${open}b${close}| d`, 'a | d');
    press(back, `a ${open}|b${close}`, `a${open}|b${close}`);
    press(del, `a ${open}|bc${close}`, `a ${open}|c${close}`);
    press(back, `|a ${open}b|c${close}`, `${open}|c${close}`);
  });

  test('bold goes on and off within it and over it', () => {
    press(bold, `${open}|a| b${close}`, `${open}**|a**| b${close}`);
    press(bold, `${open}**|a**| b${close}`, `${open}|a| b${close}`);
    const zen = createZen(`x ${open}a${close} y`, 0, `x ${open}a${close} y`.length);
    bold(zen);
    expect(zen.element.querySelector(`strong ${tag}, ${tag} strong`).textContent).toBe('a');
    bold(zen);
    expect(zen.editor.value).toBe(`x ${open}a${close} y`);
  });

  test('typed by hand it turns into the mark, and one undo brings the tags back', () => {
    const {editor, element, type} = createZen('');
    type(`a ${open}b`);
    expect(element.querySelector(tag)).toBeNull();
    type(close);
    expect(element.querySelector(tag).textContent).toBe('b');
    type(' c');
    expect(editor.value).toBe(`a ${open}b${close} c`);
    editor.undo();
    editor.undo();
    expect(element.querySelector(tag)).toBeNull();
    expect(element.textContent).toContain(`a ${open}b${close}`);
  });
});

describe('a comment', () => {
  const dimmed = (element) =>
    [...element.querySelectorAll('.zen-md-comment, .zen-comment-line')].map(
      (node) => node.textContent,
    );

  test('shows as written, apart from the text, and its text is not Markdown', () => {
    expect(line('a <!-- **b** <u>c</u> --> *d*').innerHTML).toBe(
      'a <span class="zen-md-comment">&lt;!-- **b** &lt;u&gt;c&lt;/u&gt; --&gt;</span> <em class="zen-md-em">d</em>',
    );
    expect(dimmed(html('- a <!-- b -->\n\n> <!-- c -->'))).toEqual(['<!-- b -->', '<!-- c -->']);
    expect(dimmed(html('`<!-- a -->`\n\n```\n<!-- a -->\n```\n\n<!-- a'))).toEqual([]);
  });

  test('is edited like other text', () => {
    becomes('a <!-- b| -->', type('X *y*'), 'a <!-- bX *y*| -->');
    press(back, 'a <!-- b -->|', 'a <!-- b --|');
    press(back, 'a |<!-- b -->| c', 'a | c');
  });

  test('over several lines dims them all, until it is opened up', () => {
    const source = 'a\n\n<!--\nb\n\n- c\n-->\n\nd';
    const {editor, element} = createZen(source);
    const lines = () =>
      editor.lines
        .filter((entry) => entry.element.classList.contains('zen-comment-line'))
        .map((entry) => entry.text);
    expect(lines()).toEqual(['<!--', 'b', '', '- c', '-->']);

    const edit = (from, to, text) => {
      editor.setSelection(from, to);
      editor.replaceRange(from, to, text);
    };
    edit(source.indexOf('b'), source.indexOf('b') + 1, 'bee');
    expect(lines()).toEqual(['<!--', 'bee', '', '- c', '-->']);
    // Without its end it is text again, and Undo puts it back.
    const end = editor.value.indexOf('-->');
    edit(end, end + 3, '');
    expect(lines()).toEqual([]);
    editor.undo();
    expect(lines()).toEqual(['<!--', 'bee', '', '- c', '-->']);
    expect(element.textContent).toContain('<!--');
  });

  test('over several lines stays text with more after it, in code, and without an end', () => {
    for (const source of ['<!-- a\nb --> c', '```\n<!--\na\n-->\n```', '<!--\na\n\nb'])
      expect(dimmed(html(source)), source).toEqual([]);
  });

  test('that holds the column widths of a table stays hidden', () => {
    const {editor, element} = createZen(
      '| a | b |\n| --- | --- |\n| 1 | 2 |\n<!-- vylk:columns 30 70 -->',
    );
    expect(element.textContent).not.toContain('vylk:columns');
    expect(editor.hiddenLine(3)).toBe(true);
  });
});
