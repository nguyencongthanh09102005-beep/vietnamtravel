import { provincesData, type ProvinceId } from '../data/provincesData.js';
import { HISTORICAL_PROVINCE_ALIASES } from '../data/historicalProvinceAliases.js';
import { normalizeSearchText } from './text.js';

export type Section = 'places' | 'cuisine';
export type Hit = { provinceId: ProvinceId; name: string; section?: Section };
const key = (s: string) => normalizeSearchText(s).replace(/[^a-z0-9]/g, '');
function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j] + 1, next[j-1] + 1, row[j-1] + Number(a[i-1] !== b[j-1])));
    }
    row = next;
  }
  return row[b.length];
}

export function rank(keyword: string, aliases: {alias:string; provinceId:ProvinceId}[], items: Hit[]) {
  const q = key(keyword);
  if (!q || q.length > 180) return [];
  const best = new Map<string, Hit & { score: number }>();
  const add = (hit: Hit, label: string, penalty = 0) => {
    if (!Object.hasOwn(provincesData, hit.provinceId)) return;
    const s = key(label);
    let score = s === q ? 0 : s.startsWith(q) ? 5 : s.includes(q) ? 10 : Infinity;
    if (!Number.isFinite(score) && q.length >= 4 && q.length <= 48 && Math.abs(s.length - q.length) <= 2) {
      const d = distance(q, s);
      if (d <= (q.length < 7 ? 1 : 2)) score = 20 + d;
    }
    if (!Number.isFinite(score)) return;
    const id = JSON.stringify([hit.provinceId, hit.section, hit.section && hit.name]);
    if ((best.get(id)?.score ?? Infinity) > score + penalty) best.set(id, { ...hit, score: score + penalty });
  };
  for (const id of Object.keys(provincesData) as ProvinceId[]) {
    const hit = {provinceId: id, name: provincesData[id].name};
    add(hit, hit.name);
    add(hit, id);
  }
  for (const {alias,provinceId} of [...aliases, ...Object.entries(HISTORICAL_PROVINCE_ALIASES)
    .map(([alias,provinceId]) => ({alias,provinceId}))]) {
    add({provinceId, name: alias}, alias, 1);
  }
  for (const item of items) add(item, item.name, 2);
  return [...best.values()].sort((a,b) => a.score - b.score || a.name.localeCompare(b.name,'vi')).slice(0,40);
}

export function readSelection(search: string) {
  const p = new URLSearchParams(search);
  const section = p.get('section');
  const name = p.get('item')?.slice(0,180);
  return (section === 'places' || section === 'cuisine') && name ? { section: section as Section, name } : null;
}
