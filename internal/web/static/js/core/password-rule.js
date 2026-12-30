(function (root) {
  'use strict';

  const MIN_LENGTH = 12;
  const TOO_EASY = 'This password is easy to guess. Choose another.';

  // Says why a new password is refused, or returns ''. The server never sees the password, so
  // only this can check it. Same rule as Problem in internal/password.
  async function problem(password, request) {
    const characters = [...password];
    if (characters.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
    if (password.length > 1024) return 'Use at most 1024 characters.';
    if (new Set(characters).size < 5) return TOO_EASY;
    const common = await request('/api/password/common');
    const hash = await root.VylkSHA256.hex(new TextEncoder().encode(password.toLowerCase()));
    return common.split('\n').includes(hash.slice(0, 8)) ? TOO_EASY : '';
  }

  root.VylkPasswordRule = Object.freeze({problem});
})(globalThis);
