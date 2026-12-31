import {describe, expect, test} from 'bun:test';

await import('./asset-links.js');
await import('./sync-batch.js');

describe('sync batch protocol', () => {
  test('serializes only fields accepted by each operation type', () => {
    expect(
      globalThis.VylkSyncBatch.serialize({
        client_sequence: 3,
        op_id: 'op-3',
        type: 'note.save',
        note_id: 'note-1',
        base_revision: 2,
        note: {title: 'Title', tags: 'one,two', content: 'Body', pinned: 1, localOnly: true},
        attempted_at: 'ignored',
      }),
    ).toEqual({
      client_sequence: 3,
      op_id: 'op-3',
      type: 'note.save',
      note_id: 'note-1',
      base_revision: 2,
      title: 'Title',
      tags: 'one,two',
      content: 'Body',
      pinned: true,
      asset_ids: [],
    });
  });

  test('derives file references from the content and carries file operations', () => {
    const id = 'ab3dkq7mzx2vlp5r6yfh4wncte';
    const save = globalThis.VylkSyncBatch.serialize({
      type: 'note.save',
      note: {title: '', tags: '', content: `![a](/assets/${id})\n![b](/assets/${id})`},
    });
    expect(save.asset_ids).toEqual([id]);
    expect(
      globalThis.VylkSyncBatch.serialize({type: 'note.delete', note_id: 'n', delete_assets: true})
        .delete_assets,
    ).toBe(true);
    expect('delete_assets' in globalThis.VylkSyncBatch.serialize({type: 'note.delete'})).toBe(
      false,
    );
    const asset = {id, size: 3, meta: {name: 'a.png'}};
    expect(
      globalThis.VylkSyncBatch.serialize({type: 'asset.create', note_id: '__assets__', asset})
        .asset,
    ).toBe(asset);
    const renamed = {id, meta: {name: 'b.png'}};
    expect(
      globalThis.VylkSyncBatch.serialize({
        type: 'asset.rename',
        note_id: '__assets__',
        asset: renamed,
      }).asset,
    ).toBe(renamed);
  });
});
