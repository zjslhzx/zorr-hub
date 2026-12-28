import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultQuickFilters,quickFiltersFromStorage,saveQuickFilters,
  favoriteMobsFromStorage,saveFavoriteMobs,toggleFavoriteMob,
  buildFilterParams,filterQueryString,historyQuery,localMatchesQuickFilters,
  mergeHistoryEvents,exportRowsToCsv,clientExport,
} from '../src/feed.js';
import {
  indexCatalog,eventMob,eventRarity,eventVariant,matchesRule,validEvent,
} from '../src/matching.js';

function memoryStorage(){
  const map=new Map();
  return {
    getItem:key=>map.has(key)?map.get(key):null,
    setItem:(key,value)=>map.set(key,String(value)),
  };
}

const catalog=indexCatalog({
  mobs:[{slug:'rock',name:'Rock',drops:[['dust',1]],iconIndex:0}],
  petals:[{slug:'dust',name:'Dust',iconIndices:[0]}],
  variants:[{slug:'normal',name:'Normal',color:'#fff'},{slug:'demonic',name:'Demonic',color:'#f00'}],
  rarities:Array.from({length:10},(_,id)=>({id,name:id===8?'Omega':`R${id}`,color:'#fff'})),
  flashDrops:[],
  variantDrops:{normal:[],demonic:[['dust',1]]},
});

test('quick filters and favorites persist with tolerant storage parsing',()=>{
  const storage=memoryStorage();
  assert.deepEqual(quickFiltersFromStorage(storage),defaultQuickFilters());
  storage.setItem('spawn.quickFilters','not json');
  assert.deepEqual(quickFiltersFromStorage(storage),defaultQuickFilters());
  storage.setItem('spawn.quickFilters',JSON.stringify({q:'rock',rarity:8,unknownField:1,favoritesOnly:true}));
  assert.deepEqual(quickFiltersFromStorage(storage),{
    q:'rock',rarity:'8',variant:'',type:'',alive:'',from:'',to:'',favoritesOnly:true,
  });
  const next={...defaultQuickFilters(),q:'  rock ',rarity:'unknown'};
  assert.equal(saveQuickFilters(next,storage),true);
  assert.equal(quickFiltersFromStorage(storage).rarity,'unknown');

  assert.deepEqual(favoriteMobsFromStorage(storage),[]);
  saveFavoriteMobs(['rock','ghost',3],storage);
  assert.deepEqual(favoriteMobsFromStorage(storage),['rock','ghost']);
  assert.deepEqual(toggleFavoriteMob(['rock'],'rock'),[]);
  assert.deepEqual(toggleFavoriteMob(['rock'],'ghost'),['rock','ghost']);
  assert.deepEqual(toggleFavoriteMob(['rock'],''),['rock']);
});

test('filter parameters and history queries encode server filters only',()=>{
  const quick={
    ...defaultQuickFilters(),q:'  rock ',rarity:'8',variant:'demonic',
    type:'death',alive:'true',from:'2026-10-21',to:'2026-10-22',favoritesOnly:true,
  };
  const params=buildFilterParams(quick);
  assert.deepEqual(params,{
    q:'rock',rarity:'8',variant:'demonic',type:'death',alive:'true',
    from:new Date('2026-10-21T00:00:00').toISOString(),
    to:new Date('2026-10-22T23:59:59.999').toISOString(),
  });
  assert.equal(params.favoritesOnly,undefined);
  assert.deepEqual(buildFilterParams(quick,['rock','tumbleweed']),{
    ...params,mobs:'rock,tumbleweed',
  });
  const query=historyQuery(quick,{before:123,limit:50},['rock']);
  const parsed=new URLSearchParams(query);
  assert.equal(parsed.get('before'),'123');
  assert.equal(parsed.get('limit'),'50');
  assert.equal(parsed.get('q'),'rock');
  assert.equal(parsed.get('mobs'),'rock');
  assert.equal(new URLSearchParams(filterQueryString(defaultQuickFilters())).toString(),'');
});


const baseEvent={
  id:10,key:'10:0',messageId:'10',channelId:'1',mob:'rock',mobName:'Rock',
  known:true,rarity:8,rarityName:'Omega',variant:'normal',variantName:'Normal',
  name:'Omega Rock',dead:false,type:'spawn',createdAt:'2026-10-21T12:00:00.000Z',
  killedBy:null,damagePct:null,killedAt:null,sourceUrl:'',
};

test('local quick filters cover unknown rarity/variant, favorites and dates',()=>{
  const unknownMob={
    ...baseEvent,id:11,key:'11:0',mob:'brand_new',mobName:'Brand New',known:false,
    rarity:-1,rarityName:'Mystery',knownRarity:false,variant:'weird',variantName:'Weird',knownVariant:false,
  };
  const dead={...baseEvent,id:12,key:'12:0',dead:true,type:'death',killedBy:'Alice',damagePct:25};

  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),q:'omega'}),true);
  assert.equal(localMatchesQuickFilters(catalog,dead,{...defaultQuickFilters(),q:'alice'}),true);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),rarity:'unknown'}),false);
  assert.equal(localMatchesQuickFilters(catalog,unknownMob,{...defaultQuickFilters(),rarity:'unknown'}),true);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),variant:'unknown'}),false);
  assert.equal(localMatchesQuickFilters(catalog,unknownMob,{...defaultQuickFilters(),variant:'unknown'}),true);
  assert.equal(localMatchesQuickFilters(catalog,dead,{...defaultQuickFilters(),type:'death'}),true);
  assert.equal(localMatchesQuickFilters(catalog,dead,{...defaultQuickFilters(),type:'spawn'}),false);
  assert.equal(localMatchesQuickFilters(catalog,dead,{...defaultQuickFilters(),alive:'false'}),true);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),alive:'true'}),true);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),from:'2026-10-22'}),false);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),to:'2026-10-21'}),true);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),favoritesOnly:true},['rock']),true);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),favoritesOnly:true},['Rock']),true);
  assert.equal(localMatchesQuickFilters(catalog,baseEvent,{...defaultQuickFilters(),favoritesOnly:true},[]),false);
});

test('history pagination merges without resurrecting defeated spawns',()=>{
  const spawn={...baseEvent,id:10,sequence:10};
  const olderSpawn={...baseEvent,id:10,sequence:5,rarity:7,rarityName:'R7'};
  const death={...baseEvent,id:10,sequence:12,dead:true,type:'death',killedBy:'Alice'};
  const nextSpawn={...baseEvent,id:9,key:'9:0',messageId:'9',sequence:9};

  assert.deepEqual(mergeHistoryEvents([nextSpawn],[spawn]).map(e=>e.id),[10,9]);
  const merged=mergeHistoryEvents([death],[olderSpawn]);
  assert.equal(merged[0].dead,true);
  assert.equal(merged[0].killedBy,'Alice');
  const revived=mergeHistoryEvents([spawn],[death]);
  assert.equal(revived[0].dead,true);
  assert.equal(revived[0].killedBy,'Alice');
  const deduped=mergeHistoryEvents([spawn],[{...spawn,sequence:11,rarityName:'Updated'}]);
  assert.equal(deduped.length,1);
  assert.equal(deduped[0].rarityName,'Updated');
});

test('CSV and client export escape fields and include BOM',()=>{
  const rows=[
    {...baseEvent,killedBy:null},
    {...baseEvent,id:9,key:'9:0',mobName:'Rock, "Big"',dead:true,type:'death',killedBy:'Alice',damagePct:12.5},
  ];
  const csv=exportRowsToCsv(rows);
  assert.ok(csv.startsWith('\ufeffkey,messageId,'));
  const lines=csv.slice(1).split('\r\n');
  assert.equal(lines.length,3);
  assert.match(lines[2],/"Rock, ""Big"""/);
  assert.match(lines[2],/death,1,rock/);
  assert.match(lines[2],/Alice,12\.5/);
  const exported=clientExport(rows,'csv');
  assert.match(exported.filename,/^zorr-spawns-\d{8}\.csv$/);
  assert.match(exported.mime,/text\/csv/);
  const json=clientExport(rows,'json');
  assert.equal(JSON.parse(json.content).length,2);
  assert.match(json.filename,/\.json$/);
});

test('unknown event helpers and tolerant rule matching',()=>{
  const unknownEvent={
    ...baseEvent,mob:'brand_new',mobName:'Brand New',known:false,
    rarity:-1,rarityName:'Mystery',knownRarity:false,variant:'weird',variantName:'Weird',knownVariant:false,
  };
  assert.deepEqual(eventMob(catalog,unknownEvent),{
    slug:'brand_new',name:'Brand New',drops:[],iconIndex:null,unknown:true,
  });
  assert.equal(eventMob(catalog,baseEvent).slug,'rock');
  assert.deepEqual(eventRarity(catalog,unknownEvent),{id:-1,name:'Mystery',color:'#7a8a80',unknown:true});
  assert.equal(eventRarity(catalog,baseEvent).name,'Omega');
  assert.deepEqual(eventVariant(catalog,unknownEvent),{slug:'weird',name:'Weird',color:'#7a8a80',unknown:true});
  assert.equal(eventVariant(catalog,baseEvent).slug,'normal');

  const unknownWithKnownRarity={...unknownEvent,rarity:8,rarityName:'Omega',knownRarity:true,variant:'normal',variantName:'Normal',knownVariant:true};
  const anyRule={id:'r1',kind:'any',targets:[],variants:['*'],mobMin:8,enabled:true};
  const petalRule={id:'r2',kind:'petal',targets:['dust'],variants:['*'],mobMin:0,dropMin:0,enabled:true};
  const mobRule={id:'r3',kind:'mob',targets:['rock'],variants:['*'],mobMin:8,enabled:true};
  assert.equal(matchesRule(catalog,unknownWithKnownRarity,anyRule),true);
  assert.equal(matchesRule(catalog,unknownWithKnownRarity,petalRule),false);
  assert.equal(matchesRule(catalog,unknownWithKnownRarity,mobRule),false);
  assert.equal(matchesRule(catalog,unknownEvent,anyRule),false);
  assert.equal(matchesRule(catalog,baseEvent,anyRule),true);
  assert.equal(matchesRule(catalog,baseEvent,petalRule),true);
  assert.equal(matchesRule(catalog,baseEvent,mobRule),true);

  assert.equal(validEvent(catalog,unknownWithKnownRarity),true);
  assert.equal(validEvent(catalog,baseEvent),true);
  assert.equal(validEvent(catalog,{...unknownWithKnownRarity,known:true}),false);
  assert.equal(validEvent(catalog,{...baseEvent,createdAt:'bad'}),false);
  assert.equal(validEvent(catalog,{...unknownWithKnownRarity,rarity:undefined,rarityName:undefined}),false);
});
