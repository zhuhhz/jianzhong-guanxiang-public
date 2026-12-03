import { readSelectionThumbnail, SELECTION_THUMBNAIL_LIMITS } from '../core/selection-thumbnail';
import type { ChosenFile } from './wechat';

export interface SelectionThumbnail { path: string; release(): Promise<void> }
const owned = new Map<string, number>(); // Small accounting records, never image buffers.
let ready: Promise<void> | undefined;
let extracting = false;
const manager = () => wx.getFileSystemManager();
const directory = () => `${wx.env.USER_DATA_PATH}/quickview-thumbs-v1`;
const unlink = (path: string) => new Promise<void>((resolve, reject) => manager().unlink({ filePath: path, success: () => resolve(), fail: reject }));
function ensureDirectory() {
  return ready ||= (async () => {
    await new Promise<void>((resolve, reject) => manager().mkdir({ dirPath: directory(), recursive: true, success: () => resolve(),
      fail: () => manager().access({ path: directory(), success: () => resolve(), fail: reject }) }));
    const names = await new Promise<string[]>((resolve, reject) => manager().readdir({ dirPath: directory(), success: result => resolve(result.files), fail: reject }));
    if (names.length > 64) throw new Error('Thumbnail directory exceeds bounded recovery limit');
    // This dedicated namespace is never part of cleanupPreview(), nor a source-file location.
    for (const name of names) if (/^qvt_[a-zA-Z0-9_]+\.(jpg|png)$/.test(name)) await unlink(`${directory()}/${name}`);
  })();
}

/** Optional, bounded content extraction. Failures stay local to the grid thumbnail. */
async function extract(file: ChosenFile, isCurrent: () => boolean): Promise<SelectionThumbnail | undefined> {
  if (!isCurrent() || !/^(?:wxfile:\/\/|http:\/\/tmp\/|[A-Za-z]:[\\/]|\/(?!\/))/.test(file.path)) return;
  let path = '';
  const release = async () => {
    if (!path || !owned.has(path)) return;
    try { await unlink(path); owned.delete(path); } catch { /* Keep failed deletions charged to the hard cache quota. */ }
  };
  try {
    const size = await new Promise<number>((resolve, reject) => manager().stat({ path: file.path, recursive: false,
      success: result => !Array.isArray(result.stats) && result.stats.isFile() ? resolve(result.stats.size) : reject(new Error('Not a file')), fail: reject }));
    if (!isCurrent()) return;
    const thumbnail = await readSelectionThumbnail(async (offset, length) => {
      if (!isCurrent()) throw new Error('Cancelled');
      return new Promise<Uint8Array>((resolve, reject) => manager().readFile({ filePath: file.path, position: offset, length,
        success: result => {
          if (!isCurrent() || typeof result.data === 'string' || result.data.byteLength !== length) return reject(new Error('Unavailable thumbnail'));
          resolve(new Uint8Array(result.data));
        }, fail: reject }));
    }, size, isCurrent);
    if (!thumbnail || !isCurrent()) return;
    await ensureDirectory();
    if (!isCurrent() || owned.size >= 9 || [...owned.values()].reduce((sum, bytes) => sum + bytes, 0) + thumbnail.bytes.byteLength > 9 * SELECTION_THUMBNAIL_LIMITS.compressedBytes) return;
    path = `${directory()}/qvt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}.${thumbnail.format === 'PNG' ? 'png' : 'jpg'}`;
    owned.set(path, thumbnail.bytes.byteLength);
    await new Promise<void>((resolve, reject) => manager().writeFile({ filePath: path, data: thumbnail.bytes.slice().buffer as ArrayBuffer, success: () => resolve(), fail: reject }));
    if (!isCurrent()) { await release(); return; }
    return { path, release };
  } catch { await release(); return; }
}

export async function prepareSelectionThumbnail(file: ChosenFile, isCurrent: () => boolean): Promise<SelectionThumbnail | undefined> {
  if (extracting || !isCurrent()) return;
  extracting = true;
  let expired = false, timer: ReturnType<typeof setTimeout> | undefined;
  // A stalled optional native callback must not indefinitely block a formal preview.
  // Keep the underlying slot occupied until it settles: timeout never starts parallel I/O.
  const running = extract(file, () => !expired && isCurrent()).finally(() => { extracting = false; clearTimeout(timer); });
  return Promise.race([running, new Promise<undefined>(resolve => { timer = setTimeout(() => { expired = true; resolve(undefined); }, 3000); })]);
}
