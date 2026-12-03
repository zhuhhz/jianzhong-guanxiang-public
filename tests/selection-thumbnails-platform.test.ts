import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import * as core from '../src/core/selection-thumbnail';
import { thumbnailJpeg, photoshopPrefix, resource, thumbnailData } from './helpers/photoshop-thumbnail';

const code = transformSync(readFileSync('src/platform/selection-thumbnails.ts', 'utf8'), { loader: 'ts', format: 'cjs' }).code;
function runtime(options: { delayedWrite?: boolean; failedUnlink?: boolean; stale?: boolean } = {}) {
  const files = new Map<string, Uint8Array>([['/source.jpg', thumbnailJpeg]]), removed: string[] = [], reads: number[] = [];
  if (options.stale) { files.set('/user/quickview-thumbs-v1/qvt_old.jpg', thumbnailJpeg); files.set('/user/quickview-thumbs-v1/user-original.jpg', thumbnailJpeg); }
  let finish: (() => void) | undefined;
  const native = {
    stat: (o: any) => files.has(o.path) ? o.success({ stats: { isFile: () => true, size: o.path === '/large.psd' ? 600 * 1024 * 1024 : files.get(o.path)!.length } }) : o.fail({}),
    readFile: (o: any) => { reads.push(o.length); const bytes = Uint8Array.from(files.get(o.filePath)!.subarray(o.position, o.position + o.length)); o.success({ data: bytes.buffer }); },
    mkdir: (o: any) => o.success({}),
    readdir: (o: any) => o.success({ files: [...files.keys()].filter(p => p.startsWith(o.dirPath + '/')).map(p => p.slice(o.dirPath.length + 1)) }),
    unlink: (o: any) => { if (options.failedUnlink) return o.fail({}); removed.push(o.filePath); files.delete(o.filePath); o.success({}); },
    writeFile: (o: any) => { files.set(o.filePath, new Uint8Array(o.data)); if (options.delayedWrite) finish = () => o.success({}); else o.success({}); },
  };
  const module = { exports: {} as any };
  runInNewContext(code, { module, exports: module.exports, require: () => core, wx: { env: { USER_DATA_PATH: '/user' }, getFileSystemManager: () => native }, Uint8Array, Error, setTimeout, clearTimeout });
  return { files, removed, reads, prepare: module.exports.prepareSelectionThumbnail as (file: {path:string;name:string;size:number}, current:()=>boolean)=>Promise<{path:string;release():Promise<void>}|undefined>, finish: () => finish?.(), writing: () => !!finish };
}
const file = (path='/source.jpg') => ({ path, name: 'source.jpg', size: 0 });
test('platform owns only the extracted thumbnail of a 600 MiB PSD and never deletes its source', async () => {
  const r = runtime({ stale: true }); r.files.set('/large.psd', photoshopPrefix(1, 19056, 15276, resource(1036, thumbnailData())));
  const thumb = await r.prepare(file('/large.psd'), () => true);
  assert.ok(thumb?.path.startsWith('/user/quickview-thumbs-v1/qvt_'));
  assert.equal(/^qv_/.test(thumb!.path.split('/').slice(-1)[0]), false);
  assert.ok(r.reads.reduce((n, x) => n+x, 0) < 2048);
  assert.ok(r.removed.includes('/user/quickview-thumbs-v1/qvt_old.jpg'));
  assert.ok(r.files.has('/user/quickview-thumbs-v1/user-original.jpg'));
  await thumb!.release(); await thumb!.release(); assert.ok(r.files.has('/large.psd')); assert.ok(!r.files.has(thumb!.path));
});
test('cancellation after a late native write releases its own result without touching the original', async () => {
  const r = runtime({ delayedWrite: true }); let current = true;
  const task = r.prepare(file(), () => current);
  for (let i=0;i<30&&!r.writing();i++) await new Promise(resolve => setTimeout(resolve,0));
  assert.equal(r.writing(), true); current = false; r.finish(); assert.equal(await task, undefined);
  assert.deepEqual([...r.files.keys()], ['/source.jpg']);
});
test('nine cache files remain the hard limit when deletion fails, and expired sources silently fall back', async () => {
  const r = runtime({ failedUnlink: true });
  assert.equal(await r.prepare(file('/expired.jpg'), () => true), undefined);
  for (let i=0;i<9;i++) { const thumb = await r.prepare(file(), () => true); assert.ok(thumb); await thumb.release(); }
  assert.equal(await r.prepare(file(), () => true), undefined);
  assert.equal([...r.files.keys()].filter(p => p.includes('/qvt_')).length, 9); assert.ok(r.files.has('/source.jpg'));
});

test('an unresponsive native callback times out without opening another optional I/O slot', async () => {
  const module = { exports: {} as any }; let expire!: () => void, reads=0;
  runInNewContext(code, { module, exports:module.exports, require:()=>core, Uint8Array, Error,
    setTimeout:(done:()=>void)=>{expire=done;return 1},clearTimeout:()=>{},
    wx:{getFileSystemManager:()=>({stat:()=>{reads++}})} });
  const first=module.exports.prepareSelectionThumbnail(file(),()=>true);
  expire(); assert.equal(await first,undefined);
  assert.equal(await module.exports.prepareSelectionThumbnail(file(),()=>true),undefined);
  assert.equal(reads,1);
});
