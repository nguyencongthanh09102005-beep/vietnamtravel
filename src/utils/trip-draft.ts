import { parseRequest, validateStoredPlan, normalizeItinerary, type ItineraryRequest, type StructuredItinerary, type ItineraryStop } from './itinerary.js';
import { nameKey } from './trip-engine.js';

export interface Draft {
  form:ItineraryRequest;
  plan:StructuredItinerary|null;
  pins:string[];
  savedId:string|null;
  revision:number;
}

export function restore(raw:string|null, province:string):Draft|null {
  if (!raw) return null;
  try {
    const data=JSON.parse(raw);
    const form=parseRequest(data.form);
    const plan=validateStoredPlan(data.plan);
    if (!form || form.provinceId!==province || (data.plan && plan?.provinceId!==province) ||
        !Array.isArray(data.pins) || data.pins.length>12 ||
        data.pins.some((s:unknown)=>typeof s!=='string'||!s.trim()||s.length>160) ||
        !(data.savedId===null || typeof data.savedId==='string') ||
        !Number.isSafeInteger(data.revision) || data.revision<1) return null;
    return {form,plan,pins:data.pins,savedId:data.savedId,revision:data.revision};
  } catch { return null; }
}

// These are user picks, not verified AI pins. Never fabricate coordinates or a price.
export function appendPicks(form:ItineraryRequest, plan:StructuredItinerary|null, pins:string[], target?:number) {
  const request=parseRequest(form);
  if (!request || (!plan && pins.length<request.days)) return null;
  const schedule=plan?.schedule.map(d=>({...d,stops:[...d.stops]})) ??
    Array.from({length:request.days},(_,i)=>({day:i+1,stops:[] as ItineraryStop[]}));
  const used=new Set(schedule.flatMap(d=>d.stops.map(s=>nameKey(s.title))));
  for (const title of pins) {
    if (used.has(nameKey(title))) continue;
    const day=target?schedule[target-1]:schedule.reduce((a,b)=>a.stops.length<=b.stops.length?a:b);
    if (!day || day.stops.length>=12) return null;
    const last=day.stops.at(-1)?.startTime;
    const hour=last?Math.min(23,Number(last.slice(0,2))+2):8;
    let id='pick-'+day.day+'-'+day.stops.length;
    while(day.stops.some(s=>s.id===id)) id+='x';
    day.stops.push({id,period:hour<11?'morning':hour<14?'noon':hour<18?'afternoon':'evening',
      startTime:String(hour).padStart(2,'0')+':00', title,
      description:'Điểm tự chọn. Hãy nhập chi phí và kiểm tra giờ mở cửa.',
      category:'activities',estimatedCostVnd:0,source:'catalog',mapUrl:null});
    used.add(nameKey(title));
  }
  return normalizeItinerary({...plan,schedule},request);
}

export function tripSummary(form:ItineraryRequest, plan:StructuredItinerary|null, pins:string[]) {
  const trip=plan??form;
  return JSON.stringify({province:trip.provinceId,days:trip.days,partySize:trip.partySize,
    budgetVnd:trip.totalBudgetVnd,style:trip.style,start:trip.startDate,preferences:trip.preferences,
    selected:pins,daysAndStops:plan?.schedule.map(d=>d.stops.map(s=>s.title))}).slice(0,1400);
}
