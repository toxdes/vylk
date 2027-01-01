import {expect, test} from 'bun:test';
import {agentName, matchAgents, parseMention} from './ai-agent-menu.js';

test('a typed name becomes one word', () => {
  for (const [typed, name] of [
    ['Daily time', 'daily-time'],
    ['/time', 'time'],
    ['  Fix  -- it! ', 'fix-it'],
    ['a_b', 'a-b'],
    ['U\u0308bersicht', 'übersicht'],
    ['समय', 'समय'],
    ['!!!', ''],
    [`${'a'.repeat(31)} b`, 'a'.repeat(31)],
  ])
    expect(agentName(typed)).toBe(name);
});

test('only a message that starts with a name runs an agent', () => {
  expect(parseMention('/time')).toEqual({name: 'time', request: ''});
  expect(parseMention('/Time check\n- today ')).toEqual({name: 'time', request: 'check\n- today'});
  for (const message of ['hi', 'see /time', '/', '/ time', '/etc/hosts is wrong', '//time'])
    expect(parseMention(message)).toBe(null);
});

test('agents that start with the query come first', () => {
  const agents = ['daily-time', 'time', 'translate'].map((name) => ({name}));
  const names = (query) => matchAgents(agents, query).map(({name}) => name);
  expect(names('')).toEqual(['daily-time', 'time', 'translate']);
  expect(names('TI')).toEqual(['time', 'daily-time']);
  expect(names('x')).toEqual([]);
});
