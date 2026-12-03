// Local UI fixtures + desktop layout checks. No WeChat runtime/device PASS is implied.
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { parseArgs } from 'node:util';
import { transformSync, buildSync } from 'esbuild';
import { SaxesParser } from 'saxes';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { source: { type: 'string', default: root }, out: { type: 'string' }, scenario: { type: 'string' }, thumbnail: { type: 'string' }, viewport: { type: 'string' } } });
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
const testStyle = 'html,body{margin:0;padding:0;font-family:Arial,"Microsoft YaHei",sans-serif}*{animation:none!important;transition:none!important}.selection-scroll,.preview-notes,.preview-content,.stage-message-scroll{overflow-y:auto}.selected-filters{overflow-x:auto}img[mode="aspectFit"]{display:block;object-fit:contain}';
let viewports = [[320,568],[375,667],[390,844],[430,932],[768,1024],[1024,768],[1024,1366],[1440,900],[240,568],[650,480],[1440,400]];
if (values.viewport) {
  if (!/^\d{2,4}x\d{2,4}$/.test(values.viewport)) throw new Error('Viewport must be WIDTHxHEIGHT.');
  const size = values.viewport.split('x').map(Number);
  if (size.some(n => n < 120 || n > 4096)) throw new Error('Viewport dimensions must be between 120 and 4096 CSS px.');
  viewports = [size];
}
const scenarios = ['home','grid','search','filter','preview-landscape','preview-portrait','tools','details','loading','error','export','theme','delete'];
scenarios.push('share', 'preview-svg');
if (values.scenario && !scenarios.includes(values.scenario)) throw new Error('Unknown UI scenario.');
const items = Array.from({ length: 9 }, (_, index) => ({ id: 'fixture-' + index, name: ['很长的文件名用于布局检查', '景色', '封面'][index % 3].repeat(8) + ['.psd','.arw','.tif'][index % 3], path: '/layout-fixture/' + index, size: 1024,
  category: ['PSD / PSB','RAW','TIFF'][index % 3], formatLabel: ['PSD','RAW','TIFF'][index % 3], thumbnailPath: '', status: '待预览', source: 'chat-all' }));
let thumbnailFixture;
if (values.thumbnail) {
  const bytes = readFileSync(resolve(values.thumbnail));
  if (bytes.length > 512 * 1024) throw new Error('Supplied JPEG exceeds the 512 KiB thumbnail fixture budget.');
  // Reuse the existing bounded marker checker rather than adding another image decoder.
  const compiled = buildSync({ entryPoints: [join(root,'src/core/photoshop-thumbnail.ts')], bundle: true, platform: 'node', format: 'cjs', write: false });
  const module = { exports: {} };
  runInNewContext(compiled.outputFiles[0].text, { module, exports: module.exports });
  const size = module.exports.checkJpegHeader(bytes);
  if (Math.max(size.width,size.height) > 1024 || size.width * size.height > 262144) throw new Error('Supplied JPEG exceeds the thumbnail pixel budget.');
  items[0].thumbnailPath = 'data:image/jpeg;base64,' + bytes.toString('base64');
  thumbnailFixture = { source: 'SUPPLIED_LOCAL_JPEG', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, ...size,
    otherCards: 'SYNTHETIC_METADATA_PLACEHOLDERS', nativeImageComponent: 'NOT_RUN' };
}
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
  if (scenario === 'share') Object.assign(data, { busy: true, busyText: '正在打开图片分享…', previewToolsOpen: false, exportMode: '' });
  if (scenario === 'preview-svg') Object.assign(data, { format: 'SVG', canPlaySvg: true, svgPlaying: true,
    canNative: false, rawAutoAvailable: false, canRawPixels: false, canViewRawJpeg: false,
    importantWarnings: ['动态 SVG 的 PNG 保存为第一帧。'] });
  return data;
}
// Check missing internal layout contracts without emulating native permissions or image decoding.
function inspectResponsive() {
  const issues = [], metrics = {}, box = element => element.getBoundingClientRect();
  const visible = element => element && box(element).width > 0 && box(element).height > 0;
  const intersects = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const checkSiblings = (selector, label) => {
    const elements = [...document.querySelectorAll(selector)].filter(visible);
    for (let i = 0; i < elements.length; i++) for (let j = i + 1; j < elements.length; j++) {
      if (intersects(box(elements[i]), box(elements[j]))) issues.push(label);
    }
  };
  const home = document.querySelector('.home');
  if (home) {
    const descriptions = [...home.querySelectorAll('.format-description')];
    metrics.clippedFormatDescriptions = descriptions.filter(e => e.scrollWidth > e.clientWidth + 1).length;
    if (metrics.clippedFormatDescriptions) issues.push('format-description-clipped');
    const card = box(home.querySelector('.formats')), bounds = box(home);
    if (card.left < bounds.left - 1 || card.right > bounds.right + 1) issues.push('home-formats-overflow');
    const feedback = home.querySelector('.feedback-button');
    metrics.feedbackPresent = !!visible(feedback);
    if (!metrics.feedbackPresent || box(feedback).bottom + scrollY > document.scrollingElement.scrollHeight + 1) issues.push('home-feedback-unreachable');
  }
  const grid = document.querySelector('.selection-page');
  if (grid) {
    const scroll = document.querySelector('.selection-scroll');
    metrics.gridViewportHeight = box(scroll).height;
    if (metrics.gridViewportHeight <= 0) issues.push('grid-has-no-scroll-area');
    for (const cell of grid.querySelectorAll('.selection-cell')) {
      const name = cell.querySelector('.selected-name'), style = getComputedStyle(name), bounds = box(cell), label = box(name);
      if (label.left < bounds.left - 1 || label.right > bounds.right + 1 || label.height > 27
        || style.whiteSpace !== 'nowrap' || style.textOverflow !== 'ellipsis') issues.push('grid-filename-overlap');
      const thumbnail = cell.querySelector('.selection-thumbnail');
      if (thumbnail) {
        const a = box(thumbnail), b = box(cell.querySelector('.selection-card'));
        if (Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1
          || getComputedStyle(thumbnail).objectFit !== 'contain') issues.push('grid-thumbnail-not-contained');
      }
    }
    checkSiblings('.selection-controls > wx-button,.selection-controls > span', 'grid-controls-overlap');
    checkSiblings('.selection-add > wx-button', 'grid-add-controls-overlap');
    const input = grid.querySelector('.selected-search');
    if (input && (box(input).bottom > box(scroll).top + 1 || box(input).top < 0)) issues.push('grid-search-overlap');
  }
  const stage = document.querySelector('.stage');
  if (stage && window.page.data.previewPath) {
    const bounds = box(stage), toolbar = box(document.querySelector('.toolbar'));
    const { layoutWidth: width, layoutHeight: height } = window.page.data;
    metrics.preview = { width: bounds.width, height: bounds.height, ratio: bounds.width / bounds.height,
      expectedRatio: width / height, toolbarTop: toolbar.top };
    if (![bounds.width, bounds.height, width, height].every(n => Number.isFinite(n) && n > 0)
      || Math.abs(bounds.width / bounds.height - width / height) > .01) issues.push('preview-invalid-aspect-ratio');
    if (bounds.bottom > toolbar.top + 1) issues.push('preview-toolbar-overlap');
    const save = document.querySelector('.save-slot');
    if (save && (box(save).top < toolbar.bottom - 1 || box(save).bottom > innerHeight + 1)) issues.push('preview-save-overlap');
    const playback = document.querySelector('.svg-playback-controls');
    if (playback && (box(playback).top < bounds.bottom - 1 || box(playback).bottom > toolbar.top + 1)) issues.push('svg-playback-overlap');
    checkSiblings('.toolbar > .fit-button,.toolbar > .zoom-controls,.toolbar > .preview-tools-anchor', 'preview-controls-overlap');
    checkSiblings('.preview-tools > wx-button', 'preview-tools-overlap');
    const menu = document.querySelector('.preview-tools');
    if (visible(menu) && (box(menu).top < 0 || box(menu).right > innerWidth + 1 || box(menu).bottom > innerHeight + 1)) issues.push('preview-tools-outside');
  }
  const close = document.querySelector('.details-close');
  if (visible(close)) {
    const bounds = box(close), header = box(document.querySelector('.preview-details-header'));
    metrics.detailsClose = { width: bounds.width, height: bounds.height, rightOffset: header.right - bounds.right };
    if (Math.abs(bounds.width - 44) > 1 || Math.abs(bounds.height - 44) > 1
      || Math.abs(header.right - bounds.right) > 1) issues.push('details-close-size-or-position');
    checkSiblings('.preview-details-header > span,.preview-details-header > wx-button', 'details-header-overlap');
  }
  return { issues: [...new Set(issues)], metrics };
}
function inspectHome() {
  const home = document.querySelector('.home');
  if (!home) return { issues: [], metrics: null };
  const issues = [], bounds = home.getBoundingClientRect(), style = getComputedStyle(home);
  const contentWidth = bounds.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const buttons = [...home.querySelectorAll('.choose,.choose-hint')];
  const buttonMetrics = buttons.map(element => {
    const box = element.getBoundingClientRect(), css = getComputedStyle(element), range = document.createRange();
    range.selectNodeContents(element); const text = range.getBoundingClientRect();
    const lineHeight = parseFloat(css.lineHeight);
    return { width: box.width, height: box.height, centerX: box.left + box.width / 2,
      centerOffset: box.left + box.width / 2 - (bounds.left + bounds.width / 2), viewportRatio: box.width / innerWidth, contentRatio: box.width / contentWidth,
      textHeight: text.height, lineHeight, textWrapped: Number.isFinite(lineHeight) && text.height > lineHeight + 2,
      textClipped: text.left < box.left + parseFloat(css.paddingLeft) - 1 || text.right > box.right - parseFloat(css.paddingRight) + 1 || element.scrollWidth > element.clientWidth + 1 };
  });
  if (buttonMetrics.length !== 2) issues.push('home-selection-buttons-missing');
  if (buttonMetrics.length === 2 && Math.abs(buttonMetrics[0].width-buttonMetrics[1].width)>1) issues.push('home-buttons-different-width');
  if (buttonMetrics.length === 2 && Math.abs(buttonMetrics[0].height-buttonMetrics[1].height)>1) issues.push('home-buttons-different-height');
  if (buttonMetrics.some(button=>Math.abs(button.centerX-(bounds.left+bounds.width/2))>1)) issues.push('home-buttons-not-centered');
  if (innerWidth >= 320 && buttonMetrics.some(button=>button.width>221 || button.contentRatio>=.9)) issues.push('home-buttons-too-wide');
  if (innerWidth >= 320 && buttonMetrics.some(button=>button.width<189)) issues.push('home-buttons-too-narrow');
  if (buttonMetrics.some(button=>button.height<44 || button.height>48)) issues.push('home-buttons-height-outside-contract');
  if (buttonMetrics.some(button=>button.textWrapped||button.textClipped)) issues.push('home-button-text-wrapped-or-clipped');
  const formatCard = home.querySelector('.formats'), shadow = formatCard ? getComputedStyle(formatCard).boxShadow : 'none';
  if (shadow === 'none') issues.push('home-formats-shadow-missing');
  const box = selector => home.querySelector(selector)?.getBoundingClientRect();
  const icon = box('.brand-icon'), title = box('.title'), subtitle = box('.subtitle'), wordmark = box('.wordmark'), github = box('.github-entry'), theme = box('.theme-trigger'), topbar = box('.home-topbar');
  const titleStyle = home.querySelector('.title') ? getComputedStyle(home.querySelector('.title')) : null;
  if (!icon || Math.abs(icon.width-43)>1 || Math.abs(icon.height-50)>1) issues.push('home-brand-icon-size-changed');
  if (!titleStyle || Math.abs(parseFloat(titleStyle.fontSize)-32)>.1 || Number(titleStyle.fontWeight)!==650) issues.push('home-brand-title-style-changed');
  if (!topbar || !icon || !title || !subtitle || icon.top<topbar.bottom-1 || title.top<icon.bottom-1 || subtitle.top<title.bottom-1) issues.push('home-brand-order-changed');
  if (!wordmark || !github || !theme || Math.abs(github.left-wordmark.left)>1 || github.top<wordmark.bottom-1 || github.right>theme.left+1) issues.push('home-github-theme-position-changed');
  const formatsBounds = formatCard?.getBoundingClientRect();
  return { issues, metrics: { contentWidth, contentHeight: bounds.height, buttons: buttonMetrics, formatsShadow: shadow,
    formats: formatsBounds ? { top: formatsBounds.top, bottom: formatsBounds.bottom, height: formatsBounds.height } : null,
    brandIcon: icon ? { left: icon.left, top: icon.top, width: icon.width, height: icon.height } : null,
    title: titleStyle ? { fontSize: parseFloat(titleStyle.fontSize), fontWeight: Number(titleStyle.fontWeight), top: title.top } : null,
    github: github ? { left: github.left, top: github.top } : null, theme: theme ? { left: theme.left, top: theme.top } : null } };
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
    // fitPreviewFrame is deferred through native-style nextTick; don't measure its initial elastic placeholder.
    await send('Runtime.evaluate',{awaitPromise:true,expression:`new Promise(resolve=>{const until=Date.now()+1500;const ready=()=>{if(!window.page?.data.previewPath||window.page.data.stageStyle||Date.now()>=until)resolve();else setTimeout(ready,20)};ready()})`});
    const inspection = `JSON.stringify((()=>{const bad=[];const rect=s=>document.querySelector(s)?.getBoundingClientRect();const inside=(r)=>r&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1;const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;const scroll=document.querySelector('.selection-scroll');if(document.documentElement.scrollWidth>innerWidth+1)bad.push('page-horizontal-overflow');if(scroll&&scroll.scrollWidth>scroll.clientWidth+1)bad.push('grid-horizontal-overflow');const cards=[...document.querySelectorAll('.selection-card')].map(e=>e.getBoundingClientRect());if(cards.length){if(cards.some(r=>Math.abs(r.width-r.height)>1||r.width>211))bad.push('grid-card-size');const columns=new Set(cards.map(r=>Math.round(r.left))).size;if(columns!==(innerWidth<320?2:3))bad.push('grid-columns');if(!inside(rect('.selection-footer')))bad.push('grid-footer-outside');const heading=rect('.selection-heading'),back=rect('.selection-back'),theme=rect('.selection-theme');if(back.right>heading.left+1||heading.right>theme.left+1)bad.push('grid-header-overlap')}const home=rect('.home');if(home&&home.width>641)bad.push('home-unbounded-width');const stage=rect('.stage');if(stage&&(!inside(stage)||stage.height<1))bad.push('stage-outside');const save=rect('.save-slot');if(save&&!inside(save))bad.push('save-outside');const tools=[...document.querySelectorAll('.toolbar wx-button')].filter(visible).map(e=>e.getBoundingClientRect());if(tools.some(r=>r.left<0||r.right>innerWidth+1))bad.push('toolbar-outside');const position=rect('.selected-navigation > span');if(position&&position.height>25)bad.push('file-position-wrapped');const zoom=rect('.zoom-value');if(zoom&&zoom.width<28)bad.push('zoom-label-squeezed');for(const cls of ['.theme-sheet','.preview-details-sheet','.export-panel']){const r=rect(cls);if(r&&!inside(r))bad.push(cls+'-outside')}const cancel=document.querySelector('.export-panel wx-button');if(cancel&&!inside(cancel.getBoundingClientRect())&&document.querySelector('.export-panel').scrollHeight<=document.querySelector('.export-panel').clientHeight)bad.push('cancel-unreachable');const homeCheck=(${inspectHome.toString()})();bad.push(...homeCheck.issues);const responsive=(${inspectResponsive.toString()})();bad.push(...responsive.issues);const thumbnailMetrics=[...document.querySelectorAll('img.selection-thumbnail')].map(e=>({width:e.naturalWidth,height:e.naturalHeight,loaded:e.complete&&e.naturalWidth>0}));if(thumbnailMetrics.some(e=>!e.loaded||Math.max(e.width,e.height)>1024||e.width*e.height>262144))bad.push('supplied-thumbnail-invalid');const sharing=window.page.data.busyText==='正在打开图片分享…';const shareMetrics=sharing?{busyText:window.page.data.busyText,busy:window.page.data.busy,saveDisabled:!!document.querySelector('.save-button[disabled]'),statusVisible:[...document.querySelectorAll('.detail-loading')].some(e=>e.textContent.includes(window.page.data.busyText)),nativeShareMenu:'NOT_RUN'}:null;if(shareMetrics&&(!shareMetrics.saveDisabled||!shareMetrics.statusVisible))bad.push('share-state-feedback-missing');return {issues:bad,homeMetrics:homeCheck.metrics,responsiveMetrics:responsive.metrics,shareMetrics,thumbnailMetrics,viewport:[innerWidth,innerHeight],cardWidth:cards[0]?.width,stage:stage?{width:stage.width,height:stage.height}:null,frameStyle:window.page.data.stageStyle}})())`;
    const inspected=await send('Runtime.evaluate',{returnByValue:true,expression:inspection});
    const actual=JSON.parse(inspected.result.value);
    writeFileSync(join(out,id+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
    results.push({id,theme,scenario,...actual});
    // Exercise the existing onResize path in the same Page, without opening or parsing another file.
    const resizeTargets = { '390x844': [844,390], '768x1024': [1024,768], '1024x768': [768,1024], '1440x900': [650,480] };
    const targetSize = resizeTargets[width+'x'+height];
    if (targetSize && ['preview-landscape','export'].includes(scenario)) {
      const [targetWidth,targetHeight] = targetSize;
      await send('Runtime.evaluate',{expression:`window.resizeSnapshot={previewPath:page.data.previewPath,exportMode:page.data.exportMode,activePosition:page.data.activePosition,jobId:page.jobId}`});
      await send('Emulation.setDeviceMetricsOverride',{width:targetWidth,height:targetHeight,deviceScaleFactor:1,mobile:false});
      await send('Runtime.evaluate',{awaitPromise:true,expression:`new Promise(resolve=>{page.onResize();requestAnimationFrame(()=>requestAnimationFrame(resolve))})`});
      const resized=JSON.parse((await send('Runtime.evaluate',{returnByValue:true,expression:inspection})).result.value);
      const preserved=(await send('Runtime.evaluate',{returnByValue:true,expression:`Object.entries(resizeSnapshot).every(([key,value])=>(key==='jobId'?page.jobId:page.data[key])===value)`})).result.value;
      if (!preserved) resized.issues.push('resize-changed-file-or-export');
      const resizeId=id+'-resize-'+targetWidth+'x'+targetHeight;
      writeFileSync(join(out,resizeId+'.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
      results.push({id:resizeId,theme,scenario:'resize-'+scenario,resizedFrom:[width,height],fileAndExportPreserved:preserved,...resized});
    }
  }
  const report={environment:'DESKTOP_LAYOUT_WITH_NATIVE_BUTTON_DEFAULTS_NOT_WECHAT_RUNTIME',source,thumbnailFixture,sourceHashes:Object.fromEntries(Object.entries(inputs).map(([key,value])=>[key,createHash('sha256').update(value).digest('hex')])),cases:results.length,failed:results.filter(r=>r.issues.length).length,results};
  writeFileSync(join(out,'results.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({output:out,cases:report.cases,failed:report.failed,failures:results.filter(r=>r.issues.length).map(({id,issues})=>({id,issues}))},null,2));
  if(report.failed)process.exitCode=1;
} finally {
  if(send&&socket?.readyState===WebSocket.OPEN)try{await send('Browser.close');}catch{}
  socket?.close();browser.kill();
}
