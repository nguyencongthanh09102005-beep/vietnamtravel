import { recalculatePlan, type ItineraryStop, type StructuredItinerary } from './itinerary.js';
import { normalizeSearchText } from './text.js';

type Point = { latitude:number; longitude:number };
type Stops = ItineraryStop[];
const minutes = (time:string) => Number(time.slice(0,2))*60 + Number(time.slice(3));
export const nameKey = (name:string) => normalizeSearchText(name).replace(/[^a-z0-9]/g,'');

function distance(a:Point,b:Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((a.latitude-b.latitude)*rad/2)**2 +
    Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin((a.longitude-b.longitude)*rad/2)**2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1,h)));
}

// For grounded AI activities only. Keep the original time slots and day capacities.
// First cluster by pair exchange, then bounded open-path 2-opt within each day.
export function arrange(plan: StructuredItinerary, places: Map<string,Point>, oneDay: number|null = null) {
  const days = plan.schedule.map(day => [...day.stops].sort((a,b)=>minutes(a.startTime)-minutes(b.startTime)));
  const slots = days.map(d => [...d]);
  const km = (a:ItineraryStop,b:ItineraryStop) => distance(places.get(a.placeId!)!,places.get(b.placeId!)!);
  const length = (d:Stops) => d.slice(1).reduce((sum,s,i)=>sum+km(d[i],s),0);
  const eligible = days.map((d,i) => (!oneDay || i+1 === oneDay) && d.every(s =>
    s.category === 'activities' && s.placeId && places.has(s.placeId)));
  if (plan.preferences.minimizeTravel) {
    for (let pass=0;pass<6;pass++) {
      let improved = false;
      for (let i=0;i<days.length;i++) {
        if (!eligible[i]) continue;
        for (let j=i+1;j<days.length;j++) {
          if (!eligible[j]) continue;
          const a=days[i], b=days[j];
          for (const [x,p] of a.entries()) for (const [y,q] of b.entries()) {
            if (a.some(s=>s.placeId===q.placeId) || b.some(s=>s.placeId===p.placeId)) continue;
            const before = length(a)+length(b);
            a[x]=q; b[y]=p;
            if (length(a)+length(b)+0.001 < before) { improved=true; break; }
            a[x]=p; b[y]=q;
          }
        }
        for (let x=0;x<days[i].length;x++) for (let y=x+1;y<days[i].length;y++) {
          const d=days[i], candidate=[...d.slice(0,x),...d.slice(x,y+1).reverse(),...d.slice(y+1)];
          if (length(candidate)+0.001 < length(d)) { days[i]=candidate; improved=true; }
        }
      }
      if (!improved) break;
    }
  }
  return recalculatePlan({...plan, schedule:plan.schedule.map((day,i) => {
    if (!eligible[i]) return day;
    return {...day, stops:days[i].map((stop,j) => {
      const {id,startTime} = slots[i][j];
      const m = minutes(startTime);
      const period: ItineraryStop['period'] = m<660?'morning':m<810?'noon':m<1080?'afternoon':'evening';
      return {...stop,id,startTime,period};
    })};
  })});
}

// Cardinality knapsack. For each number of retained optional visits keep only
// the cheapest subset. Require one stop per day and never drop pinned visits.
export function budgetOption(plan:StructuredItinerary, pins:string[]) {
  if (plan.budgetRemainingVnd >= 0) return null;
  const locked = new Set(pins.map(nameKey));
  type Choice = {cost:number; keep:Set<ItineraryStop>};
  const mandatory = new Set<ItineraryStop>();
  const optional: Stops = [];
  for (const day of plan.schedule) {
    const fixed = day.stops.filter(s=>s.category!=='activities' || locked.has(nameKey(s.title)) || s.source==='catalog');
    if (!fixed.length) fixed.push(day.stops.reduce((a,b)=>a.estimatedCostVnd<=b.estimatedCostVnd?a:b));
    fixed.forEach(s=>mandatory.add(s));
    optional.push(...day.stops.filter(s=>!mandatory.has(s)));
  }
  const capacity=plan.budgetRemainingVnd + optional.reduce((v,s)=>v+s.estimatedCostVnd,0);
  if (capacity<0) return null;
  const dp:Choice[]=[{cost:0,keep:new Set()}];
  for (const s of optional) for (let i=dp.length-1;i>=0;i--) {
    const cost=dp[i].cost+s.estimatedCostVnd;
    if (cost<=capacity && (!dp[i+1] || cost<dp[i+1].cost))
      dp[i+1]={cost,keep:new Set([...dp[i].keep,s])};
  }
  const keep=dp[dp.length-1].keep;
  const schedule=plan.schedule.map(day=>({...day,stops:day.stops.filter(s=>mandatory.has(s)||keep.has(s))}));
  return {plan:recalculatePlan({...plan,schedule}), removed:optional.filter(s=>!keep.has(s)).map(s=>s.title)};
}

export function checkDay(stops:Stops, travelMinutes?:number[]) {
  const issues:string[]=[];
  const seen=new Set<string>();
  stops.forEach((s,i)=>{
    const key=nameKey(s.title);
    if (seen.has(key)) issues.push('Trùng điểm: '+s.title);
    seen.add(key);
    if (!i) return;
    const gap=minutes(s.startTime)-minutes(stops[i-1].startTime);
    const visit=stops[i-1].category==='activities'?45:0;
    if (gap<=0) issues.push('Giờ trùng hoặc sai thứ tự: '+s.title);
    else if (gap<visit+(travelMinutes?.[i-1]??0)) issues.push('Ít thời gian trước '+s.title+' (dự trù '+visit+' phút tại điểm trước'+
      (travelMinutes?' và '+travelMinutes[i-1]+' phút đi xe':'')+').');
  });
  return issues;
}

export function parseRoad(data:unknown, count:number) {
  const result=data as {code?:string;routes?:{legs?:{distance:number;duration:number}[]}[]};
  const legs=result?.routes?.[0]?.legs;
  if (result?.code!=='Ok' || !Array.isArray(legs) || count<2 || legs.length!==count-1 ||
    !legs.every(l=>l && Number.isFinite(l.distance) && l.distance>=0 && Number.isFinite(l.duration) && l.duration>=0))
    throw Error('Không xác định được đường đi');
  return {km:legs.reduce((v,l)=>v+l.distance,0)/1000,minutes:legs.map(l=>Math.ceil(l.duration/60))};
}
