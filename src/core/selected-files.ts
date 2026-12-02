import { RAW_EXTENSIONS } from './files';
import type { ChosenFile } from '../platform/wechat';

export const MAX_SELECTED_ITEMS = 9;
export const FILE_CATEGORIES = ['全部', 'PSD / PSB', 'RAW', 'TIFF', 'AI', 'SVG', '图片', '其他'] as const;
export type SelectedStatus = '待预览' | '正在打开' | '已成功预览' | '打开失败';
export interface SelectedItem extends ChosenFile {
  id: string;
  category: string;
  status: SelectedStatus;
  error?: string;
}

/** Display hints only. A confirmed parser result takes precedence over the name. */
export function categoryFor(file: ChosenFile, actualFormat?: string): string {
  const format = actualFormat?.toUpperCase();
  if (!format && file.source === 'album') return '图片';
  const kind = format || (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toUpperCase();
  if (kind === 'PSD' || kind === 'PSB') return 'PSD / PSB';
  if (kind === 'RAW' || (!format && RAW_EXTENSIONS.some(extension => extension.toUpperCase() === kind))) return 'RAW';
  if (kind === 'TIF' || kind === 'TIFF') return 'TIFF';
  if (kind === 'AI' || kind === 'SVG') return kind;
  if (['JPEG', 'JPG', 'PNG'].includes(kind)) return '图片';
  return '其他';
}

export function appendSelected(items: readonly SelectedItem[], files: readonly ChosenFile[], nextId: () => string): {
  items: SelectedItem[]; overflow: number;
} {
  const admitted = files.slice(0, Math.max(0, MAX_SELECTED_ITEMS - items.length));
  return {
    items: [...items, ...admitted.map(file => ({ ...file, id: nextId(), category: categoryFor(file), status: '待预览' as const }))],
    overflow: files.length - admitted.length,
  };
}

export function filterSelected(items: readonly SelectedItem[], category: string, query: string): SelectedItem[] {
  const search = query.trim().toLowerCase();
  return items.filter(item => (category === '全部' || item.category === category)
    && (!search || item.name.toLowerCase().includes(search)));
}
