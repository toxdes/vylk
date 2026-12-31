import {readFileSync} from 'node:fs';
import {expect, test, vi} from 'vitest';

await import('../internal/web/static/js/core/sha256.js');
await import('../internal/web/static/js/core/password-rule.js');

const common = readFileSync(new URL('../internal/password/common.txt', import.meta.url), 'utf8');
const short = 'Use at least 12 characters.';
const easy = 'This password is easy to guess. Choose another.';

// Same cases as TestProblemRefusesShortCommonAndRepetitivePasswords, so both sides agree.
test.each([
  ['purple otter lamp', ''],
  ['twelve chars', ''],
  ['élévation à l', ''],
  ['elevenchars', short],
  ['éééééééé', short],
  ['🦦🐙🦊🐝🐢🦉', short],
  ['aaaaaaaaaaaaaaaa', easy],
  ['abababababababab', easy],
  ['passwordpassword', easy],
  ['PasswordPassword', easy],
  ['123456789012', easy],
  ['abcdefgh'.repeat(128), ''],
  [`${'abcdefgh'.repeat(128)}i`, 'Use at most 1024 characters.'],
])('%.20s: %s', async (password, problem) => {
  const request = vi.fn(async () => common);
  expect(await globalThis.VylkPasswordRule.problem(password, request)).toBe(problem);
});
