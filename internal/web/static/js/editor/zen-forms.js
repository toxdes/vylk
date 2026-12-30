(function (global) {
  'use strict';

  // Markdown has more than one form for some blocks. Rich edits one of each, so a note is
  // brought to those before Rich opens it: `#` headings, code and formulas in fences, a block
  // that starts a list item on the line below its marker, and links with their address in them.
  // The note stays as written until its first edit (see `source-adapter.js`).

  const doc = global.VylkZenDocument;
  const places = global.VylkZenPlaces;

  const underline = /^ {0,3}(=+|-{2,})[ \t]*$/;
  const marker = /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?=[ \t])/;
  const delimiter = /^[ \t>]*(?=.*\|)\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-*:?[ \t]*)*$/;
  // What a note must contain to have any of the other forms.
  const others = [
    /\S[^\n]*\n[ \t>]*(?:=+|-{2,})[ \t]*(?:\n|$)/,
    /(?:^|\n)[ \t>]*(?: {4}|\t)/,
    /(?:^|\n)[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?\$\$/,
    /(?:^|\n)[ \t>]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?:>|#{1,6}[ \t]|`{3}|~{3}|[-+*][ \t]|\d{1,9}[.)][ \t]|[^\n]*\|[^\n]*\n[ \t>]*[|:-])/,
  ];

  // Where a link takes its address from: `[id]: address`.
  const definition = /(?:^|\n) {0,3}\[[^\]\n]+\]:/;

  const spaces = (count) => ' '.repeat(count);

  // Reads a note line by line like the editor, and writes its lines in the forms Rich edits.
  class Reader {
    constructor(source) {
      this.rows = source.split('\n');
      this.lines = [];
      // The source line of each written line, and how far its text moved to the right. A
      // line without `moved` holds none of the source line's text.
      this.origins = [];
    }

    get last() {
      return this.lines.at(-1);
    }

    write(text, row, moved = 0) {
      const {last} = this;
      const state = doc.readState(text, last, this.lines.length, this.rows[row + 1]);
      const block = doc.describe(text, state.fence, last?.block, state);
      this.lines.push({text, ...state, block});
      this.origins.push({row, moved});
    }

    // Takes back the last written line.
    drop() {
      this.origins.pop();
      return this.lines.pop();
    }

    // Whether the last written line is text that a line below would go on.
    inText() {
      return Boolean(this.last) && doc.textLine(this.last);
    }

    // Whether a line is in the same quotes and items as the last written line.
    beside(text) {
      const {block} = this.last;
      const place = places.placeOf(text, block);
      return place.levels.length === block.levels.length && places.sameItems(place, block);
    }

    // The place of a line in the note: its source before and after the marks that hold it.
    split(text) {
      const {start} = places.placeOf(text, this.last?.block);
      return [text.slice(0, start), text.slice(start)];
    }

    read() {
      for (let row = 0; row < this.rows.length; row++) {
        const text = this.rows[row];
        const fence = doc.fenceState(text, this.last?.fence.next, this.last?.block);
        if (fence.kind !== 'none' && !fence.item) this.write(text, row);
        else if (!this.heading(text))
          row = this.math(row) ?? this.code(row) ?? this.item(text, row);
      }
      return this;
    }

    // A line of text over a line of `=` or `-` is a heading.
    heading(text) {
      const [, own] = this.split(text);
      const mark = own.match(underline)?.[1];
      if (!mark || !this.inText() || !this.beside(text)) return false;
      const {block} = this.last;
      const item = places.isList(block.type) && !places.isTask(block);
      const plain = block.type === 'paragraph' || (block.type === 'quote' && !block.inner);
      if (!item && !plain) return false;
      const {row} = this.origins.at(-1);
      const {text: first} = this.drop();
      if (item) this.write(`${first.slice(0, block.prefix.length).trimEnd()} `, row, null);
      const inset = item ? spaces(block.prefix.length) : first.slice(0, block.prefix.length);
      const hashes = mark[0] === '=' ? '# ' : '## ';
      this.write(inset + hashes + block.body.trim(), row, hashes.length);
      return true;
    }

    // Lines set in by four spaces that go on no text are code. Returns the last of them.
    code(row) {
      const inside = (text) => {
        const [frame, own] = this.split(text);
        const inset = own.trim() && own.match(/^(?: {4}|\t)/)?.[0].length;
        return inset && {frame, text: own.slice(inset), moved: -inset};
      };
      const first = !this.inText() && inside(this.rows[row]);
      if (!first) return null;
      const {frame} = first;
      const body = [];
      let end = row;
      for (let next = row; next < this.rows.length; next++) {
        const text = this.rows[next];
        const blank = !text.trim() || !this.split(text)[1].trim();
        const part = blank ? {frame, text: '', moved: 0} : inside(text);
        if (part?.frame !== frame) break;
        body.push({...part, row: next});
        if (!blank) end = next + 1;
      }
      body.length = end - row;
      const runs = body.flatMap(({text}) => text.match(/`{3,}/g) || []).map((run) => run.length);
      const fence = frame + '`'.repeat(Math.max(2, ...runs) + 1);
      this.write(fence, row, null);
      for (const line of body)
        this.write(line.text ? frame + line.text : frame.trimEnd(), line.row, line.moved);
      this.write(fence, end - 1, null);
      return end - 1;
    }

    // The lines of a formula between `$$` that opens on a row.
    formula(row) {
      const [frame, own] = this.split(this.rows[row]);
      const open = own.match(/^ {0,3}\$\$[ \t]*/)?.[0].length;
      if (!open) return null;
      const body = [];
      for (let next = row; next < this.rows.length; next++) {
        const text = this.rows[next];
        const blank = !this.split(text)[1].trim();
        if (next > row && !blank && !text.startsWith(frame)) return null;
        const at = frame.length + (next === row ? open : 0);
        const line = text.slice(at);
        const end = line.indexOf('$$');
        const inner = end < 0 ? line : line.slice(0, end).trimEnd();
        if (inner || (next > row && end < 0))
          body.push({text: inner, row: next, moved: frame.length - at});
        if (end < 0) continue;
        return line.slice(end + 2).trim() || !body.length ? null : {frame, body, end: next};
      }
      return null;
    }

    // A formula goes into a fence. Returns the last of its lines.
    math(row) {
      const formula = this.formula(row);
      if (!formula) return null;
      const {frame, body, end} = formula;
      this.write(`${frame}\`\`\`math`, row, null);
      for (const line of body)
        this.write(line.text ? frame + line.text : frame.trimEnd(), line.row, line.moved);
      this.write(`${frame}\`\`\``, end, null);
      return end;
    }

    // A block on the line of a list marker goes below it, and is read there as a line of its
    // own. Returns the last row that is read.
    item(text, row) {
      const {marks} = places.placeOf(text, this.last?.block);
      const own = text.slice(marks);
      const mark = own.match(marker)?.[0];
      this.write(text, row);
      const block = this.last.block.inner || this.last.block;
      if (!mark || !places.isList(block.type) || places.isTask(block)) return row;
      const {prefix} = block;
      const body = own.slice(prefix.length);
      if (!this.startsBlock(body, row)) return row;
      this.drop();
      const quotes = text.slice(0, marks);
      this.write(`${quotes}${mark} `, row, null);
      this.rows[row] = quotes + spaces(prefix.length) + body;
      if (!body.startsWith('$$') || this.formula(row)) return row - 1;
      this.drop();
      this.rows[row] = text;
      this.write(text, row);
      return row;
    }

    startsBlock(body, row) {
      if (/^(?:>|#{1,6}[ \t]|`{3}|~{3}|\$\$|(?:[-+*]|\d{1,9}[.)])[ \t]+\S)/.test(body)) return true;
      const next = this.rows[row + 1];
      return body.includes('|') && next !== undefined && delimiter.test(next);
    }
  }

  // What Preview reads in a note or in a part of it, whose links are defined by `links`.
  function lexer(links) {
    const {tokenizer, extensions} = global.VylkPreviewMarkdown;
    const options = {gfm: true, breaks: true, extensions: extensions(), tokenizer: tokenizer()};
    const made = new global.marked.Lexer(options);
    Object.assign(made.tokens.links, links);
    return made;
  }

  // The links and images among some tokens and in them that name a definition. A footnote
  // (`[^1]`) is not one.
  function references(value) {
    if (!value || typeof value !== 'object') return [];
    const named = ['link', 'image'].includes(value.type) && /^!?\[(?!\^)[^]*\]$/.test(value.raw);
    if (named) return [value];
    return Object.values(value).flatMap(references);
  }

  // The definition a link or image names, by its tag, as `marked` writes it.
  const tagOf = ({raw}) =>
    raw
      .match(/^!?\[([^]*?)\](?:\[([^\]]*)\])?$/)
      .slice(1)
      .findLast(Boolean)
      .toLowerCase()
      .replace(/\s+/g, ' ');

  // A line with the address of each link in it, and what that changed: `from` characters
  // at an offset became `to`.
  function withAddresses(text, links) {
    const edits = [];
    let result = '';
    let read = 0;
    for (const {raw, href, title} of references(lexer(links).inlineTokens(text))) {
      const at = text.indexOf(raw, read);
      if (at < 0) return {text, edits: []};
      const [, label, id = ''] = raw.match(/^(!?\[[^]*?\])(\[[^\]]*\])?$/);
      const named = title ? ` "${title.replace(/["\\]/g, '\\$&')}"` : '';
      const address = `(${global.VylkMarkdownLinks.destination(href)}${named})`;
      edits.push({at: at + label.length, from: id.length, to: address.length});
      result += text.slice(read, at) + label + address;
      read = at + raw.length;
    }
    return {text: result + text.slice(read), edits};
  }

  // The same without where and how it is written.
  function reading(source, links, blocks = null) {
    const shape = (value) => {
      if (Array.isArray(value))
        return value.filter((part) => !['space', 'def'].includes(part?.type)).map(shape);
      if (!value || typeof value !== 'object') return value;
      const {raw, codeBlockStyle, ...rest} = value;
      if (rest.tokens || rest.items) delete rest.text;
      if (rest.type === 'code')
        Object.assign(rest, {lang: rest.lang || '', text: rest.text.trimEnd()});
      const parts = Object.entries(rest).map(([key, part]) => [key, shape(part)]);
      return Object.fromEntries(parts.sort());
    };
    return JSON.stringify(shape([...(blocks || lexer(links).lex(source))]));
  }

  // One block of a note in the forms Rich edits, when it has others and reads the same then.
  function convert(source, links) {
    const linked = Object.keys(links).length > 0 && source.includes('[');
    if (!linked && !others.some((form) => form.test(source))) return null;
    const {lines, origins} = new Reader(source).read();
    const written = lines.map(({text, fence}) =>
      linked && fence.kind === 'none' ? withAddresses(text, links) : {text, edits: []},
    );
    const text = written.map((line) => line.text).join('\n');
    if (text === source || reading(text, links) !== reading(source, links)) return null;
    return written.map((line, index) => ({...origins[index], ...line}));
  }

  // The note as Rich edits it, or null when that is how it is written.
  function toRich(source) {
    if (!definition.test(source) && !others.some((form) => form.test(source))) return null;
    const blocks = lexer().lex(source);
    const {links} = blocks;
    const rows = source.split('\n');
    const lines = [];
    // The first row that is not written yet.
    let next = 0;
    const keep = (end) => {
      for (; next < end; next++) lines.push({text: rows[next], row: next, moved: 0, edits: []});
    };
    const parts = [];
    let offset = 0;
    let row = 0;
    for (const {type, raw, ...token} of blocks) {
      if (!source.startsWith(raw, offset)) return null;
      offset += raw.length;
      const first = row;
      row += raw.split('\n').length - 1;
      if (type === 'space') continue;
      const block = raw.trimEnd().split('\n');
      // The lines between two rules at the top of a note are its metadata.
      const metadata = first === 1 && rows[0] === '---' && type === 'heading';
      const form = metadata || type === 'def' ? null : convert(block.join('\n'), links);
      parts.push({type, first, end: first + block.length, form, token});
    }
    // A definition goes when every link that used one has its address. One that no link used
    // stays, and so does a second one with the same name and another address.
    const used = parts.filter(({token}) => references(token).length);
    const all = used.every(({form}) => form);
    const tags = new Set(used.flatMap(({token}) => references(token)).map(tagOf));
    const gone = ({type, token}) =>
      all &&
      type === 'def' &&
      tags.has(token.tag) &&
      token.href === links[token.tag].href &&
      token.title === links[token.tag].title;
    if (!parts.some(({form}) => form)) return null;
    for (const part of parts) {
      const {type, first, end, form} = part;
      keep(first);
      if (gone(part)) {
        next = end;
        while (next < rows.length && !rows[next].trim()) next++;
        continue;
      }
      if (!form) continue;
      // Text right above a marker alone would become a heading.
      if (type === 'list' && lines.at(-1)?.text.trim())
        lines.push({text: '', row: first, moved: null, edits: []});
      lines.push(...form.map((line) => ({...line, row: first + line.row})));
      next = end;
      // Nor would text right below the list be apart from the block that ends it.
      if (type === 'list' && rows[next]?.trim())
        lines.push({text: '', row: next - 1, moved: null, edits: []});
    }
    keep(rows.length);
    const last = parts.at(-1);
    if (gone(last)) while (lines.length > 1 && !lines.at(-1).text.trim()) lines.pop();
    const text = lines.map((line) => line.text).join('\n');
    if (reading(text) !== reading(source, null, blocks)) return null;
    return {source, text, ...offsets(source, text, lines)};
  }

  // Where an offset in the note is in Rich, and back.
  function offsets(source, text, origins) {
    // A column of a line before or after its links got their addresses.
    const after = (column, edits) => {
      let shift = 0;
      for (const {at, from, to} of edits) {
        if (column <= at) break;
        if (column < at + from) return at + shift + to;
        shift += to - from;
      }
      return column + shift;
    };
    const before = (column, edits) => {
      for (const {at, from, to} of edits) {
        if (column <= at) break;
        column = column < at + to ? at : column - to + from;
      }
      return column;
    };
    const [rows, lines] = [source.split('\n'), text.split('\n')];
    const locate = (list, offset) => {
      let line = 0;
      while (line < list.length - 1 && offset > list[line].length)
        offset -= list[line++].length + 1;
      return [line, offset];
    };
    const offsetAt = (list, line, column) =>
      list.slice(0, line).reduce((length, row) => length + row.length + 1, 0) +
      Math.max(0, Math.min(list[line].length, column));
    return {
      inRich(offset) {
        const [row, column] = locate(rows, offset);
        const line = origins.findLastIndex((from) => from.row <= row && from.moved !== null);
        if (line < 0) return 0;
        const {row: own, moved, edits} = origins[line];
        return offsetAt(lines, line, own === row ? after(column + moved, edits) : Infinity);
      },
      inNote(offset) {
        const [line, column] = locate(lines, offset);
        const {row, moved, edits} = origins[line];
        return offsetAt(rows, row, before(column, edits) - (moved || 0));
      },
    };
  }

  global.VylkZenForms = {toRich};
})(typeof window !== 'undefined' ? window : globalThis);
