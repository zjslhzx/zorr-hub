// Pure helpers for history pagination, quick filters, favorites and export.
import {eventSequence,isDeath} from './lifecycle.js';

const QUICK_KEY='spawn.quickFilters';
const FAVORITES_KEY='spawn.favoriteMobs';

export function defaultQuickFilters(){
  return {q:'',rarity:'',variant:'',type:'',alive:'',from:'',to:'',favoritesOnly:false};
}

export function quickFiltersFromStorage(storage=globalThis.localStorage){
  try{
    const parsed=JSON.parse(storage?.getItem(QUICK_KEY)||'null');
    if(!parsed||typeof parsed!=='object')return defaultQuickFilters();
    return {
      ...defaultQuickFilters(),
      q:typeof parsed.q==='string'?parsed.q:'',
      rarity:parsed.rarity===0||parsed.rarity?String(parsed.rarity):'',
      variant:typeof parsed.variant==='string'?parsed.variant:'',
      type:typeof parsed.type==='string'?parsed.type:'',
      alive:typeof parsed.alive==='string'?parsed.alive:'',
      from:typeof parsed.from==='string'?parsed.from:'',
      to:typeof parsed.to==='string'?parsed.to:'',
      favoritesOnly:parsed.favoritesOnly===true,
    };
  }catch{return defaultQuickFilters()}
}

export function saveQuickFilters(quick,storage=globalThis.localStorage){
  try{storage?.setItem(QUICK_KEY,JSON.stringify(quick));return true}catch{return false}
}

export function favoriteMobsFromStorage(storage=globalThis.localStorage){
  try{
    const parsed=JSON.parse(storage?.getItem(FAVORITES_KEY)||'[]');
    return Array.isArray(parsed)?parsed.filter(value=>typeof value==='string'):[];
  }catch{return[]}
}

export function saveFavoriteMobs(list,storage=globalThis.localStorage){
  try{storage?.setItem(FAVORITES_KEY,JSON.stringify(list));return true}catch{return false}
}

export function toggleFavoriteMob(list,mob){
  const key=String(mob||'');
  if(!key)return [...list];
  return list.includes(key)?list.filter(item=>item!==key):[...list,key];
}

// Server-side filter parameters. Favorites are sent as a mob list when the
// caller provides one, keeping history totals and exports consistent.
export function buildFilterParams(quick,favoriteMobs=null){
  const params={};
  if(quick.q&&quick.q.trim())params.q=quick.q.trim();
  if(quick.rarity!==''&&quick.rarity!==null&&quick.rarity!==undefined)params.rarity=String(quick.rarity);
  if(quick.variant)params.variant=quick.variant;
  if(quick.type)params.type=quick.type;
  if(quick.alive==='true'||quick.alive==='false')params.alive=quick.alive;
  if(quick.from)params.from=new Date(`${quick.from}T00:00:00`).toISOString();
  if(quick.to)params.to=new Date(`${quick.to}T23:59:59.999`).toISOString();
  if(quick.favoritesOnly&&Array.isArray(favoriteMobs)&&favoriteMobs.length){
    params.mobs=favoriteMobs.join(',');
  }
  return params;
}

export function filterQueryString(quick,favoriteMobs=null){
  return new URLSearchParams(buildFilterParams(quick,favoriteMobs)).toString();
}

export function historyQuery(quick,{before=null,limit=100}={},favoriteMobs=null){
  const params=new URLSearchParams(buildFilterParams(quick,favoriteMobs));
  if(before)params.set('before',String(before));
  params.set('limit',String(limit));
  return params.toString();
}

export function localMatchesQuickFilters(catalog,event,quick,favoriteMobs=[]){
  const q=String(quick.q||'').trim().toLowerCase();
  if(q){
    const hay=[event.name,event.mobName,event.mob,event.killedBy,event.rarityName,event.variantName]
      .filter(Boolean).join(' ').toLowerCase();
    if(!hay.includes(q))return false;
  }
  if(quick.rarity!==''&&quick.rarity!==null&&quick.rarity!==undefined){
    if(String(quick.rarity)==='unknown'){
      if(event.rarity!==-1&&event.knownRarity!==false)return false;
    }else if(Number(quick.rarity)!==event.rarity)return false;
  }
  if(quick.variant){
    if(String(quick.variant)==='unknown'){
      if(event.knownVariant!==false&&catalog.variantBySlug.has(event.variant))return false;
    }else if(quick.variant!==event.variant)return false;
  }
  const dead=isDeath(event);
  if(quick.type==='spawn'&&dead)return false;
  if(quick.type==='death'&&!dead)return false;
  if(quick.alive==='true'&&dead)return false;
  if(quick.alive==='false'&&!dead)return false;
  if(quick.from||quick.to){
    const stamp=Date.parse(event.createdAt);
    if(!Number.isFinite(stamp))return false;
    if(quick.from){
      const start=Date.parse(`${quick.from}T00:00:00`);
      if(Number.isFinite(start)&&stamp<start)return false;
    }
    if(quick.to){
      const end=Date.parse(`${quick.to}T23:59:59.999`);
      if(Number.isFinite(end)&&stamp>end)return false;
    }
  }
  if(quick.favoritesOnly){
    if(!favoriteMobs||!favoriteMobs.length)return false;
    if(!favoriteMobs.includes(event.mob)&&!favoriteMobs.includes(event.mobName))return false;
  }
  return true;
}

// Merge paginated or searched history into the loaded list. Death is terminal:
// an older spawn revision never replaces a defeated projection.
export function mergeHistoryEvents(existing,incoming){
  const byKey=new Map();
  for(const event of existing||[])byKey.set(event.key,event);
  for(const event of incoming||[]){
    const previous=byKey.get(event.key);
    if(!previous){byKey.set(event.key,event);continue}
    if(isDeath(previous)&&!isDeath(event))continue;
    const previousSequence=eventSequence(previous),nextSequence=eventSequence(event);
    if(nextSequence>=previousSequence||(isDeath(event)&&!isDeath(previous))){
      byKey.set(event.key,{...previous,...event,id:previous.id,key:previous.key});
    }
  }
  return [...byKey.values()].sort((a,b)=>b.id-a.id);
}

const CSV_COLUMNS=['key','messageId','channelId','type','dead','mob','mobName','known','rarity','rarityName','variant','variantName','name','killedBy','damagePct','createdAt','killedAt','sourceUrl'];

function csvCell(value){
  const text=value===null||value===undefined?'':String(value);
  return /[",\r\n]/.test(text)?`"${text.replaceAll('"','""')}"`:text;
}

export function exportRowsToCsv(rows){
  const lines=[CSV_COLUMNS.join(',')];
  for(const event of rows||[]){
    const dead=isDeath(event);
    lines.push([
      event.key,event.messageId,event.channelId,dead?'death':(event.type||'spawn'),
      dead?1:0,event.mob,event.mobName,event.known===false?0:1,event.rarity,
      event.rarityName,event.variant,event.variantName,event.name,
      event.killedBy||'',event.damagePct??'',event.createdAt,event.killedAt||'',event.sourceUrl||'',
    ].map(csvCell).join(','));
  }
  return '\ufeff'+lines.join('\r\n');
}

export function clientExport(rows,format){
  const day=new Date().toISOString().slice(0,10).replaceAll('-','');
  if(format==='csv')return {mime:'text/csv;charset=utf-8',filename:`zorr-spawns-${day}.csv`,content:exportRowsToCsv(rows)};
  return {mime:'application/json',filename:`zorr-spawns-${day}.json`,content:JSON.stringify(rows,null,2)};
}
