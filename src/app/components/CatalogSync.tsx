import {useEffect,useState} from 'react';
import {RefreshCw,RotateCcw} from 'lucide-react';
import {provincesData,type ProvinceId} from '../../data/provincesData';

type Settings={enabled:number;batch:number;interval_hours:number;calls:number;limit:number;expires:number;next_at:number};
type Row={version_id:string;name:string;province_id:ProvinceId};
type Status={
  config:Settings;
  recent:Array<Row & {result:string;checked:number;detail:string;retry:number}>;
  changes:Array<Row & {created_at:string}>;
};
const states:Record<string,string>={
  review:'Cần duyệt',published:'Đã đồng bộ',duplicate:'Có thể trùng',quota:'Hết hạn mức',
  broken:'Ảnh hỏng',missing:'Chưa tìm thấy',reverted:'Đã hoàn tác',disabled:'Chờ duyệt · AI tắt',
  conflict:'Phiên bản thay đổi',sources:'Cần nguồn độc lập',unavailable:'AI chưa phản hồi',
  healthy:'Ảnh hoạt động',protected:'Giữ nguyên',error:'Lỗi tải dữ liệu'
};
const date=(value:string|number)=>new Date(value).toLocaleString('vi-VN');
const button='rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold disabled:opacity-50';
export function CatalogSync({province,load,send,reload}:{
  province:string; load:<T>(view:string)=>Promise<T>;
  send:<T>(body:Record<string,unknown>)=>Promise<T>;reload:()=>Promise<void>
}) {
  const [status,setStatus]=useState<Status>();
  const [settings,setSettings]=useState<Settings>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  useEffect(()=>{
    let active=true;
    load<Status>('sync').then(data=>{
      if(active){setStatus(data);setSettings(data.config);}
    }).catch(err=>{if(active)setMessage(String(err));});
    return ()=>{active=false;};
  },[load]);
  async function execute(body?:Record<string,unknown>) {
    if(busy)return;
    setBusy(true); setMessage('');
    try{
      if(body){
        const r=await send<{state?:string;checked:number;updated:number;review:number;failed:number}>(body);
        setMessage(body.action==='sync-run' ? r.state==='idle'?'Đang có lượt đồng bộ khác.':
          'Đã kiểm tra '+r.checked+' · cập nhật '+r.updated+' · cần xem '+r.review+' · lỗi '+r.failed
          :body.action==='sync-undo'?'Đã hoàn tác.':'Đã lưu cấu hình.');
      }
      const data=await load<Status>('sync');
      setStatus(data);setSettings(data.config);await reload();
    }catch(err){setMessage(String(err));}
    finally{setBusy(false);}
  }
  if(!status || !settings)return <p role="status">{message||'Đang tải cấu hình…'}</p>;
  const visible=(r:Row)=>!province||r.province_id===province;
  return <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 text-sm text-slate-800">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">Đồng bộ danh mục · {province?provincesData[province as ProvinceId]?.name:'Tất cả tỉnh'}</h3>
      <button className={button} onClick={()=>void execute()}>Làm mới</button>
    </div>
    <p className="text-xs">Gemini hôm nay · {status.config.calls}/{status.config.limit} lượt (UTC).
      {!status.config.limit && ' AI đang tắt. Ảnh tìm được cần duyệt thủ công.'}</p>
    <div className="flex flex-wrap items-center gap-3 text-xs">
      <label><input type="checkbox" checked={Boolean(settings.enabled)}
        onChange={e=>setSettings({...settings,enabled:Number(e.target.checked)})}/> Tự động toàn quốc</label>
      <label>Khoảng cách tối thiểu <select className="rounded-lg border p-2" value={settings.interval_hours}
        onChange={e=>setSettings({...settings,interval_hours:Number(e.target.value)})}>
        {[1,6,12,24,48,168].map(h=><option key={h} value={h}>{h} giờ</option>)}</select></label>
      <label>Mỗi lượt <select className="rounded-lg border p-2" value={settings.batch}
        onChange={e=>setSettings({...settings,batch:Number(e.target.value)})}>
        {Array.from({length:12},(_,i)=><option key={i} value={i+1}>{i+1} mục</option>)}</select></label>
      <button className={button} onClick={()=>void execute({action:'sync-config',enabled:!!settings.enabled,
        hours:settings.interval_hours,batch:settings.batch})}>Lưu cấu hình</button>
    </div>
    <p className="text-xs leading-5 text-slate-600">Áp dụng khi máy chủ chạy tác vụ kế tiếp. Cấu hình này không đổi lịch cron.
      {status.config.enabled && status.config.next_at>Date.now()?' Sớm nhất từ '+date(status.config.next_at)+'.':''}</p>
    <button onClick={()=>void execute({action:'sync-run',provinceId:province})}
      className="inline-flex items-center gap-2 rounded-xl bg-emerald-800 px-4 py-2 font-semibold text-white">
      <RefreshCw className="size-4"/>{busy?'Đang xử lý…':'Đồng bộ ngay'}</button>
    <p role="status" className="text-xs">{message}</p>
    <details><summary className="cursor-pointer font-semibold">Kiểm tra gần đây</summary>
      {!status.recent.some(visible)&&<p className="py-2 text-xs">Chưa có lượt kiểm tra trong phạm vi này.</p>}
      {status.recent.filter(visible).map(r=><div className="border-b py-2 text-xs" key={r.version_id}>
        <strong>{r.name}</strong> · {states[r.result]??r.result} {r.detail}
        <p>{provincesData[r.province_id]?.name} · {date(r.checked)}</p>
      </div>)}
    </details>
    <details><summary className="cursor-pointer font-semibold">Thay đổi tự động có thể hoàn tác</summary>
      {!status.changes.some(visible)&&<p className="py-2 text-xs">Chưa có thay đổi nào.</p>}
      {status.changes.filter(visible).map(r=><div className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-xs" key={r.version_id}>
        <span>{r.name} · {provincesData[r.province_id]?.name} · {date(r.created_at)}</span>
        <button className={button} onClick={()=>{
          if(window.confirm('Khôi phục phiên bản trước của '+r.name+'? Nếu là mục mới, mục sẽ được gỡ.'))
            void execute({action:'sync-undo',versionId:r.version_id});
        }}><RotateCcw className="mr-1 inline size-3"/>Hoàn tác</button>
      </div>)}
    </details>
  </fieldset>;
}
