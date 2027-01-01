import {randomUUID} from 'node:crypto';
import {dbOne,dbQuery,type DbRow} from './database.js';
import {findVerifiedCommonsPhoto} from './verified-photo.js';
import {aiLimit,assessMedia,download,knownHost} from './sync-media.js';
import {enqueueImagesForReview,stageVerified} from './photo-queue.js';
import {findSourceCandidates,saveSourceSuggestions,sourceGroup} from './source-finder.js';
import {archiveLegacyCatalog} from '../../src/utils/contentArchive.js';
import {normalizedSubjectKey,AUTO_CONTENT_GATE_VERSION,evaluateContentTaxonomy,isSubjectExcluded} from '../../src/utils/contentQuality.js';
import {provincesData,type ProvinceId} from '../../src/data/provincesData.js';

const legacy=archiveLegacyCatalog().records;
const protectedIds=new Set(legacy.filter(r=>'image' in r.payload && r.payload.image).map(r=>r.id));
const hour=3600000;
const today=()=>new Date().toISOString();
const rights=/^(CC0(?: 1\.0)?|CC BY(?: [234]\.0)?|CC BY-SA(?: [234]\.0)?|PUBLIC DOMAIN)$/i;
const audit=async(actor:string,action:string,id:string,version:string,note:string)=>
  dbQuery('INSERT INTO travel_admin_audit VALUES(?,?,?,?,?,?,?)',
    [randomUUID(),actor,action,id,version,note.slice(0,450),today()]);

// Flag variants for people to compare. Never merge two records by spelling alone.
export function sameSubject(a:string,b:string,p:ProvinceId) {
  const key=(s:string)=>normalizedSubjectKey(s,p).replace(/^nem chua lai vung$/,'nem lai vung');
  const x=key(a),y=key(b);
  if(!x || !y) return false;
  if(x===y) return true;
  const [small,large]=x.length<y.length?[x,y]:[y,x];
  return small.split(' ').length>=3 && large.split(' ').length===small.split(' ').length+1 &&
    small.split(' ').every(word=>large.split(' ').includes(word));
}

export async function syncStatus() {
  const config=await dbOne('SELECT enabled,batch,interval_hours,next_at,expires,day,calls FROM travel_sync_control WHERE id=1');
  const recent=await dbQuery(`SELECT c.*,v.province_id,json_extract(v.payload_json,'$.name') name
    FROM travel_sync_checks c JOIN travel_content_versions v USING(version_id)
    ORDER BY checked DESC LIMIT 30`);
  const changes=await dbQuery(`SELECT m.version_id,m.created_at,i.province_id,json_extract(v.payload_json,'$.name') name
    FROM travel_sync_media m JOIN travel_content_items i ON i.current_version_id=m.version_id
    JOIN travel_content_versions v ON v.version_id=m.version_id
    WHERE NOT EXISTS(SELECT 1 FROM travel_content_quarantine WHERE content_id=i.content_id)
    ORDER BY m.created_at DESC LIMIT 50`);
  return {config:{...config,calls:config?.day===today().slice(0,10)?config.calls:0,limit:aiLimit()},
    recent:recent.rows,changes:changes.rows};
}

export async function undoSync(version:string,actor:string) {
  const m=await dbOne('SELECT content_id,previous_id FROM travel_sync_media WHERE version_id=?',[version]);
  if(!m) return false;
  const id=String(m.content_id);
  // Compare current version again at write time. Do not roll back over a later editor.
  const changed=m.previous_id
    ? await dbQuery(`UPDATE travel_content_items SET current_version_id=?,updated_at=?
        WHERE content_id=? AND current_version_id=? AND NOT EXISTS
        (SELECT 1 FROM travel_content_quarantine WHERE content_id=?) AND EXISTS
        (SELECT 1 FROM travel_content_versions WHERE version_id=? AND content_id=? AND reviewed_status='approved')`,
        [m.previous_id,today(),id,version,id,m.previous_id,id])
    : await dbQuery(`DELETE FROM travel_content_items WHERE content_id=? AND current_version_id=?
      AND NOT EXISTS(SELECT 1 FROM travel_content_quarantine WHERE content_id=?)`,[id,version,id]);
  if(!changed.changes) return false;
  await dbQuery("UPDATE travel_sync_checks SET result='reverted',retry=? WHERE version_id=?",
    [Number.MAX_SAFE_INTEGER,m.previous_id??version]);
  await dbQuery("UPDATE travel_content_versions SET reviewed_status='rejected' WHERE version_id=?",[version]);
  await audit(actor,'sync_undo',id,version,'Khôi phục phiên bản trước đồng bộ');
  return true;
}

async function publish(row:DbRow,payload:Record<string,unknown>,media:{mimeType:string;data:string},lease:string) {
  const id=String(row.content_id), previous=String(row.version_id);
  const fresh=row.reviewed_status==='pending';
  const key='sync_'+randomUUID().replace(/-/g,'');
  const timestamp=today();
  const next={...payload,image:'/api/content?media='+key,imageStatus:'verified'};
  delete (next as Record<string,unknown>).imageMissingReason;
  if(Object.keys(next).length>20) return 'review';
  await dbQuery(`INSERT INTO travel_sync_media VALUES(?,?,?,?,?,?,?)`,
    [key,id,fresh?null:previous,String(payload.image),media.mimeType,media.data,timestamp]);
  await dbQuery(`INSERT INTO travel_content_versions
    (version_id,content_id,province_id,section,payload_json,source_kind,source_ref,reviewed_status,checked_at,created_at)
    VALUES(?,?,?,?,?,'verified_external',?,'approved',?,?)`,
    [key,id,row.province_id,row.section,JSON.stringify(next),row.source_ref,timestamp,timestamp]);
  const guard=`NOT EXISTS(SELECT 1 FROM travel_content_quarantine WHERE content_id=?)
    AND EXISTS(SELECT 1 FROM travel_sync_control WHERE id=1 AND lease=? AND expires>?)`;
  const result=fresh
    ? await dbQuery(`INSERT OR IGNORE INTO travel_content_items(content_id,province_id,section,current_version_id,updated_at)
        SELECT content_id,province_id,section,?,? FROM travel_content_versions
        WHERE version_id=? AND reviewed_status='pending' AND ${guard}`,[key,timestamp,previous,id,lease,Date.now()])
    : await dbQuery(`UPDATE travel_content_items SET current_version_id=?,updated_at=?
        WHERE content_id=? AND current_version_id=? AND ${guard}`,[key,timestamp,id,previous,id,lease,Date.now()]);
  if(!result.changes) {
    await dbQuery("UPDATE travel_content_versions SET reviewed_status='rejected' WHERE version_id=?",[key]);
    await dbQuery('DELETE FROM travel_sync_media WHERE version_id=?',[key]);
    return 'conflict';
  }
  if(fresh) await dbQuery("UPDATE travel_content_versions SET reviewed_status='rejected' WHERE version_id=? AND reviewed_status='pending'",[previous]);
  await dbQuery("UPDATE travel_image_candidates SET state='rejected' WHERE content_id=? AND state='pending'",[id]);
  await audit('system','sync_publish',id,key,String(payload.name));
  return 'published';
}

async function lookupTitle(name:string,fetcher:typeof fetch) {
  // Fallback for hand-entered cards without QIDs. Redirects or ambiguous names require review.
  const query=new URLSearchParams({action:'query',format:'json',formatversion:'2',titles:name,
    prop:'pageprops|pageimages',piprop:'name'});
  const res=await fetcher('https://vi.wikipedia.org/w/api.php?'+query,{
    redirect:'error',headers:{'User-Agent':'VietnamTravel/1.0 (https://github.com/nguyencongthanh09102005-beep/vietnamtravel)'}});
  if(!res.ok)return null;
  const page=(await res.json()).query?.pages?.[0];
  if(!page || page.title!==name || page.pageprops?.disambiguation!==undefined ||
    !/^Q\d+$/.test(page.pageprops?.wikibase_item??'')) return null;
  return {wikidataId:page.pageprops.wikibase_item,articlePageimage:page.pageimage};
}

async function inspect(row:DbRow,fetcher:typeof fetch,lease:string) {
  const p=String(row.province_id) as ProvinceId;
  const id=String(row.content_id), section=row.section as 'places'|'cuisine';
  const data=JSON.parse(String(row.payload_json));
  const name=String(data.name??''), qid=String(data.wikidataId??'');
  const fresh=row.reviewed_status==='pending';
  if(!name || !Object.hasOwn(provincesData,p) || protectedIds.has(id)) return 'protected';
  if (fresh && legacy.some(l=>l.id===id)) return 'protected';
  if (fresh || String(row.version_id).startsWith('auto_')) {
    const proof=data.taxonomyEvidence;
    if(data.taxonomyGateVersion!==AUTO_CONTENT_GATE_VERSION || !Array.isArray(proof?.categories) ||
      typeof proof.wikidataDescription!=='string' || isSubjectExcluded(name,section,data.description) ||
      !evaluateContentTaxonomy({name,section,provinceId:p,description:data.detail??data.description,
        categoryTitles:proof.categories,wikidataDescription:proof.wikidataDescription}).approved) return 'review';
  }
  const legacyMatch=legacy.some(l=>l.provinceId===p && l.section===section && l.id!==id &&
      'name' in l.payload && sameSubject(l.payload.name,name,p));
  const peers=await dbQuery(`SELECT json_extract(v.payload_json,'$.name') name FROM travel_content_items i
    JOIN travel_content_versions v ON i.current_version_id=v.version_id
    WHERE i.content_id<>? AND i.province_id=? AND i.section=?`,[id,p,section]);
  const duplicate=legacyMatch || peers.rows.some(r=>sameSubject(String(r.name),name,p));
  if(fresh && duplicate) return 'duplicate';

  if(!fresh && data.image) {
    if(!knownHost(data.image) || !data.imageCreditUrl) return 'protected';
    const current=await download(data.image,fetcher);
    if(current) return 'healthy';
  }
  // A new text needs independent regional evidence in addition to the verified article.
  let evidence='';
  if(fresh) {
    const result=await findSourceCandidates({name,provinceId:p,section,fetcher,apiKey:''});
    await saveSourceSuggestions(id,p,section,result.suggestions);
    const second=result.suggestions.find(s=>sourceGroup(s.host)!=='wikimedia-group' && s.snippet.length>=40 &&
      s.url.length<=600 && s.url.startsWith('https://'));
    if(!second || data.taxonomyGateVersion!==AUTO_CONTENT_GATE_VERSION ||
      !data.taxonomyEvidence || !String(data.sourceUrl).startsWith('https://vi.wikipedia.org/wiki/')) return 'sources';
    data.sourceUrls=[data.sourceUrl,second.url];
    evidence=second.title+' '+second.snippet;
  }

  // Only the exact entity is eligible for automatic attachment.
  const linked=/^Q\d+$/.test(qid);
  const identity=linked?{wikidataId:qid,articleUrl:data.sourceUrl}:await lookupTitle(name,fetcher);
  const candidate=identity ? await findVerifiedCommonsPhoto({...identity,fetcher}) : null;
  if(candidate && rights.test(candidate.imageLicense) && (!data.image || fresh || data.image!==candidate.image)) {
    const denied=await dbOne(`SELECT 1 FROM travel_image_candidates
      WHERE content_id=? AND source_url=? AND state='rejected'`,[id,candidate.imageCreditUrl]);
    if(denied) return 'review';
    const media=await download(candidate.image,fetcher);
    if(media) {
      if(!linked || duplicate) {
        if(!fresh) await stageVerified(id,p,section,name,candidate);
        return duplicate?'duplicate':'review';
      }
      const verdict=await assessMedia(media,{name,province:provincesData[p].name,section,
        description:String(data.description).slice(0,850),detail:String(data.detail??"").slice(0,2400),evidence},fetcher);
      if(verdict==='match') return publish(row,{...data,...candidate},media,lease);
      if(!fresh) await stageVerified(id,p,section,name,candidate);
      if(verdict==='quota' || verdict==='unavailable') return verdict;
      return verdict==='disabled'?'disabled':'review';
    }
  }
  if(fresh) return 'review';
  if(duplicate) return 'duplicate';
  const queue=await enqueueImagesForReview({provinceId:p,contentId:id,maxItems:1,fetcher,includeOpenverse:true,
    brokenUrl:data.image||undefined});
  if(queue.errors.length && !queue.newImages) throw Error('PROVIDER_UNAVAILABLE');
  return queue.newImages || await dbOne("SELECT 1 FROM travel_image_candidates WHERE content_id=? AND state='pending'",[id])
    ? 'review':data.image?'broken':'missing';
}

export async function runSync(options:{manual?:boolean;province?:string;fetcher?:typeof fetch}={}) {
  const lease=randomUUID(),now=Date.now();
  const claimed=await dbQuery(`UPDATE travel_sync_control SET lease=?,expires=?
    WHERE id=1 AND expires<=? AND (?=1 OR (enabled=1 AND next_at<=?))`,
    [lease,now+120000,now,options.manual?1:0,now]);
  const stats={checked:0,updated:0,failed:0,review:0};
  if(!claimed.changes) return {...stats,state:'idle'};
  try {
    const config=await dbOne('SELECT batch,interval_hours FROM travel_sync_control WHERE id=1');
    const province=options.province||'';
    const rows=await dbQuery(`SELECT v.version_id,v.content_id,v.province_id,v.section,v.payload_json,v.source_ref,v.reviewed_status
      FROM travel_content_versions v
      LEFT JOIN travel_content_items i ON i.content_id=v.content_id
      LEFT JOIN travel_sync_checks c ON c.version_id=v.version_id
      WHERE v.section IN ('places','cuisine') AND (?='' OR v.province_id=?)
        AND NOT EXISTS(SELECT 1 FROM travel_content_quarantine q WHERE q.content_id=v.content_id)
        AND NOT EXISTS(SELECT 1 FROM travel_sync_media m JOIN travel_content_versions s ON s.version_id=m.version_id
          WHERE m.content_id=v.content_id AND m.previous_id IS NULL AND s.reviewed_status='rejected' AND i.content_id IS NULL)
        AND (c.version_id IS NULL OR (c.result<>'reverted' AND (c.retry<=? OR ?=1)))
        AND ((v.reviewed_status='approved' AND i.current_version_id=v.version_id AND
          (COALESCE(json_extract(v.payload_json,'$.image'),'')='' OR
            (json_extract(v.payload_json,'$.image') LIKE 'https://%' AND v.source_kind='verified_external')))
          OR (i.content_id IS NULL AND v.reviewed_status='pending' AND substr(v.version_id,1,8)='auto_v2_'
              AND json_extract(v.payload_json,'$.taxonomyGateVersion')=?))
      ORDER BY coalesce(c.checked,0),v.reviewed_status,
        length(coalesce(json_extract(v.payload_json,'$.image'),'')),v.version_id LIMIT ?`,
      [province,province,now,options.manual?1:0,AUTO_CONTENT_GATE_VERSION,Number(config?.batch??6)]);
    const deadline=now+24000;
    const fetcher:typeof fetch=(url,init)=>{
      const left=deadline-Date.now();
      if(left<=0) return Promise.reject(Error('BATCH_TIMEOUT'));
      const timeout=AbortSignal.timeout(Math.min(left,5500));
      return (options.fetcher??fetch)(url,{...init,signal:init?.signal?AbortSignal.any([init.signal,timeout]):timeout});
    };
    for(const row of rows.rows) {
      if(Date.now()>=deadline) break;
      let result:string,detail='';
      try {result=await inspect(row,fetcher,lease);}
      catch(error) {
        result='error';
        detail=error instanceof Error && /^(MEDIA_|PROVIDER_|BATCH_)/.test(error.message)?error.message:'SYNC_FAILED';
      }
      stats.checked++;
      if(result==='published') stats.updated++;
      else if(['error','unavailable','broken'].includes(result)) stats.failed++;
      else if(!['healthy','protected'].includes(result)) stats.review++;
      const delay=['error','unavailable','quota'].includes(result)?6:result==='healthy'?168:48;
      await dbQuery(`INSERT INTO travel_sync_checks VALUES(?,?,?,?,?)
        ON CONFLICT(version_id) DO UPDATE SET checked=excluded.checked,retry=excluded.retry,
          result=excluded.result,detail=excluded.detail WHERE result<>'reverted'`,
        [row.version_id,Date.now(),Date.now()+delay*hour,result,detail]);
    }
    await audit('system','sync_run','','',JSON.stringify(stats));
    if(!options.manual) await dbQuery('UPDATE travel_sync_control SET next_at=? WHERE lease=?',
      [Date.now()+Number(config?.interval_hours??24)*hour,lease]);
    return {...stats,state:'done'};
  } finally {
    await dbQuery('UPDATE travel_sync_control SET lease=NULL,expires=0 WHERE lease=?',[lease]);
  }
}
