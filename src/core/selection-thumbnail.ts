import { readPhotoshopHeader } from './photoshop';
import { readPhotoshopThumbnail, checkJpegHeader } from './photoshop-thumbnail';
import { readCameraRawDirectory, rawPreviewJpeg } from './camera-raw';
import { jpegByteLength } from './raw-containers';
import { QuickViewError } from './shared';

export const SELECTION_THUMBNAIL_LIMITS = Object.freeze({
  totalBytes: 2 * 1024 * 1024, readCalls: 512, compressedBytes: 512 * 1024,
  pixels: 262144, side: 1024, headerBytes: 64 * 1024,
});
export interface SelectionThumbnail { bytes: Uint8Array; format: 'JPEG' | 'PNG'; width: number; height: number }
type Read = (offset: number, length: number) => Promise<Uint8Array>;
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const budget = () => new QuickViewError('THUMBNAIL_BUDGET', '缩略图超过安全预算。');
function dimensions(width: number, height: number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || Math.max(width, height) > SELECTION_THUMBNAIL_LIMITS.side || width * height > SELECTION_THUMBNAIL_LIMITS.pixels) throw budget();
}

/** Optional metadata/embedded-image path. It never reads layers, sensor pixels or a saved composite. */
export async function readSelectionThumbnail(read: Read, fileSize: number, isCurrent = () => true): Promise<SelectionThumbnail | undefined> {
  let total = 0, calls = 0;
  const current = () => { if (!isCurrent()) throw new QuickViewError('CANCELLED', '缩略图任务已取消。'); };
  const range: Read = async (offset, length) => {
    current();
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1
      || length > fileSize - offset || length > SELECTION_THUMBNAIL_LIMITS.compressedBytes
      || total + length > SELECTION_THUMBNAIL_LIMITS.totalBytes || calls >= SELECTION_THUMBNAIL_LIMITS.readCalls) throw budget();
    total += length; calls++;
    const bytes = await read(offset, length); current();
    if (bytes.length !== length) throw new QuickViewError('INVALID_THUMBNAIL', '缩略图读取不完整。');
    return bytes;
  };
  if (!Number.isSafeInteger(fileSize) || fileSize < 8) return;
  const head = await range(0, Math.min(32, fileSize));
  async function jpeg(offset: number, length: number, trim = false): Promise<SelectionThumbnail> {
    if (length > SELECTION_THUMBNAIL_LIMITS.compressedBytes) throw budget();
    const prefix = await range(offset, Math.min(length, SELECTION_THUMBNAIL_LIMITS.headerBytes));
    // Probe only bounded marker headers before reading the compressed payload.
    const probe = new Uint8Array(prefix.length + 2); probe.set(prefix); probe.set([255, 217], prefix.length);
    const size = checkJpegHeader(prefix[prefix.length - 2] === 255 && prefix[prefix.length - 1] === 217 ? prefix : probe);
    dimensions(size.width, size.height);
    const payload = prefix.length === length ? prefix : await range(offset, length);
    const end = trim ? jpegByteLength(payload) : payload.length;
    if (!end) throw new QuickViewError('INVALID_THUMBNAIL', '缩略图 JPEG 不完整。');
    const bytes = payload.subarray(0, end); checkJpegHeader(bytes, size.width, size.height);
    return { bytes, format: 'JPEG', ...size };
  }
  if (head[0] === 255 && head[1] === 216 && head[2] === 255) return jpeg(0, fileSize);
  if ([137,80,78,71,13,10,26,10].every((value, i) => head[i] === value)) {
    if (head.length < 29 || fileSize > SELECTION_THUMBNAIL_LIMITS.compressedBytes || view(head).getUint32(8) !== 13
      || String.fromCharCode(...head.subarray(12,16)) !== 'IHDR' || head[24] !== 8 || ![0,2,3,4,6].includes(head[25])
      || head[26] !== 0 || head[27] !== 0 || head[28] > 1) return;
    const width = view(head).getUint32(16), height = view(head).getUint32(20); dimensions(width, height);
    const bytes = await range(0, fileSize);
    if (bytes.length < 45 || view(bytes).getUint32(bytes.length - 12) !== 0
      || String.fromCharCode(...bytes.subarray(bytes.length - 8, bytes.length - 4)) !== 'IEND') return;
    let at = 8, chunks = 0, imageData = false;
    while (at < bytes.length) {
      if (++chunks > 4096 || bytes.length - at < 12) return;
      const length = view(bytes).getUint32(at), kind = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      if (length > bytes.length - at - 12 || ['acTL', 'fcTL', 'fdAT'].includes(kind)) return;
      if (kind === 'IHDR' && at !== 8) return;
      imageData ||= kind === 'IDAT'; at += length + 12;
    }
    if (!imageData) return;
    return { bytes, format: 'PNG', width, height };
  }
  if (String.fromCharCode(...head.subarray(0,4)) === '8BPS') {
    const header = readPhotoshopHeader(head);
    const safeRead: Read = async (offset, length) => {
      const bytes = await range(offset, length);
      // This fixed request is made for the selected thumbnail resource, before its JPEG payload.
      if (length === 28) {
        const fields = view(bytes); dimensions(fields.getUint32(4), fields.getUint32(8));
        if (fields.getUint32(20) > SELECTION_THUMBNAIL_LIMITS.compressedBytes) throw budget();
      }
      return bytes;
    };
    const image = await readPhotoshopThumbnail(safeRead, fileSize, header);
    return { bytes: image.jpeg, format: 'JPEG', width: image.width, height: image.height };
  }
  const tiff = head[0] === 73 && head[1] === 73 && head[2] === 42 && head[3] === 0
    || head[0] === 77 && head[1] === 77 && head[2] === 0 && head[3] === 42;
  const opaque = String.fromCharCode(...head.subarray(0,16)) === 'FUJIFILMCCD-RAW '
    || String.fromCharCode(...head.subarray(4,8)) === 'ftyp';
  if (!tiff && !opaque) return;
  const directory = await readCameraRawDirectory(range, fileSize, isCurrent);
  if (!directory.isRaw) return;
  for (const candidate of [...directory.candidates].filter(c => c.length <= SELECTION_THUMBNAIL_LIMITS.compressedBytes).sort((a,b) => a.length - b.length)) {
    current();
    try {
      const image = await jpeg(candidate.offset, candidate.length, candidate.trim);
      // Leave an unknown direction's existing EXIF intact. The native image component applies it.
      const bytes = candidate.orientation ? rawPreviewJpeg(image.bytes, candidate.orientation) : image.bytes;
      if (bytes.length > SELECTION_THUMBNAIL_LIMITS.compressedBytes) continue;
      return { ...image, bytes };
    } catch (error) { current(); if (!(error instanceof QuickViewError)) throw error; }
  }
}
