import {createElement,Bell,BellRing,BellOff,ChevronLeft} from 'lucide';
import {
  indexCatalog,ruleTargets,ruleVariants,dropsFor,eventMob,eventRarity,eventVariant,
  matchingRules,validateRule,normalizeRule,validEvent,normalizeName,
} from './matching.js';
import {loadSettings,saveSettings,claimNotification} from './storage.js';
import {dropProbabilities,formatProbability} from './probability.js';
import {
  RECENT_MS,FUTURE_MS,eventSequence,isDeath,mergeEvent,normalizeKiller,
  notificationKey,canNotifyDeath,
} from './lifecycle.js';
import {
  isRestart,validRestart,restartCount,restartMapSummary,latestRestarts,mergeRestart,
  restartBody,REGION_ORDER,
} from './restarts.js';
import {
  HOLD_MS,visibleItems,selectIcon,removed,holdCanceled,consumesHoldClick,
} from './selection.js';
import {
  defaultQuickFilters,quickFiltersFromStorage,saveQuickFilters,favoriteMobsFromStorage,
  saveFavoriteMobs,toggleFavoriteMob,buildFilterParams,historyQuery,
  localMatchesQuickFilters,mergeHistoryEvents,clientExport,
} from './feed.js';
import {t,getLang,applyI18n,bindLangSwitches,onLangChange} from '../../../shared/i18n.mjs';
import {
  formatClock,formatDateTime,formatRelative,formatPercent,formatNumber,
} from '../../../shared/format.mjs';

const API='api';
const DROPS_PREVIEW=8;
const HISTORY_LIMIT=100;
const $=id=>document.getElementById(id);

let catalog;
let settings;
let events=[];
let restarts=[];
let botStatus=null;
let streamConnected=false;
let lastBackfillComplete=null;
let quick=defaultQuickFilters();
let favoriteMobs=[];
let historyMode=false;
let feedTotal=0;
let feedHasMore=false;
let feedLoading=false;
let statsWindow='all';
let statsData=null;
let statsReloadTimer=null;
let deadLetters=[];
let noticeTimer=null;
let restartOpen=false;

// Rule editor state
let editingRuleId=null;
let draftKind='petal';
let draftTargets=[];
let draftVariants=['*'];
let draftMobMin=8;
let draftAnchor=null;
let multiMode=false;
let targetQuery='';
let holdState=null;
let pointerDown=null;

function el(tag,className,text){
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(text!==undefined)node.textContent=text;
  return node;
}

function notice(message,isError=false){
  const node=$('notice');
  node.textContent=message;
  node.classList.toggle('error',isError);
  node.hidden=!message;
  clearTimeout(noticeTimer);
  if(message&&!isError)noticeTimer=setTimeout(()=>{node.hidden=true},6000);
}

function renderIcon(container,icon,size=18){
  const svg=createElement(icon);
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('width',String(size));
  svg.setAttribute('height',String(size));
  container.replaceChildren(svg);
}

function persistSettings(){
  const ok=saveSettings(settings);
  if(!ok)notice(t('spawn.settingsSaveFailed'),true);
  return ok;
}

export function notificationState(permission, enabled) {
  const supported = permission !== 'unsupported';
  const active = supported && permission === 'granted' && Boolean(enabled);
  if (!supported) {
    return {active: false, disabled: true, icon: 'bell-off', label: 'Notifications unavailable'};
  }
  if (permission === 'denied') {
    return {active: false, disabled: false, icon: 'bell-off', label: 'Notifications blocked'};
  }
  return active
    ? {active: true, disabled: false, icon: 'bell-ring', label: 'Notifications enabled — click to disable'}
    : {active: false, disabled: false, icon: 'bell', label: 'Notifications disabled — click to enable'};
}

function notificationsSupported(){return typeof Notification!=='undefined'}
function permission(){return notificationsSupported()?Notification.permission:'unsupported'}
function notificationsEnabled(){return settings.enabled&&permission()==='granted'}

function renderNotificationButton(){
  const button=$('notifications');
  const iconHost=$('notification-icon');
  const supported=notificationsSupported();
  const perm=permission();
  const state=notificationState(perm,settings.enabled);
  let label;
  if(!supported)label=t('spawn.notificationsUnavailable');
  else if(perm==='denied')label=t('spawn.notificationsBlocked');
  else if(state.active)label=t('spawn.notificationsDisable');
  else label=t('spawn.notificationsEnable');
  button.setAttribute('aria-label',label);
  button.title=label;
  button.classList.toggle('active',state.active);
  renderIcon(iconHost,state.icon==='bell-off'?BellOff:(state.icon==='bell-ring'?BellRing:Bell),20);
}

async function toggleNotifications(){
  if(!notificationsSupported()){
    notice(t('spawn.notificationsUnavailable'),true);
    return;
  }
  if(settings.enabled){
    settings.enabled=false;
    persistSettings();
    renderNotificationButton();
    notice(t('spawn.notificationsDisabledNotice'));
    return;
  }
  if(Notification.permission==='denied'){
    notice(t('spawn.notificationsDeniedHelp'),true);
    return;
  }
  if(Notification.permission==='default'){
    settings.permissionRequested=true;
    try{await Notification.requestPermission()}catch{}
    persistSettings();
  }
  if(Notification.permission==='granted'){
    settings.enabled=true;
    persistSettings();
    renderNotificationButton();
    notice(settings.rules.length
      ?t('spawn.notificationsEnabledWithRules')
      :t('spawn.notificationsEnabledRestarts'));
  }else if(Notification.permission==='denied'){
    renderNotificationButton();
    notice(t('spawn.notificationsDeniedHelp'),true);
  }else{
    renderNotificationButton();
    notice(t('spawn.notificationsDismissed'));
  }
}

async function showNotification(title,body,tag,data={}){
  try{
    if('serviceWorker' in navigator){
      const registration=await navigator.serviceWorker.getRegistration('./');
      if(registration?.active){
        await registration.showNotification(title,{body,tag,data});
        return;
      }
    }
    const notification=new Notification(title,{body,tag,data});
    notification.onclick=()=>{window.focus();notification.close()};
  }catch(error){
    console.error('Notification failed',error);
    notice(t('spawn.notificationsShowFailed'),true);
  }
}

// -- sprites -------------------------------------------------------------

function atlasBackground(node,kind,cell){
  const r=catalog.rendering;
  const cols=kind==='mob'?r.mobColumns:r.petalColumns;
  const cells=kind==='mob'?r.mobCells:r.petalCells;
  const rows=Math.max(1,Math.ceil(cells/cols));
  const column=cell%cols,row=Math.floor(cell/cols);
  node.style.backgroundImage=`url("${kind==='mob'?r.mobAtlas:r.petalAtlas}")`;
  node.style.backgroundSize=`${cols*100}% ${rows*100}%`;
  node.style.backgroundPosition=`${cols>1?(column/(cols-1))*100:0}% ${rows>1?(row/(rows-1))*100:0}%`;
}

function sprite(kind,item,{rarity=7,size=''}={}){
  const node=el('span',`sprite ${size}`.trim());
  const rarityInfo=Number.isInteger(rarity)?catalog.rarities[rarity]:undefined;
  const color=rarityInfo?.color||'#2bffa3';
  node.style.setProperty('--rarity-color',color);
  const cell=kind==='mob'
    ?(Number.isInteger(item.iconIndex)?item.iconIndex:0)
    :(item.iconIndices?.[rarity]??item.iconIndices?.[7]??0);
  atlasBackground(node,kind,cell);
  return node;
}

function unknownSprite(rarityInfo){
  const node=el('span','sprite unknown');
  node.style.setProperty('--rarity-color',rarityInfo?.unknown?'#6f7f76':(rarityInfo?.color||'#6f7f76'));
  node.setAttribute('role','img');
  node.setAttribute('aria-label',t('spawn.unknownMob'));
  node.title=t('spawn.unknownMob');
  node.append(el('span','unknown-glyph','?'));
  return node;
}

function spriteForEvent(kind,item,event){
  const rarity=Number.isInteger(event.rarity)&&event.rarity>=0&&event.rarity<=9?event.rarity:7;
  return sprite(kind,item,{rarity});
}

// -- rule labels ---------------------------------------------------------

function nameForSlug(kind,slug){
  if(kind==='mob')return catalog.mobBySlug.get(slug)?.name||slug;
  return catalog.petalBySlug.get(slug)?.name||slug;
}

function ruleName(rule){
  if(rule.kind==='any')return t('spawn.ruleAllMobs');
  const targets=ruleTargets(rule);
  if(!targets.length)return t('spawn.ruleFilter');
  const first=nameForSlug(rule.kind,targets[0]);
  return targets.length===1?first:`${first} +${targets.length-1}`;
}

function variantLabel(rule){
  const variants=ruleVariants(rule);
  if(!variants.length||(variants.length===1&&variants[0]==='*'))return t('spawn.ruleAllVariants');
  return variants.map(slug=>catalog.variantBySlug.get(slug)?.name||slug).join(' / ');
}

// -- rules list ----------------------------------------------------------

function renderRules(){
  const host=$('rules');
  host.replaceChildren();
  $('rule-count').textContent=String(settings.rules.length);
  $('rule-empty').hidden=settings.rules.length>0;
  for(const rule of settings.rules){
    const row=el('div',`rule${rule.enabled?'':' disabled'}`);
    const icons=el('div','rule-icons');
    if(rule.kind==='any'){
      icons.append(el('span','rule-more','✦'));
    }else{
      const targets=ruleTargets(rule);
      for(const slug of targets.slice(0,3)){
        const item=rule.kind==='mob'?catalog.mobBySlug.get(slug):catalog.petalBySlug.get(slug);
        if(item)icons.append(sprite(rule.kind,item,{rarity:7,size:'tiny'}));
      }
      if(targets.length>3)icons.append(el('span','rule-more',`+${targets.length-3}`));
    }
    const info=el('div','rule-info');
    info.append(el('div','rule-name',ruleName(rule)));
    const subtitle=rule.kind==='petal'
      ?t('spawn.ruleKindPetal')
      :`${variantLabel(rule)} · ${t('spawn.ruleMobMin',{rarity:catalog.rarities[rule.mobMin]?.name||String(rule.mobMin)})}`;
    info.append(el('div','rule-subtitle',subtitle));
    const actions=el('div','rule-actions');
    const toggle=el('label','switch');
    const checkbox=el('input');
    checkbox.type='checkbox';
    checkbox.checked=rule.enabled;
    checkbox.setAttribute('aria-label',t('spawn.ruleEnable',{name:ruleName(rule)}));
    checkbox.addEventListener('change',()=>{
      rule.enabled=checkbox.checked;
      persistSettings();
      renderRules();
      renderFeed();
    });
    toggle.append(checkbox,el('span'));
    const edit=el('button','icon-button','✎');
    edit.type='button';
    edit.setAttribute('aria-label',t('spawn.ruleEdit',{name:ruleName(rule)}));
    edit.title=t('spawn.ruleEdit',{name:ruleName(rule)});
    edit.addEventListener('click',()=>openRuleEditor(rule));
    const del=el('button','icon-button delete','🗑');
    del.type='button';
    del.setAttribute('aria-label',t('spawn.ruleDelete',{name:ruleName(rule)}));
    del.title=t('spawn.ruleDelete',{name:ruleName(rule)});
    del.addEventListener('click',()=>{
      if(!confirm(t('spawn.ruleDelete',{name:ruleName(rule)})))return;
      settings.rules=settings.rules.filter(item=>item.id!==rule.id);
      persistSettings();
      renderRules();
      renderFeed();
    });
    actions.append(toggle,edit,del);
    row.append(icons,info,actions);
    host.append(row);
  }
}

// -- rule editor ---------------------------------------------------------

function draftItems(){
  return draftKind==='petal'?catalog.petals:catalog.mobs;
}

function visibleDraftItems(){
  return visibleItems(draftItems(),targetQuery,normalizeName);
}

function selectedName(slug){
  return draftKind==='petal'
    ?catalog.petalBySlug.get(slug)?.name||slug
    :catalog.mobBySlug.get(slug)?.name||slug;
}

function renderTargetGrid(){
  const grid=$('target-grid');
  grid.replaceChildren();
  const visible=visibleDraftItems();
  $('target-empty').hidden=visible.length>0;
  $('target-empty').textContent=draftTargets.length&&!visible.length
    ?t('spawn.ruleNoMatchesSelected')
    :t('spawn.ruleNoMatches');
  for(const item of visible){
    const option=el('button','target-option');
    option.type='button';
    option.dataset.targetSlug=item.slug;
    option.setAttribute('aria-pressed',String(draftTargets.includes(item.slug)));
    option.append(sprite(draftKind,item,{rarity:7}));
    option.append(el('span','target-name',item.name));
    grid.append(option);
  }
  const strip=$('selected-strip');
  strip.replaceChildren();
  strip.hidden=draftTargets.length===0;
  for(const slug of draftTargets){
    const item=draftKind==='petal'?catalog.petalBySlug.get(slug):catalog.mobBySlug.get(slug);
    if(!item)continue;
    const chip=el('button','selected-chip');
    chip.type='button';
    chip.dataset.removeTarget=slug;
    const name=item.name;
    chip.setAttribute('aria-label',t('spawn.removeFromSelection',{name}));
    chip.title=t('spawn.removeFromSelection',{name});
    chip.append(sprite(draftKind,item,{rarity:7}));
    chip.append(el('span','chip-name',name));
    chip.append(el('span','chip-x','×'));
    strip.append(chip);
  }
}

function renderVariantList(){
  const host=$('variant-list');
  host.replaceChildren();
  const allLabel=el('label','variant-all');
  const allInput=el('input');
  allInput.type='checkbox';
  allInput.checked=draftVariants.includes('*');
  allInput.addEventListener('change',()=>{
    draftVariants=allInput.checked?['*']:['normal'];
    renderVariantList();
  });
  allLabel.append(allInput,el('span','',t('spawn.ruleAllVariantsLabel')));
  host.append(allLabel);
  for(const variant of catalog.variants){
    if(variant.slug==='normal')continue;
    const label=el('label');
    const input=el('input');
    input.type='checkbox';
    input.value=variant.slug;
    input.checked=draftVariants.includes(variant.slug);
    input.addEventListener('change',()=>{
      let next=draftVariants.filter(slug=>slug!=='*');
      if(input.checked){if(!next.includes(variant.slug))next.push(variant.slug)}
      else next=next.filter(slug=>slug!==variant.slug);
      if(!next.length)next=['*'];
      draftVariants=next;
      renderVariantList();
    });
    label.append(input,el('span','',variant.name));
    host.append(label);
  }
}

function renderRuleEditor(){
  $('rule-kind').value=draftKind;
  const isPetal=draftKind==='petal';
  $('rule-options').hidden=isPetal;
  $('variant-field').hidden=isPetal;
  $('rule-mob-min').value=String(draftMobMin);
  $('selection-hint').textContent=t(multiMode?'spawn.ruleHintMulti':'spawn.ruleHintSingle');
  $('multi-toggle').setAttribute('aria-pressed',String(multiMode));
  renderTargetGrid();
  if(!isPetal)renderVariantList();
}

function openRuleEditor(rule=null){
  editingRuleId=rule?.id||null;
  draftKind=rule?.kind||'petal';
  draftTargets=rule?[...ruleTargets(rule)]:[];
  draftVariants=rule?[...ruleVariants(rule)]:['*'];
  draftMobMin=rule?.mobMin??(draftKind==='petal'?0:8);
  draftAnchor=null;
  multiMode=false;
  targetQuery='';
  holdState=null;
  pointerDown=null;
  $('rule-target').value='';
  $('rule-error').hidden=true;
  $('rule-error').textContent='';
  $('rule-title').textContent=t(rule?'spawn.ruleEditTitle':'spawn.ruleAddTitle');
  renderRuleEditor();
  $('rule-dialog').showModal();
}

function closeRuleEditor(){
  $('rule-dialog').close();
}

function saveRuleFromEditor(){
  const existing=editingRuleId?settings.rules.find(rule=>rule.id===editingRuleId):null;
  if(!existing&&settings.rules.length>=100){
    showRuleError(t('spawn.ruleLimit'));
    return;
  }
  const rule={
    id:editingRuleId||`rule-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
    kind:draftKind,
    targets:draftKind==='any'?[]:[...draftTargets],
    variants:draftKind==='petal'?['*']:[...draftVariants],
    mobMin:draftKind==='petal'?0:draftMobMin,
    dropMin:0,
    enabled:existing?.enabled??true,
  };
  if(draftKind!=='any'&&rule.targets.length===0){
    showRuleError(t('spawn.ruleSelectIcon'));
    return;
  }
  if(!validateRule(catalog,rule)){
    showRuleError(draftKind!=='petal'&&rule.variants.length===0?t('spawn.ruleSelectVariant'):t('spawn.ruleInvalid'));
    return;
  }
  const normalized=normalizeRule(catalog,rule);
  if(!normalized){
    showRuleError(t('spawn.ruleInvalid'));
    return;
  }
  if(existing){
    settings.rules=settings.rules.map(item=>item.id===normalized.id?normalized:item);
  }else{
    settings.rules=[...settings.rules,normalized];
  }
  persistSettings();
  renderRules();
  renderFeed();
  closeRuleEditor();
}

function showRuleError(message){
  const node=$('rule-error');
  node.textContent=message;
  node.hidden=false;
}

function handleTargetPick(slug,mode){
  const visible=visibleDraftItems().map(item=>item.slug);
  const result=selectIcon({selected:draftTargets,anchor:draftAnchor,visible,slug,mode});
  draftTargets=result.selected;
  draftAnchor=result.anchor;
  renderTargetGrid();
}

// -- quick filters -------------------------------------------------------

function populateQuickSelects(){
  const rarity=$('quick-rarity');
  for(const item of catalog.rarities){
    const option=el('option','',item.name);
    option.value=String(item.id);
    rarity.append(option);
  }
  const unknownRarity=el('option','',t('common.unknown'));
  unknownRarity.value='unknown';
  unknownRarity.dataset.i18n='common.unknown';
  rarity.append(unknownRarity);
  const variant=$('quick-variant');
  for(const item of catalog.variants){
    const option=el('option','',item.name);
    option.value=item.slug;
    variant.append(option);
  }
  const unknownVariant=el('option','',t('common.unknown'));
  unknownVariant.value='unknown';
  unknownVariant.dataset.i18n='common.unknown';
  variant.append(unknownVariant);
  const mobMin=$('rule-mob-min');
  for(const item of catalog.rarities){
    if(item.id>9)continue;
    const option=el('option','',item.name);
    option.value=String(item.id);
    mobMin.append(option);
  }
}

function writeQuickToInputs(){
  $('quick-q').value=quick.q||'';
  $('quick-rarity').value=quick.rarity??'';
  $('quick-variant').value=quick.variant||'';
  $('quick-type').value=quick.type||'';
  $('quick-alive').value=quick.alive||'';
  $('quick-from').value=quick.from||'';
  $('quick-to').value=quick.to||'';
  $('quick-favorites').checked=quick.favoritesOnly===true;
}

function readQuickFromInputs(){
  quick={
    q:$('quick-q').value,
    rarity:$('quick-rarity').value,
    variant:$('quick-variant').value,
    type:$('quick-type').value,
    alive:$('quick-alive').value,
    from:$('quick-from').value,
    to:$('quick-to').value,
    favoritesOnly:$('quick-favorites').checked,
  };
  saveQuickFilters(quick);
}

function hasActiveQuickFilters(){
  return Boolean(quick.q||quick.rarity||quick.variant||quick.type||
    quick.alive||quick.from||quick.to||quick.favoritesOnly);
}

let historyDebounce=null;
function onQuickChange(){
  readQuickFromInputs();
  renderFeed();
  if(historyMode){
    clearTimeout(historyDebounce);
    historyDebounce=setTimeout(()=>runHistorySearch(),300);
  }
}

async function runHistorySearch({append=false}={}){
  if(feedLoading)return;
  feedLoading=true;
  renderFeed();
  try{
    let url;
    if(append){
      const oldest=events.length?events[events.length-1].id:null;
      url=`${API}/history?${historyQuery(quick,{before:oldest,limit:HISTORY_LIMIT})}`;
    }else{
      url=`${API}/history?${historyQuery(quick,{limit:HISTORY_LIMIT})}`;
    }
    const response=await fetch(url,{cache:'no-store'});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const result=await response.json();
    const incoming=(result.events||[]).filter(event=>validEvent(catalog,event));
    if(append){
      events=mergeHistoryEvents(events,incoming);
    }else{
      events=mergeHistoryEvents([],incoming);
    }
    feedTotal=Number.isFinite(result.total)?result.total:events.length;
    feedHasMore=result.hasMore===true;
    historyMode=true;
    renderFeed();
  }catch(error){
    console.error(error);
    notice(t('spawn.pageLoadFailed'),true);
  }finally{
    feedLoading=false;
    renderFeed();
  }
}

async function loadEarlier(){
  if(feedLoading||!feedHasMore)return;
  if(historyMode){
    await runHistorySearch({append:true});
    return;
  }
  if(!events.length)return;
  feedLoading=true;
  renderFeed();
  try{
    const oldest=events[events.length-1].id;
    const response=await fetch(`${API}/history?${historyQuery(quick,{before:oldest,limit:HISTORY_LIMIT})}`,{cache:'no-store'});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const result=await response.json();
    const incoming=(result.events||[]).filter(event=>validEvent(catalog,event));
    events=mergeHistoryEvents(events,incoming);
    feedTotal=Number.isFinite(result.total)?result.total:events.length;
    feedHasMore=result.hasMore===true;
  }catch(error){
    console.error(error);
    notice(t('spawn.pageLoadFailed'),true);
  }finally{
    feedLoading=false;
    renderFeed();
  }
}

// -- feed rendering ------------------------------------------------------

function renderFeed(){
  const lang=getLang();
  const visible=events.filter(event=>{
    if(!localMatchesQuickFilters(catalog,event,quick,favoriteMobs))return false;
    if(settings.onlyAlive&&isDeath(event))return false;
    if(settings.onlyMatches&&matchingRules(catalog,event,settings.rules).length===0)return false;
    return true;
  });
  const host=$('feed');
  const fragment=document.createDocumentFragment();
  for(const event of visible)fragment.append(renderSpawn(event));
  host.replaceChildren(fragment);
  $('feed-count').textContent=String(visible.length);
  const empty=$('feed-empty');
  empty.hidden=visible.length>0;
  if(!visible.length){
    let message;
    if(events.length===0){
      message=streamConnected?t('spawn.emptyWaiting'):t('spawn.emptyConnecting');
    }else{
      message=t('spawn.emptyFiltered');
    }
    $('empty-feed-title').textContent=message;
  }
  $('feed-progress').textContent=events.length
    ?t('spawn.feed.loaded',{loaded:formatNumber(events.length,lang),total:formatNumber(feedTotal||events.length,lang)})
    :'';
  const loadMore=$('load-more');
  loadMore.hidden=!feedHasMore;
  loadMore.disabled=feedLoading;
  loadMore.textContent=t(feedLoading?'spawn.feed.loading':'spawn.feed.loadMore');
  $('clear-history').hidden=!historyMode;
  $('feed-mode').textContent=historyMode
    ?t('spawn.quick.historyResults',{count:formatNumber(feedTotal,lang)})
    :(hasActiveQuickFilters()?t('spawn.quick.liveFiltered',{count:formatNumber(visible.length,lang)}):'');
}

function renderSpawn(event){
  const lang=getLang();
  const mob=eventMob(catalog,event);
  const rarity=eventRarity(catalog,event);
  const variant=eventVariant(catalog,event);
  const dead=isDeath(event);
  const matches=matchingRules(catalog,event,settings.rules);
  const row=el('article',`spawn${matches.length?' match':''}${dead?' dead':''}`);
  row.id=`spawn-${event.id}`;
  row.dataset.key=event.key;

  let icon;
  if(mob.unknown){
    icon=unknownSprite(rarity);
  }else{
    icon=spriteForEvent('mob',mob,event);
  }
  if(dead)icon.append(el('span','death-mark'));

  const main=el('div','spawn-main');
  const heading=el('div','spawn-heading');
  heading.append(el('h3','spawn-name',mob.name));
  const favKey=mob.unknown?(event.mob||''):mob.slug;
  const isFav=favoriteMobs.includes(favKey);
  const favLabel=t(isFav?'spawn.quick.unfavoriteMob':'spawn.quick.favoriteMob',{name:mob.name});
  const favButton=el('button','favorite-mob',isFav?'★':'☆');
  favButton.type='button';
  favButton.dataset.favMob=favKey;
  favButton.setAttribute('aria-pressed',String(isFav));
  favButton.setAttribute('aria-label',favLabel);
  favButton.title=favLabel;
  heading.append(favButton);
  main.append(heading);

  const meta=el('div','spawn-meta');
  const raritySpan=el('span','rarity',rarity.name);
  raritySpan.style.color=rarity.unknown?'var(--muted)':rarity.color;
  meta.append(raritySpan);
  if(variant.slug!=='normal'){
    const badge=el('span','variant-badge',variant.name);
    badge.style.setProperty('--variant-color',variant.unknown?'var(--muted)':variant.color);
    meta.append(badge);
  }
  if(mob.unknown||event.known===false||rarity.unknown||variant.unknown){
    meta.append(el('span','zh-badge warn',t('spawn.unknownMob')));
  }
  if(matches.length)meta.append(el('span','match-label',t('spawn.match')));
  if(event.source==='demo')meta.append(el('span','zh-badge',t('common.demo')));
  main.append(meta);

  if(dead){
    const status=el('div','spawn-status');
    const killer=normalizeKiller(event.killedBy);
    status.append(el('span','',killer?t('spawn.deadBy',{killer}):t('spawn.dead')));
    if(event.damagePct!==null&&event.damagePct!==undefined&&Number.isFinite(Number(event.damagePct))){
      status.append(el('span','damage',` · ${t('spawn.damage',{pct:formatPercent(event.damagePct)})}`));
    }
    if(event.killedAt){
      const killed=el('span','killed-at',` · ${t('spawn.deadAt',{time:formatRelative(event.killedAt,lang)})}`);
      killed.dataset.killedAt=event.killedAt;
      status.append(killed);
    }
    main.append(status);
  }

  if(mob.unknown){
    const wrap=el('div','spawn-drops');
    wrap.append(el('span','unknown-drops muted',t('spawn.noDrops')));
    main.append(wrap);
  }else{
    const drops=dropsFor(catalog,event);
    if(drops.length){
      const wrap=el('div','spawn-drops');
      const wanted=new Set();
      for(const rule of matches){
        if(rule.kind!=='petal')continue;
        for(const slug of ruleTargets(rule))wanted.add(slug);
      }
      const rarity=Number.isInteger(event.rarity)&&event.rarity>=0&&event.rarity<=9?event.rarity:7;
      const shown=drops.slice(0,DROPS_PREVIEW);
      for(const drop of shown){
        const button=el('button',`drop-button${wanted.has(drop.petal.slug)?' wanted':''}`);
        button.type='button';
        button.dataset.drops='1';
        button.dataset.key=event.key;
        button.title=drop.petal.name+(drop.conditional?` · ${t('spawn.flashChoice')}`:'');
        button.setAttribute('aria-label',t('spawn.possibleDrops',{name:drop.petal.name}));
        button.append(sprite('petal',drop.petal,{rarity,size:'small'}));
        wrap.append(button);
      }
      if(drops.length>shown.length){
        const more=el('button','more-drops',`+${drops.length-shown.length}`);
        more.type='button';
        more.dataset.drops='1';
        more.dataset.key=event.key;
        more.setAttribute('aria-label',t('spawn.showAllDrops'));
        wrap.append(more);
      }
      main.append(wrap);
    }
  }

  const time=el('time','spawn-time');
  time.dateTime=event.createdAt;
  time.title=formatDateTime(event.createdAt,lang);
  const timeText=formatClock(new Date(event.createdAt),lang,{seconds:true});
  if(typeof event.sourceUrl==='string'&&/^https:\/\/(discord\.com|discordapp\.com)\//.test(event.sourceUrl)){
    const link=el('a','',timeText);
    link.href=event.sourceUrl;
    link.target='_blank';
    link.rel='noopener noreferrer';
    link.title=t('spawn.openDiscord');
    time.append(link);
  }else{
    time.textContent=timeText;
  }
  row.append(icon,main,time);
  return row;
}

// -- drops dialog --------------------------------------------------------

let dropsEvent=null;

function openDrops(event){
  dropsEvent=event;
  const mob=eventMob(catalog,event);
  $('drops-name').textContent=`${event.name||mob.name}`;
  const host=$('drop-grid');
  host.replaceChildren();
  const drops=dropsFor(catalog,event);
  if(!drops.length){
    host.append(el('p','drop-none',t('spawn.noDrops')));
    $('drop-note').textContent='';
    $('drops-dialog').showModal();
    return;
  }
  const mobRarity=Number.isInteger(event.rarity)&&event.rarity>=0&&event.rarity<=9?event.rarity:7;
  for(const drop of drops){
    const row=el('div','drop-row');
    const summary=el('div','drop-summary');
    summary.append(el('span','drop-name',drop.petal.name));
    if(drop.conditional)summary.append(el('span','conditional',t('spawn.conditionalFlash')));
    row.append(summary);
    const rarities=el('div','drop-rarities');
    const probabilities=dropProbabilities(mobRarity,drop.q);
    for(const probability of probabilities){
      const cell=el('div','drop-cell');
      cell.append(sprite('petal',drop.petal,{rarity:probability.rarity}));
      const rarity=catalog.rarities[probability.rarity];
      const rarityLabel=el('span','drop-rarity',rarity?.name||String(probability.rarity));
      if(rarity?.color)rarityLabel.style.color=rarity.color;
      cell.append(rarityLabel);
      cell.append(el('span','drop-rate',formatProbability(probability.percent)));
      if(drop.rolls.length>1){
        drop.rolls.forEach((roll,index)=>{
          if(roll.q!==drop.q)return;
          cell.append(el('span','drop-roll',t('spawn.roll',{n:index+1})));
        });
      }
      rarities.append(cell);
    }
    row.append(rarities);
    host.append(row);
  }
  $('drop-note').textContent=event.variant==='flash'?t('spawn.flashRates'):t('spawn.baseRates');
  $('drops-dialog').showModal();
}

// -- restarts ------------------------------------------------------------

function renderRestarts(){
  restarts=latestRestarts(restarts);
  const host=$('restart-list');
  host.replaceChildren();
  const rows=restartMapSummary(restarts,{now:Date.now()});
  $('restart-empty').hidden=rows.length>0;
  if(!rows.length)return;
  const header=el('div','restart-row restart-head');
  header.append(el('span','',''));
  for(const region of REGION_ORDER)header.append(el('span','',region));
  host.append(header);
  const lang=getLang();
  for(const row of rows){
    const line=el('div','restart-row');
    line.append(el('span',`map-badge map-${row.map.toLowerCase()}`,row.map));
    for(const region of REGION_ORDER){
      const time=row.regionTimes[region];
      const cell=el('span',`restart-time${time?'':' missing'}`,time?formatClock(new Date(time),lang,{seconds:false}):'—');
      if(time){
        cell.dataset.restartTime=time;
        cell.title=`${formatDateTime(time,lang)} · ${formatRelative(time,lang)}`;
      }
      line.append(cell);
    }
    host.append(line);
  }
}

function toggleRestarts(force){
  restartOpen=force===undefined?!restartOpen:force;
  $('restarts').hidden=!restartOpen;
  const fab=$('restart-toggle');
  fab.setAttribute('aria-expanded',String(restartOpen));
  const label=t(restartOpen?'spawn.hideRestarts':'spawn.showRestarts');
  fab.setAttribute('aria-label',label);
  fab.title=label;
  if(restartOpen)renderRestarts();
}

// -- connection / status -------------------------------------------------

function renderConnection(){
  const connection=$('connection');
  const text=connection.querySelector('span');
  let state='online';
  let label;
  if(botStatus?.demo){
    label=t('spawn.demoFeed');
  }else if(!streamConnected){
    state='offline';
    label=t('spawn.reconnecting');
  }else if(botStatus?.connected){
    label=t('spawn.live');
  }else{
    state='';
    label=t('spawn.discordReconnecting');
  }
  connection.className=`connection${state?` ${state}`:''}`;
  text.textContent=label;
  const lang=getLang();
  $('last-update').textContent=botStatus?.lastSpawnAt
    ?t('spawn.lastSpawn',{time:formatRelative(botStatus.lastSpawnAt,lang)})
    :'';
  $('capture-summary').textContent=botStatus
    ?t('spawn.captured',{
      spawns:formatNumber(botStatus.totalSpawns||0,lang),
      deaths:formatNumber(botStatus.totalDeaths||0,lang),
      alive:formatNumber(botStatus.alive||0,lang),
    })
    :'';
  const channels=Array.isArray(botStatus?.channels)?botStatus.channels:[];
  if(botStatus?.backfillComplete){
    $('backfill-summary').textContent=t('spawn.backfillComplete');
  }else if(channels.length){
    const scanned=channels.reduce((sum,item)=>sum+Number(item.backfill?.scanned||0),0);
    $('backfill-summary').textContent=t('spawn.backfillProgress',{scanned:formatNumber(scanned,lang),total:''});
  }else{
    $('backfill-summary').textContent='';
  }
  const unparsed=(botStatus?.unparsedSpawns||0)+(botStatus?.unparsedDeaths||0)+(botStatus?.unparsedRestarts||0);
  const badge=$('unparsed-summary');
  badge.hidden=unparsed===0;
  badge.textContent=unparsed?t('spawn.unparsed',{count:formatNumber(unparsed,lang)}):'';
}

function updateStatus(status){
  if(!status||typeof status!=='object')return;
  const previousComplete=lastBackfillComplete;
  botStatus=status;
  lastBackfillComplete=status.backfillComplete===true;
  renderConnection();
  if($('ops-dialog').open)renderOps();
  if(previousComplete===false&&lastBackfillComplete&&!historyMode){
    refreshSnapshot();
  }
}

async function refreshStatus(){
  try{
    const response=await fetch(`${API}/status`,{cache:'no-store'});
    if(response.ok)updateStatus(await response.json());
  }catch{}
}

async function refreshSnapshot(){
  try{
    const response=await fetch(`${API}/events?after=0&limit=200`,{cache:'no-store'});
    if(!response.ok)return;
    const payload=await response.json();
    if(payload.snapshot)applySnapshot(payload);
  }catch{}
}

function applySnapshot(payload){
  if(!payload||!payload.snapshot)return;
  events=mergeHistoryEvents([],(payload.events||[]).filter(event=>validEvent(catalog,event)));
  feedTotal=Number.isFinite(payload.total)?payload.total:events.length;
  feedHasMore=payload.hasMore===true;
  historyMode=false;
  restarts=latestRestarts(payload.restarts||restarts);
  updateStatus(payload.status);
  renderFeed();
  renderRestarts();
}

function notifyForEvent(event,action){
  if(!notificationsEnabled()||event.historical)return;
  if(isRestart(event))return;
  if(isDeath(event)){
    if(!canNotifyDeath(event))return;
  }else{
    if(action!=='insert')return;
    const age=Date.now()-Date.parse(event.createdAt);
    if(!Number.isFinite(age)||age>RECENT_MS||age<-FUTURE_MS)return;
  }
  const matches=matchingRules(catalog,event,settings.rules);
  if(!matches.length)return;
  const key=notificationKey(event);
  claimNotification(key).then(claimed=>{
    if(!claimed)return;
    const name=event.name||eventMob(catalog,event).name;
    const killer=normalizeKiller(event.killedBy);
    let title;
    if(isDeath(event)){
      title=killer
        ?t('spawn.notifyDeathKillerTitle',{name,killer})
        :t('spawn.notifyDeathTitle',{name});
    }else{
      title=t('spawn.notifySpawnTitle',{name});
    }
    const body=t('spawn.notifyFilters',{labels:matches.map(ruleName).join(', ')});
    showNotification(title,body,key,{eventId:event.id});
  });
}

function notifyRestart(event){
  if(!notificationsEnabled()||event.historical)return;
  claimNotification(`restart:${event.key}`).then(claimed=>{
    if(!claimed)return;
    const count=restartCount(event);
    const title=count===1?t('spawn.notifyRestartTitle'):t('spawn.notifyRestartManyTitle',{count});
    showNotification(title,restartBody(event),`restart:${event.key}`);
  });
}

function handleLiveEvent(event){
  if(!event||typeof event!=='object')return;
  if(isRestart(event)){
    if(!validRestart(event))return;
    const result=mergeRestart(restarts,event);
    restarts=result.restarts;
    renderRestarts();
    notifyRestart(event);
    return;
  }
  if(!validEvent(catalog,event))return;
  const limit=Math.max(200,events.length+1);
  const result=mergeEvent(events,event,{limit});
  if(result.action==='stale'||result.action==='ignored')return;
  events=result.events;
  renderFeed();
  if(statsReloadTimer===null&&$('stats-dialog').open){
    statsReloadTimer=setTimeout(()=>{
      statsReloadTimer=null;
      loadStats(statsWindow);
    },1500);
  }
  notifyForEvent(event,result.action);
}

function connect(){
  const source=new EventSource(`${API}/stream`);
  source.addEventListener('open',()=>{
    streamConnected=true;
    renderConnection();
  });
  source.addEventListener('snapshot',event=>{
    streamConnected=true;
    applySnapshot(JSON.parse(event.data));
    renderConnection();
  });
  source.addEventListener('status',event=>updateStatus(JSON.parse(event.data)));
  source.addEventListener('spawn',event=>handleLiveEvent(JSON.parse(event.data)));
  source.addEventListener('death',event=>handleLiveEvent(JSON.parse(event.data)));
  source.addEventListener('restart',event=>handleLiveEvent(JSON.parse(event.data)));
  source.addEventListener('error',()=>{
    streamConnected=false;
    renderConnection();
  });
}

// -- stats ---------------------------------------------------------------

function statPanel(title,rows,formatter){
  const panel=el('div','stat-panel');
  panel.append(el('h3','',title));
  if(!rows.length){
    panel.append(el('p','stats-empty',t('spawn.stats.empty')));
    return panel;
  }
  const max=Math.max(1,...rows.map(row=>Number(row.count)||0));
  for(const row of rows){
    const line=el('div','stat-row');
    line.append(el('span','stat-label',row.label));
    line.append(el('span','stat-count',formatter?formatter(row):formatNumber(row.count)));
    const bar=el('div','stat-bar');
    const fill=el('span');
    fill.style.width=`${Math.max(2,Math.round(((Number(row.count)||0)/max)*100))}%`;
    bar.append(fill);
    line.append(bar);
    panel.append(line);
  }
  return panel;
}

function renderStats(){
  const host=$('stats-content');
  host.replaceChildren();
  if(!statsData){
    host.append(el('p','stats-empty',t('common.loading')));
    return;
  }
  const lang=getLang();
  const cards=el('div','stats-cards');
  for(const [label,value] of [
    [t('spawn.stats.totalSpawns'),statsData.totalSpawns],
    [t('spawn.stats.totalDeaths'),statsData.totalDeaths],
    [t('spawn.stats.alive'),statsData.alive],
  ]){
    const card=el('div','stat-card');
    card.append(el('span','',label),el('strong','',formatNumber(value||0,lang)));
    cards.append(card);
  }
  host.append(cards);
  const grid=el('div','stats-grid');
  grid.append(statPanel(t('spawn.stats.topMobs'),
    (statsData.topMobs||[]).map(row=>({label:row.name||row.mob,count:row.count}))));
  grid.append(statPanel(t('spawn.stats.topKillers'),
    (statsData.topKillers||[]).map(row=>({label:`＠${row.killer}${row.avgDamage!==null&&row.avgDamage!==undefined?` · ${formatPercent(row.avgDamage)}`:''}`,count:row.count})),
    row=>t('spawn.stats.kills',{count:formatNumber(row.count,lang)})));
  grid.append(statPanel(t('spawn.stats.rarities'),
    (statsData.rarities||[]).map(row=>({label:row.name||String(row.rarity),count:row.count}))));
  grid.append(statPanel(t('spawn.stats.variants'),
    (statsData.variants||[]).map(row=>({label:row.name||row.variant,count:row.count}))));
  host.append(grid);
}

async function loadStats(windowName){
  try{
    const response=await fetch(`${API}/stats?window=${encodeURIComponent(windowName)}`,{cache:'no-store'});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    statsData=await response.json();
    renderStats();
  }catch(error){
    console.error(error);
    statsData=null;
    const host=$('stats-content');
    host.replaceChildren(el('p','stats-empty',t('spawn.stats.loadFailed')));
  }
}

function openStats(){
  for(const button of document.querySelectorAll('.stats-window')){
    button.setAttribute('aria-pressed',String(button.dataset.window===statsWindow));
  }
  renderStats();
  $('stats-dialog').showModal();
  loadStats(statsWindow);
}

// -- export --------------------------------------------------------------

function triggerDownload({filename,mime,content}){
  const blob=new Blob([content],{type:mime});
  const url=URL.createObjectURL(blob);
  const link=el('a');
  link.href=url;
  link.download=filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function filteredEventsForClient(){
  return events.filter(event=>{
    if(!localMatchesQuickFilters(catalog,event,quick,favoriteMobs))return false;
    if(settings.onlyAlive&&isDeath(event))return false;
    if(settings.onlyMatches&&matchingRules(catalog,event,settings.rules).length===0)return false;
    return true;
  });
}

async function exportData(format){
  const rows=filteredEventsForClient();
  if(quick.favoritesOnly||!rows.length){
    if(!rows.length){
      notice(t('spawn.export.none'),true);
      return;
    }
    triggerDownload(clientExport(rows,format));
    return;
  }
  try{
    const params=new URLSearchParams(buildFilterParams(quick));
    params.set('format',format);
    const response=await fetch(`${API}/export?${params.toString()}`,{cache:'no-store'});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const blob=await response.blob();
    const disposition=response.headers.get('Content-Disposition')||'';
    const match=disposition.match(/filename="?([^";]+)"?/);
    const filename=match?match[1]:`zorr-spawns.${format}`;
    const url=URL.createObjectURL(blob);
    const link=el('a');
    link.href=url;
    link.download=filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){
    console.error(error);
    notice(t('spawn.export.failed'),true);
    triggerDownload(clientExport(rows,format));
  }
}

// -- ops panel -----------------------------------------------------------

function localAdminAvailable(){
  const host=location.hostname;
  return (host==='127.0.0.1'||host==='localhost'||host==='::1'||host==='[::1]')&&!botStatus?.demo;
}

function opsItem(label,value){
  const item=el('div','ops-item');
  item.append(el('span','',label),el('span','',value==null||value===''?'—':String(value)));
  return item;
}

function renderOps(){
  const host=$('ops-content');
  host.replaceChildren();
  const admin=localAdminAvailable();
  $('ops-hint').hidden=admin;
  $('reconcile-btn').disabled=!admin;
  $('backfill-btn').disabled=!admin;
  if(!botStatus){
    host.append(el('p','stats-empty',t('common.loading')));
    return;
  }
  const lang=getLang();
  const status=botStatus;
  const fmt=value=>value?`${formatDateTime(value,lang)} · ${formatRelative(value,lang)}`:'—';

  const statusSection=el('section','ops-section');
  statusSection.append(el('h3','',t('spawn.ops.status')));
  const grid=el('div','ops-grid');
  grid.append(
    opsItem(t('spawn.ops.discord'),status.connected?t('spawn.ops.connected'):t('spawn.ops.disconnected')),
    opsItem(t('spawn.ops.demoMode'),status.demo?t('common.demo'):t('spawn.live')),
    opsItem(t('spawn.ops.startedAt'),fmt(status.startedAt)),
    opsItem(t('spawn.ops.lastMessageAt'),fmt(status.lastMessageAt)),
    opsItem(t('spawn.ops.lastSpawnAt'),fmt(status.lastSpawnAt)),
    opsItem(t('spawn.ops.lastDeathAt'),fmt(status.lastDeathAt)),
    opsItem(t('spawn.ops.lastRestartAt'),fmt(status.lastRestartAt)),
    opsItem(t('spawn.ops.cursor'),String(status.cursor??0)),
    opsItem(t('spawn.stats.totalSpawns'),String(status.totalSpawns??0)),
    opsItem(t('spawn.stats.totalDeaths'),String(status.totalDeaths??0)),
    opsItem(t('spawn.stats.alive'),String(status.alive??0)),
    opsItem(t('spawn.ops.unknownMobs'),`${status.unknownMobs??0}${status.unknownMobNames?.length?` (${status.unknownMobNames.join(', ')})`:''}`),
    opsItem(t('spawn.ops.unparsedSpawns'),String(status.unparsedSpawns??0)),
    opsItem(t('spawn.ops.unparsedDeaths'),String(status.unparsedDeaths??0)),
    opsItem(t('spawn.ops.unparsedRestarts'),String(status.unparsedRestarts??0)),
    opsItem(t('spawn.ops.deadLetters'),String(status.deadLetters??deadLetters.length)),
    opsItem(t('spawn.ops.database'),status.databasePath||'—'),
    opsItem(t('spawn.ops.retention'),status.retention
      ?`${t('spawn.stats.totalSpawns')} ${status.retention.spawns===0?t('spawn.ops.unlimited'):status.retention.spawns} · ${t('spawn.ops.cursor')} ${status.retention.changes===0?t('spawn.ops.unlimited'):status.retention.changes} · ${t('spawn.restarts')} ${status.retention.restarts}`
      :'—'),
  );
  statusSection.append(grid);
  host.append(statusSection);

  const channelsSection=el('section','ops-section');
  channelsSection.append(el('h3','',t('spawn.ops.channels')));
  const channels=Array.isArray(status.channels)?status.channels:[];
  if(!channels.length){
    channelsSection.append(el('p','stats-empty',t('spawn.ops.noChannels')));
  }else{
    const table=el('table','ops-table');
    const head=el('tr');
    for(const label of [t('spawn.ops.channel'),t('spawn.ops.channelName'),t('spawn.ops.scanned'),t('spawn.ops.backfill'),t('spawn.ops.checkpoint')]){
      head.append(el('th','',label));
    }
    table.append(head);
    for(const channel of channels){
      const info=channel.backfill||{};
      const row=el('tr');
      row.append(
        el('td','',channel.id||'—'),
        el('td','',channel.name||'—'),
        el('td','',formatNumber(info.scanned||0,lang)),
        el('td','',info.complete?t('spawn.ops.complete'):(info.scanned||info.resumed?t('spawn.ops.inProgress'):t('spawn.ops.notStarted'))),
        el('td','',info.oldestId?String(info.oldestId):'—'),
      );
      table.append(row);
    }
    channelsSection.append(table);
  }
  host.append(channelsSection);

  const deadSection=el('section','ops-section');
  deadSection.append(el('h3','',t('spawn.ops.deadLetterList')));
  if(!deadLetters.length){
    deadSection.append(el('p','stats-empty',t('spawn.ops.deadLetterEmpty')));
  }else{
    for(const letter of deadLetters){
      const item=el('div','dead-letter');
      const head=el('div','dead-letter-head');
      head.append(
        el('span','',formatDateTime(letter.createdAt,lang)),
        el('span','',`#${letter.channelId||'?'}`),
        el('span','zh-badge warn',letter.reason||'unknown'),
      );
      item.append(head);
      const pre=el('pre','',letter.text||'');
      item.append(pre);
      deadSection.append(item);
    }
  }
  host.append(deadSection);
}

async function fetchDeadLetters(){
  try{
    const response=await fetch(`${API}/dead-letters?limit=50`,{cache:'no-store'});
    if(!response.ok)return;
    const payload=await response.json();
    deadLetters=Array.isArray(payload.deadLetters)?payload.deadLetters:[];
    if($('ops-dialog').open)renderOps();
  }catch{}
}

function openOps(){
  renderOps();
  $('ops-dialog').showModal();
  fetchDeadLetters();
}

async function runAdminTask(kind){
  if(!localAdminAvailable()){
    notice(t('spawn.ops.adminUnavailable'),true);
    return;
  }
  try{
    const response=await fetch(`${API}/admin/${kind}`,{method:'POST'});
    const payload=await response.json().catch(()=>({}));
    if(response.ok&&payload.started){
      notice(t('spawn.ops.taskStarted'));
      setTimeout(refreshStatus,1500);
      setTimeout(refreshStatus,5000);
    }else if(response.status===409){
      notice(payload.reason==='already running'
        ?t('spawn.ops.taskAlreadyRunning')
        :t('spawn.ops.taskFailed',{error:payload.reason||'unavailable'}),true);
    }else{
      notice(t('spawn.ops.taskFailed',{error:payload.error||`HTTP ${response.status}`}),true);
    }
  }catch(error){
    notice(t('spawn.ops.taskFailed',{error:error.message}),true);
  }
}

// -- events wiring -------------------------------------------------------

function bindRuleEditorEvents(){
  $('add-rule').addEventListener('click',()=>openRuleEditor());
  $('close-rule').addEventListener('click',closeRuleEditor);
  $('cancel-rule').addEventListener('click',closeRuleEditor);
  $('rule-form').addEventListener('submit',event=>{
    event.preventDefault();
    saveRuleFromEditor();
  });
  $('rule-kind').addEventListener('change',()=>{
    draftKind=$('rule-kind').value;
    draftTargets=[];
    draftAnchor=null;
    draftVariants=['*'];
    draftMobMin=draftKind==='petal'?0:8;
    multiMode=false;
    targetQuery='';
    $('rule-target').value='';
    renderRuleEditor();
  });
  $('rule-target').addEventListener('input',()=>{
    targetQuery=$('rule-target').value;
    renderTargetGrid();
  });
  $('multi-toggle').addEventListener('click',()=>{
    multiMode=!multiMode;
    $('selection-hint').textContent=t(multiMode?'spawn.ruleHintMulti':'spawn.ruleHintSingle');
    $('multi-toggle').setAttribute('aria-pressed',String(multiMode));
  });
  $('clear-selection').addEventListener('click',()=>{
    draftTargets=[];
    draftAnchor=null;
    renderTargetGrid();
  });
  $('rule-mob-min').addEventListener('change',()=>{
    draftMobMin=Number($('rule-mob-min').value)||0;
  });

  const grid=$('target-grid');
  grid.addEventListener('click',event=>{
    const option=event.target.closest('[data-target-slug]');
    if(!option)return;
    const slug=option.dataset.targetSlug;
    if(consumesHoldClick(holdState,slug,event.detail,Date.now())){
      holdState=null;
      return;
    }
    let mode='single';
    if(multiMode)mode='toggle';
    else if(event.ctrlKey||event.metaKey)mode='toggle';
    else if(event.shiftKey)mode='range';
    handleTargetPick(slug,mode);
  });
  grid.addEventListener('pointerdown',event=>{
    const option=event.target.closest('[data-target-slug]');
    if(!option)return;
    const slug=option.dataset.targetSlug;
    holdState=null;
    const start={x:event.clientX,y:event.clientY};
    pointerDown={slug,start,timer:setTimeout(()=>{
      pointerDown=null;
      multiMode=true;
      draftTargets=selectIcon({selected:draftTargets,anchor:draftAnchor,visible:visibleDraftItems().map(item=>item.slug),slug,mode:'toggle'}).selected;
      holdState={slug,releasedAt:0};
      $('selection-hint').textContent=t('spawn.ruleHintMulti');
      $('multi-toggle').setAttribute('aria-pressed','true');
      renderTargetGrid();
    },HOLD_MS)};
  });
  const cancelPointer=event=>{
    if(!pointerDown)return;
    clearTimeout(pointerDown.timer);
    if(event.type==='pointermove'&&holdCanceled(pointerDown.start,event.clientX,event.clientY)){
      pointerDown=null;
    }
    if(event.type==='pointerup'||event.type==='pointercancel'){
      if(holdState&&holdState.slug===pointerDown.slug)holdState.releasedAt=Date.now();
      pointerDown=null;
    }
  };
  window.addEventListener('pointermove',cancelPointer,{passive:true});
  window.addEventListener('pointerup',cancelPointer);
  window.addEventListener('pointercancel',cancelPointer);
  grid.addEventListener('pointerup',()=>{
    if(holdState&&holdState.releasedAt===0)holdState.releasedAt=Date.now();
  });

  $('selected-strip').addEventListener('click',event=>{
    const chip=event.target.closest('[data-remove-target]');
    if(!chip)return;
    draftTargets=removed(draftTargets,chip.dataset.removeTarget);
    renderTargetGrid();
  });
}

function bindEvents(){
  $('notifications').addEventListener('click',toggleNotifications);
  $('test-notification').addEventListener('click',async()=>{
    if(!notificationsSupported()){
      notice(t('spawn.notificationsUnavailable'),true);
      return;
    }
    if(Notification.permission==='default'){
      try{await Notification.requestPermission()}catch{}
    }
    if(Notification.permission!=='granted'){
      notice(t('spawn.enableNotificationsPrompt'),true);
      return;
    }
    showNotification(t('spawn.notifyTestTitle'),t('spawn.notifyTestBody'),'zorr-test');
  });

  $('only-alive').addEventListener('change',()=>{
    settings.onlyAlive=$('only-alive').checked;
    persistSettings();
    renderFeed();
  });
  $('only-matches').addEventListener('change',()=>{
    settings.onlyMatches=$('only-matches').checked;
    persistSettings();
    renderFeed();
  });

  for(const id of ['quick-q','quick-rarity','quick-variant','quick-type','quick-alive','quick-from','quick-to','quick-favorites']){
    const node=$(id);
    node.addEventListener(id==='quick-q'?'input':'change',onQuickChange);
  }
  $('quick-reset').addEventListener('click',()=>{
    quick=defaultQuickFilters();
    writeQuickToInputs();
    saveQuickFilters(quick);
    if(historyMode)runHistorySearch();
    else renderFeed();
  });
  $('history-search').addEventListener('click',()=>runHistorySearch());
  $('clear-history').addEventListener('click',()=>{
    historyMode=false;
    refreshSnapshot();
  });
  $('load-more').addEventListener('click',loadEarlier);
  $('open-stats').addEventListener('click',openStats);
  $('close-stats').addEventListener('click',()=>$('stats-dialog').close());
  for(const button of document.querySelectorAll('.stats-window')){
    button.addEventListener('click',()=>{
      statsWindow=button.dataset.window;
      for(const item of document.querySelectorAll('.stats-window')){
        item.setAttribute('aria-pressed',String(item.dataset.window===statsWindow));
      }
      loadStats(statsWindow);
    });
  }
  $('export-csv').addEventListener('click',()=>exportData('csv'));
  $('export-json').addEventListener('click',()=>exportData('json'));

  $('open-ops').addEventListener('click',openOps);
  $('close-ops').addEventListener('click',()=>$('ops-dialog').close());
  $('reconcile-btn').addEventListener('click',()=>runAdminTask('reconcile'));
  $('backfill-btn').addEventListener('click',()=>runAdminTask('backfill'));
  $('copy-diagnostics').addEventListener('click',async()=>{
    try{
      await navigator.clipboard.writeText(JSON.stringify({status:botStatus,deadLetters},null,2));
      notice(t('common.copied'));
    }catch(error){
      notice(t('spawn.ops.taskFailed',{error:error.message}),true);
    }
  });

  $('feed').addEventListener('click',event=>{
    const fav=event.target.closest('[data-fav-mob]');
    if(fav){
      favoriteMobs=toggleFavoriteMob(favoriteMobs,fav.dataset.favMob);
      saveFavoriteMobs(favoriteMobs);
      renderFeed();
      return;
    }
    const drop=event.target.closest('[data-drops]');
    if(drop){
      const target=events.find(item=>item.key===drop.dataset.key);
      if(target)openDrops(target);
    }
  });
  $('close-drops').addEventListener('click',()=>$('drops-dialog').close());
  $('drops-dialog').addEventListener('click',event=>{
    if(event.target===$('drops-dialog'))$('drops-dialog').close();
  });

  $('restart-toggle').addEventListener('click',()=>toggleRestarts());
  $('close-restarts').addEventListener('click',()=>toggleRestarts(false));
  document.addEventListener('click',event=>{
    if(!restartOpen)return;
    if(event.target.closest('#restarts')||event.target.closest('#restart-toggle'))return;
    toggleRestarts(false);
  });
  for(const id of ['rule-dialog','stats-dialog','ops-dialog']){
    const dialog=$(id);
    dialog.addEventListener('click',event=>{
      if(event.target===dialog)dialog.close();
    });
  }

  bindRuleEditorEvents();
}

function updateRelativeTimes(){
  const lang=getLang();
  for(const node of document.querySelectorAll('[data-restart-time]')){
    node.title=`${formatDateTime(node.dataset.restartTime,lang)} · ${formatRelative(node.dataset.restartTime,lang)}`;
  }
  for(const node of document.querySelectorAll('[data-killed-at]')){
    node.textContent=` · ${t('spawn.deadAt',{time:formatRelative(node.dataset.killedAt,lang)})}`;
  }
}

async function init(){
  try{
    const catalogUrl=__CATALOG_URL__;
    const response=await fetch(catalogUrl);
    if(!response.ok)throw new Error(`Catalog HTTP ${response.status}`);
    const rawCatalog=await response.json();
    catalog=indexCatalog(rawCatalog);
    settings=loadSettings(catalog,validateRule);
    quick=quickFiltersFromStorage();
    favoriteMobs=favoriteMobsFromStorage();

    populateQuickSelects();
    writeQuickToInputs();
    $('only-alive').checked=settings.onlyAlive;
    $('only-matches').checked=settings.onlyMatches;

    renderIcon($('restart-fab-cue'),ChevronLeft,14);
    bindLangSwitches();
    document.title=t('spawn.title');
    bindEvents();

    renderNotificationButton();
    renderRules();
    renderRestarts();
    renderFeed();
    renderConnection();
    updateRelativeTimes();

    if('serviceWorker' in navigator){
      navigator.serviceWorker.register('sw.js').catch(()=>{});
    }
    connect();
    setInterval(updateRelativeTimes,30000);
    setInterval(()=>{if(!streamConnected)renderConnection()},5000);

    onLangChange(()=>{
      document.title=t('spawn.title');
      renderNotificationButton();
      renderRules();
      renderFeed();
      renderRestarts();
      renderConnection();
      if(statsData)renderStats();
      if($('ops-dialog').open)renderOps();
      if($('rule-dialog').open){
        $('rule-title').textContent=t(editingRuleId?'spawn.ruleEditTitle':'spawn.ruleAddTitle');
        renderRuleEditor();
      }
      updateRelativeTimes();
    });
  }catch(error){
    console.error(error);
    notice(t('spawn.pageLoadFailed'),true);
  }
}

if(typeof document!=='undefined')init();
