// Edits of one long note on two devices, against the real server.
import {expect, test, vi} from 'vitest';
import {
  json,
  open,
  openFromList,
  otherDevice,
  saveNote,
  saveRemote,
  startServer,
  storedNote,
  syncSettled,
} from './app-session.js';
import {click, fill, get, until} from './user.js';

vi.setConfig({testTimeout: 60000});
const id = 'abcdef0123456789abcdef0123456789';

test.each([
  ['merge by themselves in a short note', 200, 'end', 'RIGHT'],
  ['merge by themselves in a long note', 150000, 'end', 'RIGHT'],
  ['of the same line ask the writer in a long note', 150000, 'one', 'RIGHT'],
])('edits %s', async (_, count, line, words) => {
  const server = await startServer();
  try {
    const session = await open(server, {realMerge: true, preferences: {autoSave: false}});
    const there = await otherDevice(server);
    const body = ['one', ...Array(count - 2).fill('a'), 'end'].join('\n');
    await json(there, '/api/notes', {
      method: 'POST',
      body: {id, title: 'Long list', content: body, base_revision: 0, tags: ''},
    });
    await session.app.hooks.syncNow();
    await until(async () => expect(await storedNote(session.indexedDB, id)).toBeTruthy());
    await openFromList(session, id);
    const source = session.document.querySelector('#note-content');
    await until(() => expect(source.value).toBe(body));
    fill(source, body.replace('one', 'LEFT'));
    await saveRemote(there, id, body.replace(line, words));
    await saveNote(session);
    await session.app.hooks.syncNow({upload: true});
    await syncSettled(session.app);

    const saved = async () => (await json(there, `/api/notes/${id}`)).content;
    if (line === 'end') {
      const both = body.replace('one', 'LEFT').replace('end', 'RIGHT');
      await until(async () => expect((await saved()) === both).toBe(true));
    } else {
      const dialog = await until(() =>
        get(session.document, 'dialog', 'Resolve conflicting edits'),
      );
      expect((await saved()).slice(0, 5)).toBe('RIGHT');
      const conflict = await session.app.hooks.getOfflineState(`unresolvedConflict:${id}`);
      expect(conflict.local.content.slice(0, 4)).toBe('LEFT');
      await click(dialog.querySelector('#conflict-use-local'));
      await click(dialog.querySelector('#conflict-save'));
      await session.app.hooks.syncNow({upload: true});
      await until(async () => expect((await saved()).slice(0, 4)).toBe('LEFT'));
    }
    await until(async () => expect(await session.app.hooks.pendingOperations()).toEqual([]));
  } finally {
    await server.stop();
  }
});
