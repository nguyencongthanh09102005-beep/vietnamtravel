import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rank,readSelection} from '../.api-test-dist/src/utils/discovery.js';
import {appendPicks,restore,tripSummary} from '../.api-test-dist/src/utils/trip-draft.js';
import {arrange,budgetOption,checkDay,parseRoad} from '../.api-test-dist/src/utils/trip-engine.js';
import {recalculatePlan,validateStoredPlan} from '../.api-test-dist/src/utils/itinerary.js';

const form={provinceId:'Da Nang',days:2,partySize:2,totalBudgetVnd:1000000,style:'food',
  startDate:null,includeArrivalTransport:false,arrivalTransportVnd:0,
  preferences:{notes:'Ít đi bộ',preferAffordablePlaces:true,minimizeTravel:true}};
const names=['Cầu Vàng','Cầu Rồng','Bảo tàng','Bãi biển'];
const plan=appendPicks(form,null,names);

test('search normalizes Vietnamese, aliases and typo, no arbitrary hit',()=>{
  for (const q of ['Đà Nẵng','Da Nang','danag','quang nam','Hoi An']) {
    assert.equal(rank(q,[{provinceId:'Da Nang',alias:'Hội An'}],[])[0].provinceId,'Da Nang');
  }
  assert.deepEqual(rank('???',[],[]),[]);
  const items=['places','cuisine'].map((section,i)=>({section,name:i?'Mì Quảng':'Cầu Vàng',provinceId:'Da Nang'}));
  assert.equal(rank('cau vang',[],items)[0].section,'places');
  assert.equal(rank('mi quang',[],items)[0].section,'cuisine');
  assert.equal(readSelection('?section=places&item=C%E1%BA%A7u+V%C3%A0ng').name,'Cầu Vàng');
  assert.equal(readSelection('?section=invalid&item=x'),null);
});
test('draft scope, corruption, context and duplicate additions',()=>{
  const raw=JSON.stringify({form,plan,pins:names,savedId:null,revision:1});
  assert.deepEqual(restore(raw,'Da Nang').plan,plan);
  assert.equal(restore(raw,'Ha Noi'),null);
  assert.equal(restore('{','Da Nang'),null);
  assert.equal(restore(raw.replace('08:00','35:00'),'Da Nang'),null);
  assert.match(tripSummary(form,plan,[]),/Ít đi bộ/);
  assert.equal(appendPicks(form,null,['A']),null);
  assert.deepEqual(appendPicks(plan,plan,['cau vang'],2),plan);
  assert.equal(appendPicks(plan,plan,['X'],2).schedule[1].stops.length,3);
});
function aiPlan(costs) {
  const p=structuredClone(plan);
  p.schedule.flatMap(d=>d.stops).forEach((s,i)=>{
    s.placeId='p_'+String(i).padStart(20,'0');
    s.source='ai_suggestion'; s.estimatedCostVnd=costs[i];
  });
  return recalculatePlan(p);
}
test('day clustering preserves identities, slots, total and distinct stop IDs',()=>{
  const p=aiPlan([1,2,3,4]);
  const coords=new Map(p.schedule.flatMap(d=>d.stops).map((s,i)=>[s.placeId,{latitude:16,longitude:[106,108,106.01,108.01][i]}]));
  const result=arrange(p,coords);
  for (const d of result.schedule) {
    const [a,b]=d.stops.map(s=>coords.get(s.placeId).longitude);
    assert.ok(Math.abs(a-b)<0.02);
  }
  assert.deepEqual(validateStoredPlan(result),result);
  assert.equal(result.estimatedSpendVnd,p.estimatedSpendVnd);
  assert.deepEqual(arrange(p,coords,1).schedule[1],p.schedule[1]);
  assert.deepEqual(arrange(p,new Map()),p);
});
test('open 2-opt shortens zig-zag and respects opt-out',()=>{
  const p=aiPlan([1,2,3,4]);
  const stops=p.schedule.flatMap(d=>d.stops);
  p.schedule=[{day:1,stops}]; p.days=1;
  const points=new Map(stops.map((s,i)=>[s.placeId,{latitude:16,longitude:[106,109,107,108][i]}]));
  const vals=arrange(p,points).schedule[0].stops.map(s=>points.get(s.placeId).longitude);
  assert.equal(vals.slice(1).reduce((n,x,i)=>n+Math.abs(x-vals[i]),0),3);
  p.preferences.minimizeTravel=false;
  assert.deepEqual(arrange(p,points).schedule[0].stops.map(s=>s.placeId),[stops[0],stops[2],stops[1],stops[3]].map(s=>s.placeId));
});
test('budget matches exhaustive subsets with pinned visit and at least one per day',()=>{
  for (let i=1;i<=60;i++){
    const costs=[1,2,3,4].map(j=>(i*37191*j)%390000);
    const p=aiPlan(costs);
    // Fixed lodging 300k, transport 100k, reserve 100k.
    assert.equal(p.budgetRemainingVnd,500000-costs.reduce((a,b)=>a+b,0));
    const option=budgetOption(p,[names[0]]);
    let best=-1;
    for(let mask=1;mask<16;mask+=2){
      if (!(mask&12)) continue;
      const kept=costs.filter((_,k)=>mask&(1<<k));
      if (kept.reduce((a,b)=>a+b,0)<=500000) best=Math.max(best,kept.length);
    }
    if(best===4||best===-1) assert.equal(option,null);
    else {
      assert.equal(4-option.removed.length,best);
      assert.ok(option.plan.budgetRemainingVnd>=0);
      assert.ok(!option.removed.includes(names[0]));
    }
  }
});
test('route legs, invalid responses, time feasibility and repeated places',()=>{
  const road=parseRoad({code:'Ok',routes:[{legs:[{duration:4510,distance:16000}]}]},2);
  assert.deepEqual(road,{minutes:[76],km:16});
  assert.throws(()=>parseRoad({code:'NoRoute'},2));
  assert.throws(()=>parseRoad({code:'Ok',routes:[{legs:[]}]},2));
  assert.equal(checkDay(plan.schedule[0].stops,road.minutes).length,1);
  assert.equal(checkDay(Array(2).fill(plan.schedule[0].stops[0])).length,2);
});

test('SQLite session, approved search, Gemini retry, re-open, revision conflict and chat context',async t=>{
  const {mkdtempSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  process.env.LOCAL_DB_PATH=join(mkdtempSync(join(tmpdir(),'travel-flow-')),'local.sqlite');
  process.env.NODE_ENV='test';
  for (const key of ['TURSO_DATABASE_URL','TURSO_AUTH_TOKEN','VERCEL','GOOGLE_MAPS_API_KEY','CONTENT_DB_CANONICAL']) delete process.env[key];
  process.env.GEMINI_API_KEY='fake-local';
  const handler=async path=>(await import('../.api-test-dist/server/api/'+path+'.js')).default;
  let cookie='';
  async function request(path,method='GET',body){
    const api=await handler(path.split('?')[0]);
    return api.fetch(new Request('http://localhost/api/'+path,{method,headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)}));
  }
  let calls=0,chat='';
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  globalThis.fetch=async (url,options)=>{
    if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) throw Error('Unexpected external service');
    const payload=JSON.parse(options.body);
    let text='OK';
    if (payload.generationConfig) {
      calls++;
      const prompt=payload.contents[0].parts[0].text;
      const ids=JSON.parse(prompt.split('HỢP LỆ DUY NHẤT: ')[1].split('\n')[0]);
      const places=[ids.find(p=>p.name==='Cầu Rồng'),ids.find(p=>p.name!=='Cầu Rồng')];
      const stops=places.map((p,i)=>({placeId:calls===1?'bad':p.placeId,startTime:i?'12:00':'08:00',
        period:i?'noon':'morning',estimatedCostVnd:50000,description:'Điểm '+i}));
      text=JSON.stringify({schedule:[{day:1,stops}]});
    } else chat=payload.contents[0].parts[0].text;
    return Response.json({candidates:[{content:{parts:[{text}]}}]});
  };
  const reg=await request('auth/register','POST',{email:'demo@example.test',displayName:'Demo',password:'synthetic-test-only'});
  assert.equal(reg.status,200);
  cookie=reg.headers.get('set-cookie').split(';')[0];
  const index=await (await request('content?view=index')).json();
  const daNang=await (await request('content?provinceId=Da+Nang')).json();
  assert.deepEqual(index.items.filter(h=>h.provinceId==='Da Nang'&&h.section==='places').map(h=>h.name),
    daNang.data.data.places.map(p=>p.name));
  const generated=await request('itineraries/generate','POST',{...form,days:1,pins:['Cầu Rồng']});
  const body=await generated.json();
  assert.equal(generated.status,200,body.error);
  assert.equal(calls,2);
  assert.equal(body.plan.schedule[0].stops[0].title,'Cầu Rồng');
  const create=await request('itineraries','POST',body);
  assert.equal(create.status,201);
  const {item}=await create.json();
  assert.equal((await request('itineraries','PATCH',item)).status,200);
  assert.equal((await request('itineraries','PATCH',item)).status,409);
  assert.equal((await (await request('itineraries')).json()).items[0].revision,2);
  await request('ai','POST',{provinceId:'Da Nang',message:'Đi đâu tiếp?',tripContext:tripSummary(form,item.plan,[])});
  assert.match(chat,/Ít đi bộ/);
  await request('auth/logout','POST',{});
  assert.equal((await request('itineraries')).status,401);
});
