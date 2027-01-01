import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
process.env.LOCAL_DB_PATH=join(mkdtempSync(join(tmpdir(),'vt-media-')),'test.sqlite');
process.env.NODE_ENV='test';
for(const key of ['VERCEL','TURSO_DATABASE_URL','TURSO_AUTH_TOKEN','FLICKR_API_KEY'])delete process.env[key];
process.env.GEMINI_API_KEY='test-only';
process.env.CATALOG_AI_DAILY_LIMIT='4';
const {dbQuery,dbOne,closeLocalDatabase}=await import('../.api-test-dist/api/_lib/database.js');
const {runSync,syncStatus,sameSubject,undoSync}=await import('../.api-test-dist/api/_lib/catalog-sync.js');
const {download,serveMedia,assessMedia}=await import('../.api-test-dist/api/_lib/sync-media.js');
const {enqueueImagesForReview}=await import('../.api-test-dist/api/_lib/photo-queue.js');
const {default:content}=await import('../.api-test-dist/server/api/content.js');
after(closeLocalDatabase);
const id='Dong Thap';
const image='https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/Rice.jpg/500px-Rice.jpg?utm_source=commons.wikimedia.org';
const article='https://vi.wikipedia.org/wiki/Test';
const file='https://commons.wikimedia.org/wiki/File:Rice.jpg';
const now=new Date().toISOString();
async function add(cid,name,extra={},province=id){
  const payload={name,description:'Đặc sản thử nghiệm tại Đồng Tháp',wikidataId:'Q123',sourceUrl:article,
    image:'',imageStatus:'pending',...extra};
  await dbQuery("INSERT INTO travel_content_versions VALUES(?,?,?,'cuisine',?,'verified_external',?,'approved',?,?)",
    ['version_'+cid,cid,province,JSON.stringify(payload),article,now,now]);
  await dbQuery("INSERT INTO travel_content_items VALUES(?,?,'cuisine',?,?)",[cid,province,'version_'+cid,now]);
}
const photo={descriptionurl:file,thumburl:image,width:800,height:800,
  extmetadata:{Artist:{value:'Author'},LicenseShortName:{value:'CC BY 4.0'}}};
const bytes=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(2048)]);
let calls=0;
async function mock(input,opts){
  const u=new URL(input);
  if(u.hostname==='www.wikidata.org')return Response.json({entities:{Q123:{claims:{
    P18:[{mainsnak:{snaktype:'value',datavalue:{value:'Rice.jpg'}}}]}}}});
  if(u.hostname==='commons.wikimedia.org')return Response.json({query:{
    search:[{title:'File:Rice.jpg',ns:6}],pages:[{title:'File:Rice.jpg',imageinfo:[photo]}]}});
  if(u.href===image)return new Response(bytes,{headers:{'Content-Type':'image/jpeg'}});
  if(u.hostname==='generativelanguage.googleapis.com'){
    calls++;
    assert.equal(JSON.parse(opts.body).contents[0].parts[1].inlineData.data,bytes.toString('base64'));
    return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({subject:true,supported:true,confidence:0.98})}]}}]});
  }
  throw Error('Unexpected '+u.hostname);
}
const sync=()=>runSync({province:id,manual:true,fetcher:mock});
test('skip three illustrated rows before pagination, allow square food photos, deduplicate',async()=>{
  for(let n=0;n<3;n++)await add('a'+n,'Món thử '+n,{image:'/banner/test.jpg',imageStatus:'verified'});
  await add('b','Bánh tằm bì');
  const args={provinceId:id,provider:'commons',fetcher:mock,maxItems:1};
  const r=await enqueueImagesForReview(args);
  assert.equal(r.checked,1);assert.equal(r.newImages,1);
  assert.equal((await dbOne('SELECT subject_name FROM travel_image_candidates')).subject_name,'Bánh tằm bì');
  assert.equal((await enqueueImagesForReview(args)).newImages,0);
  assert.equal(calls,0);
});
test('approved subject, licensed file, Gemini, stored copy, public API and rollback',async()=>{
  const results=await Promise.all([sync(),sync()]);
  assert.equal(results.filter(r=>r.state==='idle').length,1);
  assert.equal(results.reduce((n,r)=>n+r.updated,0),1);
  const status=await syncStatus();
  const version=status.changes[0].version_id;
  const read=async()=> (await (await content.fetch(new Request('http://localhost/api/content?provinceId=Dong+Thap'))).json()).data.data.cuisine;
  const cards=await read();
  const a=cards.find(c=>c.name==='Bánh tằm bì');
  assert.equal(a.imageCreditUrl,file);assert.equal(a.imageStatus,'verified');
  assert.equal(a.image,'/api/content?media='+version);
  assert.equal(cards.find(c=>c.name==='Nem Lai Vung').image,'/banner/nemlaivung.jpg');
  assert.deepEqual(Buffer.from(await (await serveMedia(version)).arrayBuffer()),bytes);
  assert.equal(await undoSync(version,'test'),true);
  assert.equal(await undoSync(version,'test'),false);
  assert.equal((await serveMedia(version)).status,404);
  assert.equal((await read()).find(c=>c.name==='Bánh tằm bì').image,'');
  assert.equal((await sync()).updated,0);
});
test('no paid calls without quota, no review bypass, flag regional duplicate',async()=>{
  process.env.CATALOG_AI_DAILY_LIMIT='0';
  const initial=calls;
  await add('c','Quýt hồng');
  await add('d','Nem chua Lai Vung');
  assert.equal(sameSubject('Nem chua Lai Vung','Nem Lai Vung',id),true);
  assert.equal((await sync()).updated,0);
  assert.equal(calls,initial);
  assert.equal((await dbOne("SELECT result FROM travel_sync_checks WHERE version_id='version_d'")).result,'duplicate');
  assert.equal((await dbOne("SELECT state FROM travel_image_candidates WHERE content_id='c'")).state,'pending');
  assert.equal((await dbOne("SELECT state FROM travel_image_candidates WHERE content_id='d'")).state,'pending');
});
test('only 404 and 410 are gone; HTML, oversized bodies and outages never count',async()=>{
  assert.equal(await download(image,async()=>new Response(null,{status:404})),null);
  await assert.rejects(download('https://example.org/photo',mock),/MEDIA_HOST/);
  await assert.rejects(download(image,async()=>new Response('x',{status:429})),/HTTP_429/);
  await assert.rejects(download(image,async()=>new Response('html')),/MEDIA_FORMAT/);
  await assert.rejects(download(image,async()=>new Response(Buffer.alloc(430000))),/MEDIA_SIZE/);
});
test('quota is atomic and ambiguous vision verdict fails closed',async()=>{
  process.env.CATALOG_AI_DAILY_LIMIT='2';
  const file=await download(image,mock);
  const verdict=()=>assessMedia(file,{},async()=>Response.json({candidates:[{content:{parts:[{text:'{}'}]}}]}));
  assert.deepEqual((await Promise.all([verdict(),verdict()])).sort(),['quota','review']);
});
test('disabled scheduler and archived rows are skipped',async()=>{
  await dbQuery('UPDATE travel_sync_control SET enabled=0');
  assert.equal((await runSync({fetcher:mock})).state,'idle');
  await add('e','Bánh thử nghiệm');
  await dbQuery("INSERT INTO travel_content_quarantine(content_id,old_version_id,province_id,section,reason,quarantined_at) VALUES('e','version_e','Dong Thap','cuisine','test',?)",[now]);
  await sync();
  assert.equal(await dbOne("SELECT * FROM travel_sync_checks WHERE version_id='version_e'"),null);
});

test('new verified text requires an independent lead, automatic publication and undo',async()=>{
  const cid='sync_new_test',version='auto_v2_test_123';
  const name='Bánh thử Thanh Hóa';
  const description=name+' là một món ăn đặc sản của tỉnh Thanh Hóa được nhiều người biết đến.';
  const data={name,description,detail:description,sourceUrl:article,wikidataId:'Q123',image:'',
    taxonomyGateVersion:2,taxonomyEvidence:{categories:['Ẩm thực Thanh Hóa'],wikidataDescription:'món ăn ở Thanh Hóa'}};
  process.env.CATALOG_AI_DAILY_LIMIT='6';
  await dbQuery("INSERT INTO travel_content_versions VALUES(?,?,'Thanh Hoa','cuisine',?,'verified_external',?,'pending',?,?)",
    [version,cid,JSON.stringify(data),article,now,now]);
  const run=()=>runSync({manual:true,province:'Thanh Hoa',fetcher:mock});
  assert.equal((await run()).updated,0);
  assert.equal((await dbOne('SELECT result FROM travel_sync_checks WHERE version_id=?',[version])).result,'sources');
  await dbQuery("INSERT INTO travel_source_leads(lead_id,source_id,article_url,headline,summary,first_seen_at) VALUES('fixture','fixture','https://news.example.test/banh',?,?,?)",[name,description,now]);
  assert.equal((await run()).updated,1);
  const published=await dbOne('SELECT current_version_id FROM travel_content_items WHERE content_id=?',[cid]);
  assert.ok(published);
  assert.equal(await undoSync(published.current_version_id,'test'),true);
  assert.equal(await dbOne('SELECT * FROM travel_content_items WHERE content_id=?',[cid]),null);
});
