import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { chooseDesignFiles, chooseDesignFile } from '../src/platform/wechat';

const entry = (n: number) => ({ path: '/chat/' + n, tempFilePath: '/album/' + n, name: 'same.psd', size: 123, type: 'file' });
function picker(files: unknown, request?: (options: any) => void) {
  (globalThis as any).wx = { getAppBaseInfo: () => ({ SDKVersion: '3.17.6' }), canIUse: () => true,
    chooseMessageFile: (options: any) => { request?.(options); options.success({ tempFiles: files }); },
    chooseMedia: (options: any) => { request?.(options); options.success({ tempFiles: files, type: 'image' }); } };
}
for (const count of [1, 5, 9]) test(`batch native chat picker admits ${count} entries with matching count`, async () => {
  picker(Array.from({ length: count }, (_, n) => entry(n)), options => { assert.equal(options.count, count); assert.equal(options.type, 'all'); });
  const result = await chooseDesignFiles('chat-all', count);
  assert.equal(result.files.length, count); assert.equal(result.rejected, 0); assert.equal(result.overflow, 0);
  assert.ok(result.files.every(file => file.source === 'chat-all' && file.reportedType === 'file' && file.size === 123));
});
test('album uses remaining capacity and retains original image request without RAW inference', async () => {
  picker([entry(0), entry(1), entry(2), entry(3)], options => {
    assert.equal(options.count, 4); assert.deepEqual(options.mediaType, ['image']); assert.deepEqual(options.sourceType, ['album']); assert.deepEqual(options.sizeType, ['original']);
  });
  const result = await chooseDesignFiles('album', 4);
  assert.equal(result.files.length, 4); assert.equal(result.files[0].path, '/album/0'); assert.equal(result.files[0].source, 'album');
});
test('cross-realm and array-like picker returns preserve all valid paths', async () => {
  for (const list of [runInNewContext('[{path:"/a",name:"a.psd",size:1},{path:"/b",name:"a.psd",size:2}]'), { 0: entry(0), 1: entry(1), length: 2 }]) {
    picker(list); const result = await chooseDesignFiles('chat-all', 9);
    assert.equal(result.files.length, 2); assert.notEqual(result.files[0].path, result.files[1].path);
  }
});
test('partial invalid paths and over-limit native returns are reported without discarding admitted items', async () => {
  picker([null, { path: '' }, entry(0), entry(1), entry(2), entry(3)]);
  const result = await chooseDesignFiles('chat-all', 3);
  assert.equal(result.files.length, 3); assert.equal(result.rejected, 2); assert.equal(result.overflow, 1);
  picker([ { ...entry(0), size: -1 }, { ...entry(1), size: Infinity } ]);
  assert.deepEqual((await chooseDesignFiles('chat-file', 2)).files.map(file => file.size), [0, 0]);
});
test('empty lists, invalid paths, cancellations and invalid capacities retain explicit errors', async () => {
  picker([]); await assert.rejects(chooseDesignFiles(), { code: 'NO_FILE_EMPTY_LIST' });
  picker([{ tempFilePath: '/not-a-chat-path' }]); await assert.rejects(chooseDesignFiles(), { code: 'NO_FILE_PATH_MISSING' });
  for (const count of [0, 10, 1.5]) await assert.rejects(chooseDesignFiles('chat-all', count), { code: 'SELECTION_CAPACITY' });
  (wx as any).chooseMessageFile = (options: any) => options.fail({ errMsg: 'chooseMessageFile:fail cancel' });
  await assert.rejects(chooseDesignFiles(), /已取消选择/);
});
test('single-file API keeps its first-entry contract and count one', async () => {
  picker([entry(0), entry(1)], options => assert.equal(options.count, 1));
  assert.equal((await chooseDesignFile()).path, '/chat/0');
});
