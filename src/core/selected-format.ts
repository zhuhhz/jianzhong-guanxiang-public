import { ascii, detectFormat, isTiffHeader } from './files';
import { readCameraRawDirectory } from './camera-raw';

export const SELECTED_FORMAT_LIMITS = Object.freeze({ bytes: 32 * 1024, calls: 24, chunk: 8192 });

/** Identity only, not preview compatibility. Never use a filename or extracted JPEG as evidence. */
export async function readSelectedFormat(read: (offset: number, length: number) => Promise<Uint8Array>,
  size: number, current: () => boolean = () => true): Promise<string> {
  let bytes = 0, calls = 0;
  const range = async (offset: number, length: number) => {
    if (!current() || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1
      || length > size - offset || length > SELECTED_FORMAT_LIMITS.chunk
      || bytes + length > SELECTED_FORMAT_LIMITS.bytes || calls >= SELECTED_FORMAT_LIMITS.calls) throw new Error('Probe budget or cancellation');
    bytes += length; calls++;
    const value = await read(offset, length);
    if (!current() || value.length !== length) throw new Error('Unavailable probe');
    return value;
  };
  if (!Number.isSafeInteger(size) || size < 3 || !current()) return '';
  let head: Uint8Array;
  try { head = await range(0, Math.min(size, 4096)); } catch { return ''; }
  if (isTiffHeader(head)) {
    try {
      const directory = await readCameraRawDirectory(range, size, current);
      if (directory.isRaw) return 'RAW';
      const little = head[0] === 73;
      // Ordinary photometric data is positive TIFF evidence; absence of RAW evidence alone is insufficient.
      let uncertain = directory.sony;
      const ordinary = directory.directories.map(({ bytes }) => {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let photo: number | undefined, compression = 1;
        for (let at = 0; at + 12 <= bytes.length - 4; at += 12) {
          const type = view.getUint16(at + 2, little);
          const tag = view.getUint16(at, little);
          if ([259, 262].includes(tag) && view.getUint32(at + 4, little) === 1 && [3, 4].includes(type)) {
            const value = type === 3 ? view.getUint16(at + 8, little) : view.getUint32(at + 8, little);
            if (tag === 262) photo = value;
            else compression = value;
          }
        }
        if (![1, 5, 6, 7, 8, 32773, 32946].includes(compression)) uncertain = true;
        return photo !== undefined && [0, 1, 2, 3, 4, 5, 6, 8].includes(photo);
      }).some(Boolean);
      return ordinary && !uncertain ? 'TIFF' : 'TIFF容器';
    } catch { return 'TIFF容器'; }
  }
  try {
    const format = detectFormat(head, '');
    if (format === 'SVG' && !/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(ascii(head))) return '';
    return format;
  } catch (error) {
    if ((error as { code?: string })?.code === 'UNSUPPORTED_IMAGE') return 'HEIF容器';
    return ascii(head, 0, 5) === '%PDF-' ? 'PDF容器' : '';
  }
}
