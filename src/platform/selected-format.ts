import { readSelectedFormat } from '../core/selected-format';
import type { ChosenFile } from './wechat';

let reading = false;
/** Optional read-only probe. A timed-out native callback keeps its slot until it settles. */
export async function identifySelectedFormat(file: ChosenFile, current: () => boolean): Promise<string> {
  if (reading || !current()) return '';
  reading = true;
  let expired = false, timer: ReturnType<typeof setTimeout> | undefined;
  const valid = () => !expired && current();
  const running = (async () => {
    try {
      if (!/^(?:wxfile:\/\/|http:\/\/tmp\/|[A-Za-z]:[\\/]|\/(?!\/))/.test(file.path)) return '';
      const fs = wx.getFileSystemManager();
      const size = await new Promise<number>((resolve, reject) => fs.stat({ path: file.path, recursive: false,
        success: value => !Array.isArray(value.stats) && value.stats.isFile() ? resolve(value.stats.size) : reject(new Error('Not a file')), fail: reject }));
      return await readSelectedFormat((offset, length) => new Promise<Uint8Array>((resolve, reject) => {
        if (!valid()) return reject(new Error('Cancelled'));
        fs.readFile({ filePath: file.path, position: offset, length,
          success: value => valid() && typeof value.data !== 'string' ? resolve(new Uint8Array(value.data)) : reject(new Error('Unavailable file')), fail: reject });
      }), size, valid);
    } catch { return ''; }
  })().finally(() => { reading = false; clearTimeout(timer); });
  return Promise.race([running, new Promise<string>(resolve => { timer = setTimeout(() => { expired = true; resolve(''); }, 1000); })]);
}
