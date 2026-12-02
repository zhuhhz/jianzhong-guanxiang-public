// Local UI fixtures + desktop layout checks. No WeChat runtime/device PASS is implied.
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { parseArgs } from 'node:util';
import { transformSync } from 'esbuild';
import { SaxesParser } from 'saxes';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { source: { type: 'string', default: root }, out: { type: 'string' }, scenario: { type: 'string' } } });
const source = resolve(values.source), evidence = join(root, 'test-results');
mkdirSync(evidence, { recursive: true });
const out = values.out ? resolve(values.out) : mkdtempSync(join(evidence, 'ui-layout-'));
if (existsSync(out) && readdirSync(out).length) throw new Error('Choose an empty output directory; existing evidence is preserved.');
mkdirSync(out, { recursive: true });
const prefix = join(source, 'src/pages/index/index');
const inputs = Object.fromEntries(['ts', 'wxml', 'wxss'].map(ext => [ext, readFileSync(prefix + '.' + ext, 'utf8')]));
const code = transformSync(inputs.ts, { loader: 'ts', format: 'cjs' }).code;
let definition;
runInNewContext(code, { Page: value => { definition = value; }, require: () => ({}), console });
const tree = { children: [] }, stack = [tree], parser = new SaxesParser({ fragment: true });
parser.on('opentag', tag => { const node = { name: tag.name, attrs: tag.attributes, children: [] }; stack.at(-1).children.push(node); stack.push(node); });
parser.on('text', text => stack.at(-1).children.push(text));
parser.on('closetag', () => stack.pop());
const xml = inputs.wxml.replace(/&/g, '&amp;').replace(/"[^"\n]*"/g, attr => attr.replace(/</g, '&lt;'))
  .replace(/\b(wx:else|lazy-load|scale-area|inertia|out-of-bounds|scale|selectable)(?=[\s/>])/g, '$1=""');
parser.write(xml).close();
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function evaluate(value, scope) { return runInNewContext(value.replace(/^{{|}}$/g, ''), scope, { timeout: 1000 }); }
const interpolate = (value, scope) => value.replace(/{{([\s\S]*?)}}/g, (_, expr) => escape(evaluate(expr, scope)));
function render(node, scope) {
  if (typeof node === 'string') return interpolate(node, scope);
  if (['page-container', 'canvas'].includes(node.name)) return '';
  if (node.attrs['wx:for']) return evaluate(node.attrs['wx:for'], scope).map((item, index) => render({ ...node, attrs: Object.fromEntries(Object.entries(node.attrs).filter(([k]) => k !== 'wx:for')) }, { ...scope, item, index })).join('');
  const tag = ({ view: 'div', text: 'span', button: 'wx-button', 'scroll-view': 'div', image: 'img', 'movable-view': 'div', 'movable-area': 'div', block: 'div' })[node.name] || node.name;
  const attrs = Object.entries(node.attrs).filter(([k]) => !/^(wx:|bind|catch)/.test(k) && !['scroll-x', 'scroll-y', 'show-menu-by-longpress', 'lazy-load'].includes(k))
    .map(([k, v]) => k === 'disabled' ? evaluate(v, scope) ? ' disabled' : '' : ' ' + k + '="' + interpolate(v, scope) + '"').join('');
  let content = '', matched = false;
  for (const child of node.children) {
    if (typeof child === 'string') { content += render(child, scope); continue; }
    if (child.attrs['wx:if']) { matched = !!evaluate(child.attrs['wx:if'], scope); if (!matched) continue; }
    else if (child.attrs['wx:elif']) { if (matched) continue; matched = !!evaluate(child.attrs['wx:elif'], scope); if (!matched) continue; }
    else if ('wx:else' in child.attrs) { if (matched) continue; matched = true; }
    else matched = false;
    content += render(child, scope);
  }
  return '<' + tag + attrs + '>' + content + (['img', 'input'].includes(tag) ? '' : '</' + tag + '>');
}
// Retain the native host selector specificity: an ordinary HTML button hid R002's defect.
const nativeStyle = 'wx-button{display:block;box-sizing:border-box;text-align:center;border-radius:4px;position:relative;overflow:hidden;cursor:pointer;font-size:17px;line-height:1.4}wx-button:not([size=mini]){margin-left:auto;margin-right:auto;width:184px}wx-button[size=mini]{font-size:16px;line-height:2;padding:0 .75em;width:auto}';
const css = inputs.wxss.replace(/([^{}]+)\{/g, (all, selectors) => selectors.replace(/(^|[\s,>+~])(button|view|text)(?=[\s.#[:>+~,]|$)/g, (_, space, tag) => space + ({ button: 'wx-button', view: 'div', text: 'span' })[tag]) + '{')
  .replace(/(-?[\d.]+)rpx/g, 'calc($1 * 100vw / 750)');
const testStyle = 'html,body{margin:0;padding:0;font-family:Arial,"Microsoft YaHei",sans-serif}*{animation:none!important;transition:none!important}.selection-scroll,.preview-notes,.preview-content,.stage-message-scroll{overflow-y:auto}.selected-filters{overflow-x:auto}img.preview-image{display:block;object-fit:contain}';
const viewports = [[320,568],[375,667],[390,844],[430,932],[768,1024],[1024,768],[1024,1366],[1440,900],[240,568],[650,480],[1440,400]];
const scenarios = ['home','grid','search','filter','preview-landscape','preview-portrait','tools','details','loading','error','export','theme','delete'];
if (values.scenario && !scenarios.includes(values.scenario)) throw new Error('Unknown UI scenario.');
const items = Array.from({ length: 9 }, (_, index) => ({ id: 'fixture-' + index, name: ['很长的文件名用于布局检查', '景色', '封面'][index % 3].repeat(8) + ['.psd','.arw','.tif'][index % 3], path: '/layout-fixture/' + index, size: 1024,
  category: ['PSD / PSB','RAW','TIFF'][index % 3], formatLabel: ['PSD','RAW','TIFF'][index % 3], thumbnailPath: '', status: '待预览', source: 'chat-all' }));
function fixture(scenario, theme) {
  const data = { ...definition.data, theme, limitsOpen: true, selectedItems: items, visibleItems: items, selectedCount: 9, selectedQuery: '', selectedCategory: '全部',
    fileFacts: [{ label: '识别格式', value: 'PSD' }, { label: '图像画布', value: '6000 × 4000 px' }] };
  if (['grid','search','filter','delete'].includes(scenario)) { data.selectionGridOpen = true; data.selectionPanel = scenario === 'grid' ? '' : scenario === 'delete' ? 'manage' : scenario; return data; }
  if (scenario === 'home' || scenario === 'theme') { data.selectedCount = 0; data.themePickerOpen = scenario === 'theme'; return data; }
  const portrait = scenario === 'preview-portrait';
  const width = portrait ? 400 : 600, height = portrait ? 600 : 400;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#c2d3d3"/><rect x="1" y="1" width="${width-2}" height="${height-2}" fill="none" stroke="#193e48"/><text x="50%" y="50%" text-anchor="middle" fill="#193e48" font-size="20">UI LAYOUT FIXTURE</text></svg>`;
  Object.assign(data, { hasFile: true, selectionGridOpen: true, activePosition: 3, filename: items[0].name, filesize: '24 MiB', format: 'PSD', dimensions: '6000 × 4000 px',
    previewPath: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), previewAtOriginalSize: true, canSave: true, canNative: true,
    canShareImage: true, rawAutoAvailable: true, canRawPixels: true, canViewRawJpeg: true, importantWarnings: ['8 位合成 PNG；不保留图层或 16 位数据。'], layoutWidth: width, layoutHeight: height });
  if (scenario === 'tools') data.previewToolsOpen = true;
  if (scenario === 'details') data.previewDetailsOpen = true;
  if (scenario === 'loading') Object.assign(data, { busy: true, busyText: '正在本地解析…', busyHint: '正在生成设计稿预览', previewPath: '', canSave: false, canNative: false });
  if (scenario === 'error') Object.assign(data, { previewPath: '', canSave: false, canNative: false, canViewRawJpeg: false, errorMessage: '临时预览已失效，请重新选择文件。'.repeat(3) });
  if (scenario === 'export') Object.assign(data, { busy: true, exportMode: 'native', nativeState: 'GENERATING', nativeProgress: 40, busyText: '正在生成原尺寸 PNG…' });
  return data;
}
const browserScript = data => `window.wx={nextTick:done=>requestAnimationFrame(done)};window.Page=d=>window.definition=d;window.require=()=>({});${code}\nwindow.page={...definition,data:${JSON.stringify(data)},setData(update,done){Object.assign(this.data,update);if(update.stageStyle!==undefined)document.querySelector('.stage')?.setAttribute('style',update.stageStyle);done?.()},createSelectorQuery(){const selected=[];return {select(s){selected.push(s);return this},boundingClientRect(){return this},fields(){return this},exec(done){done(selected.map(s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height,'min-height':getComputedStyle(e).minHeight}}))}}}};page.scheduleDetail=()=>{};if(page.data.previewPath){page.previewFrame={path:page.data.previewPath,width:page.data.layoutWidth,height:page.data.layoutHeight};page.fitPreviewFrame()}`;

const browserPath = process.env.UI_BROWSER || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
if (!browserPath) throw new Error('No local Chromium browser. Set UI_BROWSER; no browser is downloaded.');
const profile = mkdtempSync(join(out, 'browser-profile-'));
const browser = spawn(browserPath, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'], { windowsHide: true, stdio: 'ignore' });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket, send;
const results = [];
try {
  for (let n=0;n<100&&!existsSync(join(profile,'DevToolsActivePort'));n++) await delay(100);
  const port = readFileSync(join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];
  const target = (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  let serial=0;const pending=new Map();
  socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(pending.has(m.id)){const cb=pending.get(m.id);pending.delete(m.id);m.error?cb.reject(new Error(JSON.stringify(m.error))):cb.resolve(m.result);}});
  send=(method,params={})=>new Promise((resolve,reject)=>{const id=++serial;const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Browser timeout: '+method));},15000);pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value)},reject:error=>{clearTimeout(timer);reject(error)}});socket.send(JSON.stringify({id,method,params}));});
  await send('Network.enable'); await send('Network.setBlockedURLs',{urls:['http://*','https://*']});
  for (const [viewportIndex,[width,height]] of viewports.entries()) for (const [scenarioIndex,scenario] of scenarios.entries()) {
    if (values.scenario && scenario !== values.scenario) continue;
    const theme=['ink','paper','night'][(viewportIndex+scenarioIndex)%3], data=fixture(scenario,theme);
    const id=`${width}x${height}-${scenario}-${theme}`, html=join(out,id+'.html');
    writeFileSync(html,'<!doctype html><html><meta charset="utf-8"><style>'+nativeStyle+testStyle+css+'</style><body>'+render(tree.children.find(n=>typeof n!=='string'),data)+'<script>'+browserScript(data).replace(/<\/script/gi,'<\\/script')+'</script></body></html>');
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await send('Page.navigate',{url:pathToFileURL(html).href}); await delay(100);
    const inspected=await send('Runtime.evaluate',{returnByValue:true,expression:`JSON.stringify((()=>{const bad=[];const rect=s=>document.querySelector(s)?.getBoundingClientRect();const inside=(r)=>r&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;const scroll=document.querySelector('.selection-scroll');if(document.documentElement.scrollWidth>innerWidth+1)bad.push('page-horizontal-overflow');if(scroll&&scroll.scrollWidth>scroll.clientWidth+1)bad.push('grid-horizontal-overflow');const cards=[...document.querySelectorAll('.selection-card')].map(e=>e.getBoundingClientRect());if(cards.length){if(cards.some(r=>Math.abs(r.width-r.height)>1||r.width>211))bad.push('grid-card-size');const columns=new Set(cards.map(r=>Math.round(r.left))).size;if(columns!==(innerWidth<320?2:3))bad.push('grid-columns');if(!inside(rect('.selection-footer')))bad.push('grid-footer-outside');const heading=rect('.selection-heading'),back=rect('.selection-back'),theme=rect('.selection-theme');if(back.right>heading.left+1||heading.right>theme.left+1)bad.push('grid-header-overlap')}const home=rect('.home');if(home&&home.width>641)bad.push('home-unbounded-width');const stage=rect('.stage');if(stage&&(!inside(stage)||stage.height<1))bad.push('stage-outside');const save=rect('.save-slot');if(save&&!inside(save))bad.push('save-outside');const tools=[...document.querySelectorAll('.toolbar wx-button')].filter(visible).map(e=>e.getBoundingClientRect());if(tools.some(r=>r.left<0||r.right>innerWidth+1))bad.push('toolbar-outside');const position=rect('.selected-navigation > span');if(position&&position.height>25)bad.push('file-position-wrapped');const zoom=rect('.zoom-value');if(zoom&&zoom.width<28)bad.push('zoom-label-squeezed');for(const cls of ['.theme-sheet','.preview-details-sheet','.export-panel']){const r=rect(cls);if(r&&!inside(r))bad.push(cls+'-outside')}const cancel=document.querySelector('.export-panel wx-button');if(cancel&&!inside(cancel.getBoundingClientRect())&&document.querySelector('.export-panel').scrollHeight<=document.querySelector('.export-panel').clientHeight)bad.push('cancel-unreachable');return {issues:bad,viewport:[innerWidth,innerHeight],cardWidth:cards[0]?.width,stage:stage?{width:stage.width,height:stage.height}:null,frameStyle:window.page.data.stageStyle}})())`});
    const actual=JSON.parse(inspected.result.value);
    writeFileSync(join(out,id+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    results.push({id,theme,scenario,...actual});
  }
  const report={environment:'DESKTOP_LAYOUT_WITH_NATIVE_BUTTON_DEFAULTS_NOT_WECHAT_RUNTIME',source,sourceHashes:Object.fromEntries(Object.entries(inputs).map(([key,value])=>[key,createHash('sha256').update(value).digest('hex')])),cases:results.length,failed:results.filter(r=>r.issues.length).length,results};
  writeFileSync(join(out,'results.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({output:out,cases:report.cases,failed:report.failed,failures:results.filter(r=>r.issues.length).map(({id,issues})=>({id,issues}))},null,2));
  if(report.failed)process.exitCode=1;
} finally {
  if(send&&socket?.readyState===WebSocket.OPEN)try{await send('Browser.close');}catch{}
  socket?.close();browser.kill();
}
