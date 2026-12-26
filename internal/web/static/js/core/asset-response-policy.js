(function (root) {
  'use strict';

  // Headers for every response that carries a stored file's bytes. A decrypted HTML or SVG file
  // served from the app's origin could otherwise run script that reads the vault, so the
  // sandbox applies to every type, including the ones that open inline. Mirrors
  // internal/asset/policy.go; internal/asset/testdata/response-policy.json pins both.
  const COMMON = Object.freeze({
    'Content-Security-Policy':
      "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
  });

  // Types the browser shows in a tab; anything else downloads.
  const INLINE_TYPES = new Map([
    ['image/jpeg', 'image/jpeg'],
    ['image/png', 'image/png'],
    ['image/webp', 'image/webp'],
    ['image/gif', 'image/gif'],
    ['image/avif', 'image/avif'],
    ['application/pdf', 'application/pdf'],
    ['text/plain', 'text/plain; charset=utf-8'],
    ['video/mp4', 'video/mp4'],
    ['video/webm', 'video/webm'],
    ['video/ogg', 'video/ogg'],
    ['video/quicktime', 'video/quicktime'],
    ['audio/mpeg', 'audio/mpeg'],
    ['audio/mp4', 'audio/mp4'],
    ['audio/x-m4a', 'audio/x-m4a'],
    ['audio/aac', 'audio/aac'],
    ['audio/ogg', 'audio/ogg'],
    ['audio/webm', 'audio/webm'],
    ['audio/wav', 'audio/wav'],
    ['audio/x-wav', 'audio/x-wav'],
    ['audio/flac', 'audio/flac'],
    ['audio/x-flac', 'audio/x-flac'],
  ]);

  // The browser's own player asks for the file again, which a sandboxed tab of no origin may
  // not. Script stays off, and the type is one that cannot hold any.
  const MEDIA_POLICY =
    "sandbox allow-same-origin; default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'";

  const NAME_LIMIT = 255;
  const encoder = new TextEncoder();

  function essence(mime) {
    return String(mime || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
  }

  function safeName(name) {
    const cleaned = Array.from(String(name || ''))
      .filter((char) => char.codePointAt(0) > 0x1f && char !== '\u007f')
      .map((char) => (char === '"' || char === '\\' || char === '/' ? '_' : char))
      .join('')
      .trim();
    return Array.from(cleaned || 'file')
      .slice(0, NAME_LIMIT)
      .join('');
  }

  // RFC 5987 attr-char stays literal; every other UTF-8 byte is percent-encoded.
  function encodeExtValue(value) {
    let out = '';
    for (const byte of encoder.encode(value)) {
      const char = String.fromCharCode(byte);
      out += /[A-Za-z0-9!#$&+\-.^_`|~]/.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
    return out;
  }

  function responseHeaders({mime, name, download = false}) {
    const inlineType = download ? undefined : INLINE_TYPES.get(essence(mime));
    const filename = safeName(name);
    const fallback = filename.replace(/[^\x20-\x7e]/gu, '_');
    return {
      ...COMMON,
      ...(/^(?:video|audio)\//.test(inlineType) ? {'Content-Security-Policy': MEDIA_POLICY} : {}),
      'Content-Type': inlineType || 'application/octet-stream',
      'Content-Disposition': `${inlineType ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encodeExtValue(filename)}`,
    };
  }

  const opensInline = (mime) => INLINE_TYPES.has(essence(mime));

  // How a note shows a file: 'image', 'video' or 'audio' in place, 'file' as a link.
  function kindOf(mime) {
    const [family] = essence(mime).split('/');
    return opensInline(mime) && ['image', 'video', 'audio'].includes(family) ? family : 'file';
  }

  const MEDIA_EXTENSIONS = new Map([
    ['mp4', 'video/mp4'],
    ['m4v', 'video/mp4'],
    ['mov', 'video/quicktime'],
    ['webm', 'video/webm'],
    ['ogv', 'video/ogg'],
    ['mp3', 'audio/mpeg'],
    ['m4a', 'audio/mp4'],
    ['aac', 'audio/aac'],
    ['ogg', 'audio/ogg'],
    ['oga', 'audio/ogg'],
    ['opus', 'audio/ogg'],
    ['weba', 'audio/webm'],
    ['wav', 'audio/wav'],
    ['flac', 'audio/flac'],
  ]);

  // Browsers take a file's type from the system, which has many names for one media format
  // (audio/vnd.wave, application/ogg). Such a file gets the type its extension means here.
  function mediaType(name, mime = '') {
    const type = essence(mime);
    if (opensInline(type)) return type;
    if (type && !/^(?:audio|video)\/|^application\/(?:ogg|octet-stream)$/.test(type)) return type;
    const extension = /\.([a-z0-9]+)$/i.exec(name || '')?.[1].toLowerCase();
    return MEDIA_EXTENSIONS.get(extension) || type;
  }

  // The inclusive span a Range header asks for in a file of `size` bytes. Null means the whole
  // file, which any form a server may ignore also gets; false, that the range lies past the
  // end. Mirrors ParseRange in internal/asset/range.go.
  function parseRange(header, size) {
    const [, first, last] = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header || '') || [];
    if (!first && !last) return null;
    if (first && last && Number(last) < Number(first)) return null;
    const start = first ? Number(first) : Math.max(0, size - Number(last));
    const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
    return start <= end ? {start, end} : false;
  }

  root.VylkAssetResponsePolicy = Object.freeze({
    kindOf,
    mediaType,
    opensInline,
    parseRange,
    responseHeaders,
  });
})(typeof window !== 'undefined' ? window : globalThis);
