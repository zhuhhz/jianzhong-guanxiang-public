import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSelectedFormat, SELECTED_FORMAT_LIMITS } from '../src/core/selected-format';
import { cameraRaw } from './helpers/camera-raw';
import { thumbnailJpeg } from './helpers/photoshop-thumbnail';
import { transformSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

async function identify(bytes: Uint8Array, size = bytes.length) {
  let count = 0, total = 0;
  const format = await readSelectedFormat(async (offset, length) => {
    count++; total += length;
    assert.ok(length <= SELECTED_FORMAT_LIMITS.chunk);
    if (size > bytes.length) {
      const range = new Uint8Array(length);
      range.set(bytes.subarray(offset, Math.min(bytes.length, offset + length)));
      return range;
    }
    return bytes.subarray(offset, offset + length);
  }, size);
  assert.ok(count <= SELECTED_FORMAT_LIMITS.calls && total <= SELECTED_FORMAT_LIMITS.bytes);
  return format;
}
test('content signatures identify JPEG, PNG, PSD and PSB without names, paths, sources or thumbnails', async () => {
  assert.equal(await identify(thumbnailJpeg), 'JPEG');
  const png = Buffer.alloc(24); Buffer.from([137,80,78,71,13,10,26,10]).copy(png); png.writeUInt32BE(13,8); png.write('IHDR',12);
  assert.equal(await identify(png), 'PNG');
  assert.equal(await identify(Buffer.from('8BPS\0\x01')), 'PSD');
  assert.equal(await identify(Buffer.from('8BPS\0\x02')), 'PSB');
  assert.equal(await identify(Buffer.from('not a RAW file')), '');
  assert.equal(await identify(Buffer.from('8BPS\0\x03')), '');
});
test('TIFF-family RAW uses existing CFA/DNG/CR2 evidence; ordinary and unconfirmed TIFF differ', async () => {
  for (const little of [true,false]) assert.equal(await identify(cameraRaw(little)), 'RAW');
  const ordinary = cameraRaw(); ordinary.writeUInt16LE(2,74);
  assert.equal(await identify(ordinary), 'TIFF');
  const dng = cameraRaw(); dng.writeUInt16LE(50706,66); dng.writeUInt16LE(1,68); dng.writeUInt32LE(4,70); dng[74]=1;
  assert.equal(await identify(dng), 'RAW');
  const cr2 = cameraRaw(); cr2.write('CR\x02\0',8,'binary');
  // A valid CR2 directory offset follows its extended header.
  cr2.writeUInt32LE(64,4); assert.equal(await identify(cr2), 'RAW');
  const noEvidence = Buffer.from([73,73,42,0,0,0,0,0]);
  assert.equal(await identify(noEvidence), 'TIFF容器');
  assert.equal(await identify(Buffer.from([73,73,43,0,8,0,0,0,0,0,0,0,0,0,0,0])), 'TIFF容器');
  assert.equal(await identify(Buffer.from('FUJIFILMCCD-RAW \0')), 'RAW');
  const cr3 = Buffer.alloc(20); cr3.writeUInt32BE(20); cr3.write('ftypcrx ',4); assert.equal(await identify(cr3), 'RAW');
});
test('malformed and over-budget directories fall back without reading source pixels', async () => {
  const huge = cameraRaw(); huge.writeUInt16LE(512,8);
  assert.equal(await identify(huge, 1024*1024*1024), 'TIFF容器');
  const chain=Buffer.alloc(8*8192);chain.write('II');chain.writeUInt16LE(42,2);chain.writeUInt32LE(8,4);
  for(let i=0;i<7;i++){const at=8+i*8192;chain.writeUInt16LE(512,at);chain.writeUInt32LE(at+8192,at+2+512*12);}
  assert.equal(await identify(chain),'TIFF容器');
  let calls=0;
  assert.equal(await readSelectedFormat(async()=>{calls++; throw new Error('expired');},1024),'');
  assert.equal(calls,1);
  assert.equal(await readSelectedFormat(async()=>{throw new Error('must not read');},1024,()=>false),'');
});
test('unsupported known containers stay neutral rather than inheriting an AI or RAW filename', async () => {
  assert.equal(await identify(Buffer.from('%PDF-1.7\n')), 'PDF容器');
  const heif=Buffer.alloc(20);heif.writeUInt32BE(20);heif.write('ftypheic',4);
  assert.equal(await identify(heif),'HEIF容器');
});
test('native adapter inspects returned album bytes only, handles read failures and never decodes or writes', async () => {
  const code=transformSync(readFileSync('src/platform/selected-format.ts','utf8'),{loader:'ts',format:'cjs'}).code;
  let broken=false, reads=0;
  const module={exports:{} as any};
  runInNewContext(code,{module,exports:module.exports,setTimeout,clearTimeout,require:()=>({readSelectedFormat}),wx:{getFileSystemManager:()=>({
    stat:(o:any)=>o.success({stats:{isFile:()=>true,size:thumbnailJpeg.length}}),
    readFile:(o:any)=>{reads++;if(broken)return o.fail({});o.success({data:Uint8Array.from(thumbnailJpeg.subarray(o.position,o.position+o.length)).buffer});},
  })}});
  const file={name:'original.ARW',path:'wxfile://converted.png',source:'album',size:1};
  assert.equal(await module.exports.identifySelectedFormat(file,()=>true),'JPEG');
  broken=true;assert.equal(await module.exports.identifySelectedFormat(file,()=>true),'');assert.equal(reads,2);
});
