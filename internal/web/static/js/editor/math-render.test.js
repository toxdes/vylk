import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';

const temml = new Function(
  `${readFileSync(new URL('../../vendor/temml.min.js', import.meta.url), 'utf8')}; return temml;`,
)();
globalThis.temml = temml;

await import('./math-render.js');

const math = globalThis.VylkMath;

test('only the math info string is a formula fence', () => {
  for (const language of ['math', 'MATH', 'Math', ' math ', 'math\t'])
    expect(math.isFence(language)).toBe(true);
  for (const language of ['', 'latex', 'LaTeX', 'math x', 'maths', null, undefined])
    expect(math.isFence(language)).toBe(false);
});

test('a formula renders block MathML', () => {
  const result = math.render('E = mc^2');
  expect(result.error).toBeUndefined();
  expect(result.html).toStartWith('<math display="block"');
  expect(result.html).toContain('<msup>');
  expect(math.ready()).toBe(true);
  expect(math.load()).resolves.toBe(true);
});

test('a formula within text renders inline MathML', () => {
  const {html} = math.render('x^2', {inline: true});
  expect(html).toStartWith('<math');
  expect(html).not.toContain('display="block"');
});

test('dollars mark a formula only where they touch it and nothing touches them', () => {
  const token = (source, before) => math.tokenizeInline(source, before && [{raw: before}])?.text;
  expect(token('$x^2$ and $y$')).toBe('x^2');
  expect(token('$a$, b')).toBe('a');
  expect(token('$\\text{\\$5}$')).toBe('\\text{\\$5}');
  expect(token('$x$', 'see (')).toBe('x');
  for (const source of [
    '$5 and $10',
    '$HOME/$USER',
    '$ x$',
    '$x $',
    '$$x$$',
    '$x$$',
    '$a\nb$',
    '$',
  ])
    expect(token(source)).toBeUndefined();
  for (const before of ['US', '5', '$', '\\']) expect(token('$x$', before)).toBeUndefined();
});

test('invalid LaTeX returns a readable one-line error instead of throwing', () => {
  const result = math.render('\\frac{');
  expect(result.html).toBeUndefined();
  expect(result.error).toBe(
    "Unexpected end of input in a macro argument, expected '}' at end of input: \\frac{",
  );
  expect(math.render('\\begin{pmatrix} a')).toHaveProperty('error');
  expect(() => math.render('\\frac{')).not.toThrow();
});

test('untrusted TeX cannot inject HTML attributes or links', () => {
  expect(math.render('\\href{https://example.com}{x}')).toMatchObject({
    error: expect.stringContaining('Unsupported function name'),
  });
  expect(math.render('\\class{note-content}{x}')).toMatchObject({
    error: expect.stringContaining('not trusted'),
  });
  expect(math.render('\\style{color:red}{x}')).toMatchObject({
    error: expect.stringContaining('not trusted'),
  });
});

test('an empty body has nothing to render', () => {
  expect(math.render('')).toEqual({empty: true});
  expect(math.render('  \n ')).toEqual({empty: true});
});
