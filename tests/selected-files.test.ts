import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendSelected, categoryFor, filterSelected, MAX_SELECTED_ITEMS } from '../src/core/selected-files';
import type { ChosenFile } from '../src/platform/wechat';

let id = 0;
const nextId = () => `selected-${++id}`;
const file = (name: string, source: ChosenFile['source'] = 'chat-all', path = `/chat/${name}`): ChosenFile => ({
  name, source, path, size: 1024,
});

for (const count of [1, 5, 9]) test(`selection queue admits ${count} files without mutating the input`, () => {
  const files = Array.from({ length: count }, (_, i) => file(`${i}.psd`));
  const before = JSON.stringify(files), result = appendSelected([], files, nextId);
  assert.equal(result.items.length, count); assert.equal(result.overflow, 0);
  assert.equal(new Set(result.items.map(item => item.id)).size, count);
  assert.ok(result.items.every(item => item.status === '待预览'));
  assert.equal(JSON.stringify(files), before);
});

test('five chat files and four album photos share the same nine-item capacity and preserve order and source', () => {
  const first = appendSelected([], Array.from({ length: 5 }, (_, i) => file(`${i}.psd`)), nextId);
  const second = appendSelected(first.items, Array.from({ length: 4 }, (_, i) => file(`photo${i}.jpg`, 'album', `/album/${i}`)), nextId);
  assert.equal(MAX_SELECTED_ITEMS, 9); assert.equal(second.items.length, 9); assert.equal(second.overflow, 0);
  assert.deepEqual(second.items.slice(0, 5), first.items);
  assert.ok(second.items.slice(5).every(item => item.category === '其他' && item.source === 'album'));
  assert.equal(first.items.length, 5);
});

test('six existing files admit only three of four returned items and a full queue admits none', () => {
  const first = appendSelected([], Array.from({ length: 6 }, (_, i) => file(`${i}.tif`)), nextId);
  const second = appendSelected(first.items, Array.from({ length: 4 }, (_, i) => file(`photo${i}.png`, 'album')), nextId);
  assert.equal(second.items.length, 9); assert.equal(second.overflow, 1);
  const full = appendSelected(second.items, [file('extra.ai')], () => assert.fail('A rejected item must not acquire an ID'));
  assert.deepEqual(full.items, second.items); assert.equal(full.overflow, 1);
});

test('identical names at different paths and repeated handles are retained as independent selections', () => {
  const a = file('same.psd', 'chat-all', '/chat/a'), b = file('same.psd', 'chat-all', '/chat/b');
  const items = appendSelected([], [a, b, a], nextId).items;
  assert.deepEqual(items.map(item => item.path), ['/chat/a', '/chat/b', '/chat/a']);
  assert.equal(new Set(items.map(item => item.id)).size, 3);
});

test('unconfirmed names and sources remain neutral and confirmed content alone determines categories', () => {
  assert.equal(categoryFor(file('camera.ARW', 'album')), '其他');
  assert.equal(categoryFor(file('camera.ARW', 'album'), 'JPEG'), '图片');
  assert.equal(categoryFor(file('camera.ARW', 'album'), 'RAW'), 'RAW');
  assert.equal(categoryFor(file('renamed.PSD'), 'JPEG'), '图片');
  assert.equal(categoryFor(file('renamed.jpg'), 'PSD'), 'PSD / PSB');
  for (const name of ['a.arw', 'b.CR2', 'c.cr3', 'd.nef', 'e.raf', 'f.dng']) assert.equal(categoryFor(file(name)), '其他');
  for (const [name, expected] of [['x.PSB', 'PSD / PSB'], ['x.tiff', 'TIFF'], ['x.AI', 'AI'], ['x.SVG', 'SVG'], ['x.jpeg', '图片'], ['unknown', '其他']]) {
    assert.equal(categoryFor(file(name)), '其他');
    assert.equal(categoryFor(file('unreliable'), name.split('.').pop()), expected);
  }
});

test('category and case-insensitive filename search combine without changing filenames or removing hidden items', () => {
  const items = appendSelected([], [file('Cover.PSD'), file('cover.JPG'), file('Poster.psb'), file('封面.png')], nextId).items
    .map((item, index) => ({ ...item, category: categoryFor(item, ['PSD', 'JPEG', 'PSB', 'PNG'][index]) }));
  const before = JSON.stringify(items);
  assert.deepEqual(filterSelected(items, '全部', ' COVER ').map(item => item.name), ['Cover.PSD', 'cover.JPG']);
  assert.deepEqual(filterSelected(items, 'PSD / PSB', 'cover').map(item => item.name), ['Cover.PSD']);
  assert.deepEqual(filterSelected(items, '图片', '封面').map(item => item.name), ['封面.png']);
  assert.deepEqual(filterSelected(items, 'RAW', 'cover'), []);
  assert.equal(filterSelected(items, '全部', '').length, 4);
  assert.equal(JSON.stringify(items), before);
});
