import {serveMedia} from '../../api/_lib/sync-media.js';
import { dbQuery, json } from '../../api/_lib/auth.js';
import { provinceDetailsCatalog, type ProvinceDetailsCatalogItem } from '../../src/data/provinceDetailsData.js';
import { provincesData, type ProvinceId } from '../../src/data/provincesData.js';
import { archiveLegacyCatalog, type CatalogSection } from '../../src/utils/contentArchive.js';
import { AUTO_CONTENT_GATE_VERSION, evaluateContentTaxonomy, isSubjectExcluded, normalizedSubjectKey } from '../../src/utils/contentQuality.js';

const legacyRows = archiveLegacyCatalog().records;
const legacyById = new Map(legacyRows.map(row => [row.id, row]));

function validImage(value: unknown): value is string {
  return typeof value === 'string' && value.length < 1600 &&
    (value.startsWith('/') && !value.startsWith('//') || /^https:\/\//.test(value));
}
function validItem(value: unknown): value is { name: string; description: string; image: string; [key: string]: unknown } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const x = value as Record<string, unknown>;
  return typeof x.name === 'string' && x.name.trim().length > 1 && x.name.length <= 180
    && typeof x.description === 'string' && x.description.trim().length > 0 && x.description.length <= 5000
    && (validImage(x.image) || (x.image === '' && ((typeof x.wikidataId === 'string' && /^Q\d+$/.test(x.wikidataId) && typeof x.sourceUrl === 'string' && x.sourceUrl.startsWith('https://vi.wikipedia.org/wiki/')) || (Array.isArray(x.sourceUrls) && x.sourceUrls.length >= 2 && x.sourceUrls.every(url => typeof url === 'string' && url.startsWith('https://')))))) && Object.keys(x).length <= 20;
}
function validHistory(value: unknown): value is { year: string; event: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const x = value as Record<string, unknown>;
  return typeof x.year === 'string' && x.year.length > 0 && x.year.length <= 80
    && typeof x.event === 'string' && x.event.length > 0 && x.event.length <= 2000;
}
function safeJson(value: unknown) {
  try { return JSON.parse(String(value)) as unknown; } catch { return null; }
}
function safeOverview(value: unknown): value is {
  title: string; banner: string;
  overview: ProvinceDetailsCatalogItem['data']['overview'];
  administrativeSource?: ProvinceDetailsCatalogItem['administrativeSource'];
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const x = value as Record<string, unknown>;
  const overview = x.overview as Record<string, unknown> | null;
  return typeof x.title === 'string' && x.title.trim().length > 0 && x.title.length <= 120
    && validImage(x.banner) && Boolean(overview) && typeof overview?.description === 'string'
    && overview.description.length <= 8000 && Array.isArray(overview.stats)
    && overview.stats.length <= 12 && overview.stats.every((stat: unknown) =>
      !!stat && typeof stat === 'object' && typeof (stat as { label?: unknown }).label === 'string'
      && typeof (stat as { value?: unknown }).value === 'string');
}

export function mergeVerifiedContent(
  provinceId: ProvinceId,
  entries: Array<Record<string, unknown>>,
  quarantined: ReadonlySet<string> = new Set(),
  canonical = false,
): ProvinceDetailsCatalogItem {
  const base = provinceDetailsCatalog[provinceId];
  // A fresh copy avoids mutating the data authored by the original developer.
  const result: ProvinceDetailsCatalogItem = structuredClone(base);
  // Mask archived items in the original TypeScript catalog too.
  const original = legacyRows.filter(row=>row.provinceId===provinceId);
  result.data.places = (canonical ? [] : result.data.places).filter((_v,index)=>
    !original.some(row=>row.section==='places'&&row.position===index&&quarantined.has(row.id)));
  result.data.cuisine = (canonical ? [] : result.data.cuisine).filter((_v,index)=>
    !original.some(row=>row.section==='cuisine'&&row.position===index&&quarantined.has(row.id)));
  const places = new Set(result.data.places.map(x=>normalizedSubjectKey(x.name,provinceId)));
  const cuisine = new Set(result.data.cuisine.map(x=>normalizedSubjectKey(x.name,provinceId)));
  for (const row of entries) {
    const section = row.section as CatalogSection;
    if (!['overview', 'history', 'places', 'cuisine'].includes(section)) continue;
    const contentId = String(row.content_id);
    if (quarantined.has(contentId)) continue;
    const old = legacyById.get(contentId);
    if (old && (old.provinceId !== provinceId || old.section !== section)) continue;
    const value = safeJson(row.payload_json);
    const versionId = String(row.version_id ?? '');
    if (versionId.startsWith('auto_')) {
      // FAIL CLOSED: all automated versions made by the old keyword-only
      // classifier are immediately invisible even if still in local SQLite.
      if (!versionId.startsWith('auto_v2_')) continue;
      const autoPayload = value && typeof value === 'object'
        ? value as Record<string,unknown> : {};
      if (autoPayload.taxonomyGateVersion !== AUTO_CONTENT_GATE_VERSION ||
          typeof autoPayload.name !== 'string' ||
          isSubjectExcluded(autoPayload.name,section === 'cuisine' ? 'cuisine' : 'places',
            String(autoPayload.description ?? ''))) continue;
      // Recheck older auto-approved cuisine records with the CURRENT regional
      // evidence rule on every public read. Do not mutate historic versions;
      // generic worldwide dishes with only an incidental province mention
      // become review-only rather than appearing as regional specialties.
      if (section === 'cuisine') {
        const evidence = autoPayload.taxonomyEvidence;
        const taxonomy = evidence && typeof evidence === 'object' && !Array.isArray(evidence)
          ? evidence as Record<string, unknown> : {};
        if (!Array.isArray(taxonomy.categories) ||
          !taxonomy.categories.every(item => typeof item === 'string') ||
          typeof taxonomy.wikidataDescription !== 'string' ||
          !evaluateContentTaxonomy({
            name: autoPayload.name,
            description: String(autoPayload.detail ?? autoPayload.description ?? ''),
            categoryTitles: taxonomy.categories,
            wikidataDescription: taxonomy.wikidataDescription,
            section: 'cuisine', provinceId,
          }).approved) continue;
      }
    }
    if (section === 'overview' && safeOverview(value)) {
      result.title = value.title;
      result.banner = value.banner;
      result.data.overview = value.overview;
      if (value.administrativeSource) result.administrativeSource = value.administrativeSource;
    } else if (section === 'history' && validHistory(value)) {
      if (old) result.data.history[old.position] = value;
      else if (!result.data.history.some(x => x.year === value.year && x.event === value.event)) result.data.history.push(value);
    } else if (section === 'places' && validItem(value)) {
      const key=normalizedSubjectKey(value.name,provinceId);
      if (old) {
        const at = result.data.places.findIndex(item=>normalizedSubjectKey(item.name,provinceId)===normalizedSubjectKey((old.payload as {name:string}).name,provinceId));
        if (at>=0) result.data.places[at] = value;
        else result.data.places.push(value);
        places.add(key);
      } else if (!places.has(key)) {
        result.data.places.push(value);
        places.add(key);
      }
    } else if (section === 'cuisine' && validItem(value)) {
      const key=normalizedSubjectKey(value.name,provinceId);
      if (old) {
        const at = result.data.cuisine.findIndex(item=>normalizedSubjectKey(item.name,provinceId)===normalizedSubjectKey((old.payload as {name:string}).name,provinceId));
        if (at>=0) result.data.cuisine[at] = value;
        else result.data.cuisine.push(value);
        cuisine.add(key);
      } else if (!cuisine.has(key)) {
        result.data.cuisine.push(value);
        cuisine.add(key);
      }
    }
  }
  return result;
}

// Same moderation gate and per-province limit as the detail page. Only expose names.
async function searchIndex() {
  const rows = await dbQuery(`SELECT * FROM (
    SELECT i.province_id,i.content_id,i.section,v.version_id,v.payload_json,
      row_number() OVER (PARTITION BY i.province_id ORDER BY i.content_id) AS pos
    FROM travel_content_items i JOIN travel_content_versions v ON v.version_id=i.current_version_id
    WHERE v.reviewed_status='approved' AND v.province_id=i.province_id
      AND v.section=i.section AND v.content_id=i.content_id
    ) WHERE pos<=200 ORDER BY province_id,pos`, []);
  const removed = await dbQuery('SELECT province_id,content_id FROM travel_content_quarantine', []);
  const items = (Object.keys(provincesData) as ProvinceId[]).flatMap(provinceId => {
    const blocked = new Set(removed.rows.filter(r => r.province_id === provinceId).map(r => String(r.content_id)));
    const { data } = mergeVerifiedContent(provinceId, rows.rows.filter(r => r.province_id === provinceId),
      blocked, process.env.CONTENT_DB_CANONICAL === '1');
    return (['places','cuisine'] as const).flatMap(section =>
      data[section].map(({name}) => ({provinceId, section, name})));
  });
  return Response.json({items}, {headers:{'Cache-Control':'no-store'}});
}

export default {
  async fetch(request: Request) {
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    const media=new URL(request.url).searchParams.get('media');
    if(media!==null) return serveMedia(media);
    if (new URL(request.url).searchParams.get('view') === 'index') {
      try { return await searchIndex(); }
      catch { return json({error:'Không tải được danh mục.'},503); }
    }
    const provinceId = new URL(request.url).searchParams.get('provinceId') ?? '';
    if (!Object.prototype.hasOwnProperty.call(provincesData, provinceId)) {
      return json({ error: 'Tỉnh thành không hợp lệ.' }, 400);
    }
    try {
      const rows = await dbQuery(
        `SELECT i.content_id,i.section,v.version_id,v.payload_json FROM travel_content_items i
        JOIN travel_content_versions v ON v.version_id=i.current_version_id
        WHERE i.province_id=? AND v.reviewed_status='approved' AND v.province_id=i.province_id
          AND v.section=i.section AND v.content_id=i.content_id
        ORDER BY i.content_id LIMIT 200`,
        [provinceId],
      );
      const trustedRows = rows.rows.filter(row => !String(row.version_id).startsWith('auto_') ||
        (String(row.version_id).startsWith('auto_v2_') &&
          (() => { try { return (JSON.parse(String(row.payload_json)) as {taxonomyGateVersion?:number}).taxonomyGateVersion === AUTO_CONTENT_GATE_VERSION; }
            catch { return false; } })()));
      const removed = await dbQuery('SELECT content_id FROM travel_content_quarantine WHERE province_id=?',[provinceId]);
      const data = mergeVerifiedContent(provinceId as ProvinceId, trustedRows,
        new Set(removed.rows.map(row=>String(row.content_id))),
        process.env.CONTENT_DB_CANONICAL==='1');
      const response = json({ provinceId, data, source: trustedRows.length ? 'approved_database' : 'legacy_fallback' });
      // Moderated removals must not linger in browser/CDN stale caches.
      response.headers.set('Cache-Control', 'no-store');
      return response;
    } catch (error) {
      console.warn('[content] database unavailable, using original catalog', error);
      // Fail closed on database outage: archived items cannot reappear.
      const base = structuredClone(provinceDetailsCatalog[provinceId as ProvinceId]);
      base.data.places = [];
      base.data.cuisine = [];
      const response = json({ provinceId, data: base, source: 'database_unavailable' });
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
  },
};
