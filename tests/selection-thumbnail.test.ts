import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readSelectionThumbnail, SELECTION_THUMBNAIL_LIMITS as limits } from '../src/core/selection-thumbnail';
import { photoshopPrefix, resource, thumbnailData, thumbnailJpeg, smallPhotoshop } from './helpers/photoshop-thumbnail';
import { cameraRaw } from './helpers/camera-raw';
const { PNG } = createRequire(__filename)('pngjs');

function reader(bytes: Uint8Array, fileSize = bytes.length) {
  const reads: {offset: number; length: number}[] = [];
  return { reads, fileSize, read: async (offset: number, length: number) => {
    reads.push({ offset, length }); assert.ok(offset + length <= bytes.length, 'Must not read unrelated layers/composite/sensor data');
    return bytes.subarray(offset, offset + length);
  }, total: () => reads.reduce((n,r)=>n+r.length,0) };
}

for (const version of [1,2] as const) test(`selection PSD/PSB ${version} extracts a real 1036 JPEG from a sparse 600 MiB source`, async () => {
  const prefix = photoshopPrefix(version, 19056, 15276, resource(1036, thumbnailData()));
  const r = reader(prefix, 600 * 1024 * 1024);
  const image = await readSelectionThumbnail(r.read, r.fileSize);
  assert.equal(image?.format, 'JPEG'); assert.deepEqual(Buffer.from(image!.bytes), thumbnailJpeg);
  assert.deepEqual([image!.width,image!.height],[64,48]);
  assert.ok(r.total() < 2048); assert.ok(r.reads.length < 12); assert.ok(r.reads.every(q=>q.length<=limits.compressedBytes));
});

test('missing and 1033-only thumbnails cannot become a successful grid preview', async () => {
  for (const resources of [Buffer.alloc(0), resource(1033, thumbnailData())]) {
    const bytes=smallPhotoshop(1,resources), r=reader(bytes);
    await assert.rejects(readSelectionThumbnail(r.read,r.fileSize)); assert.ok(r.total()<1024);
  }
});

test('PSD oversized pixels or compressed payload stop at the thumbnail header before reading JPEG data', async () => {
  for (const options of [{width:3000,height:2000},{jpeg:Buffer.alloc(limits.compressedBytes+1)}]) {
    const resourceData=resource(1036,thumbnailData(options));
    const bytes=photoshopPrefix(1,19056,15276,resourceData), r=reader(bytes);
    await assert.rejects(readSelectionThumbnail(r.read,r.fileSize), (e:any)=>e.code==='THUMBNAIL_BUDGET');
    assert.ok(r.total()<128); assert.ok(r.reads.every(q=>q.length<=32));
  }
});

test('ordinary JPEG and PNG use actual signatures and small validated pixels', async () => {
  const png=PNG.sync.write(new PNG({width:20,height:12}));
  for (const [bytes,format,w,h] of [[thumbnailJpeg,'JPEG',64,48],[png,'PNG',20,12]] as const) {
    const r=reader(bytes), image=await readSelectionThumbnail(r.read,r.fileSize);
    assert.equal(image?.format,format); assert.deepEqual([image?.width,image?.height],[w,h]);
    assert.deepEqual(Buffer.from(image!.bytes),bytes); assert.ok(r.total()<=bytes.length+32);
  }
});

test('large original JPEG/PNG or excessive PNG pixel dimensions never reach the native decoder', async () => {
  for (const bytes of [thumbnailJpeg,PNG.sync.write(new PNG({width:2,height:2}))]) {
    const r=reader(bytes,limits.compressedBytes+1);
    try { assert.equal(await readSelectionThumbnail(r.read,r.fileSize),undefined); }
    catch(e:any){ assert.equal(e.code,'THUMBNAIL_BUDGET'); }
    assert.ok(r.total()<=32);
  }
  const png=PNG.sync.write(new PNG({width:2,height:2}));png.writeUInt32BE(50000,16);
  const r=reader(png);await assert.rejects(readSelectionThumbnail(r.read,r.fileSize));assert.equal(r.total(),32);
});

test('RAW uses the small embedded JPEG and keeps authoritative EXIF orientation without sensor processing', async () => {
  const bytes=cameraRaw(true,6),r=reader(bytes,800*1024*1024);
  const image=await readSelectionThumbnail(r.read,r.fileSize);
  assert.equal(image?.format,'JPEG'); assert.deepEqual([image?.width,image?.height],[64,48]);
  const result=Buffer.from(image!.bytes), exif=result.indexOf(Buffer.from('Exif\0\0'));
  assert.ok(exif>=0);assert.equal(result.readUInt16LE(exif+24),6);
  assert.ok(r.total()<2048);assert.ok(r.reads.length<20);
});

test('RAW skips larger compressed candidates and missing candidates safely', async () => {
  const bytes=cameraRaw(), data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  data.setUint32(42,limits.compressedBytes+1,true);
  const r=reader(bytes,2*limits.compressedBytes);
  assert.equal(await readSelectionThumbnail(r.read,r.fileSize),undefined);assert.ok(r.reads.every(q=>q.offset<256));
  const no=cameraRaw();new DataView(no.buffer,no.byteOffset,no.byteLength).setUint16(8,1,true);
  // This intentionally invalid directory is rejected rather than walking sensor bytes.
  const n=reader(no);await assert.rejects(readSelectionThumbnail(n.read,n.fileSize));assert.ok(n.total()<4096);
});

test('RAW tries the smaller valid candidate first, without reading a larger sibling', async () => {
  const app=Buffer.alloc(24);app.set([255,224,0,22]);
  const large=Buffer.concat([thumbnailJpeg.subarray(0,2),app,thumbnailJpeg.subarray(2)]);
  const bytes=Buffer.alloc(2048+thumbnailJpeg.length);cameraRaw().copy(bytes);
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  data.setUint32(42,large.length,true);bytes.set(large,256);
  data.setUint16(64,3,true);
  for(const [i,tag,value]of [[0,262,32803],[1,513,2048],[2,514,thumbnailJpeg.length]]){
    const at=66+i*12;data.setUint16(at,tag,true);data.setUint16(at+2,4,true);data.setUint32(at+4,1,true);data.setUint32(at+8,value,true);
  }
  data.setUint32(102,0,true);bytes.set(thumbnailJpeg,2048);
  const r=reader(bytes),image=await readSelectionThumbnail(r.read,r.fileSize);
  assert.equal(image?.width,64);assert.ok(r.reads.some(q=>q.offset===2048));assert.ok(!r.reads.some(q=>q.offset===256));
});

test('unrelated PSD resources cannot cause unbounded tiny I/O and plain TIFF stays a placeholder', async () => {
  const bytes=photoshopPrefix(1,64,48,Buffer.concat(Array.from({length:600},()=>resource(2000,Buffer.alloc(0))))),r=reader(bytes);
  await assert.rejects(readSelectionThumbnail(r.read,r.fileSize),(e:any)=>e.code==='THUMBNAIL_BUDGET');
  assert.equal(r.reads.length,limits.readCalls);assert.ok(r.total()<8192);
  const tiff=cameraRaw();tiff.writeUInt16LE(256,66);
  const t=reader(tiff);assert.equal(await readSelectionThumbnail(t.read,t.fileSize),undefined);
  assert.ok(t.reads.every(q=>q.offset<256));
});

test('animated PNG metadata is rejected instead of caching many decoded frames', async () => {
  const png=PNG.sync.write(new PNG({width:8,height:8})),chunk=Buffer.alloc(20);chunk.writeUInt32BE(8);chunk.write('acTL',4);
  const bytes=Buffer.concat([png.subarray(0,33),chunk,png.subarray(33)]),r=reader(bytes);
  assert.equal(await readSelectionThumbnail(r.read,r.fileSize),undefined);
});

test('plain TIFF, SVG, AI, malformed and cancelled tasks remain optional placeholders', async () => {
  for (const bytes of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),Buffer.from('%PDF-1.7 fake AI'),Buffer.from('unknown file')]) {
    const r=reader(bytes); assert.equal(await readSelectionThumbnail(r.read,r.fileSize),undefined);
  }
  const r=reader(thumbnailJpeg);await assert.rejects(readSelectionThumbnail(r.read,r.fileSize,()=>false),(e:any)=>e.code==='CANCELLED');
  assert.equal(r.reads.length,0);
});
