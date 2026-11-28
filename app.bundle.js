'use strict';
/* =======================================================================
   교목 하자조사 도구 v20
   - v19 대비: 페이지 이미지 LRU(먹통 1위 원인 제거) / 되돌리기 경량화 /
     라이브러리 로컬 내장(오프라인) / 렌더 프레임 제한 / 저장소 IndexedDB 이전 /
     Supabase 로그인 + 계정별 클라우드 동기화
   ======================================================================= */

var DBN='tds_v20_db', DBVER=1;
var OLD_LS='tds_v16', OLD_DBN='tds_v16_db';
var TYPES=['고사','반고사','기울음·도복','병충해','수형불량','지주목 불량','결주','기타'];
var PAGE_CACHE_MAX=2;          /* 동시에 메모리에 두는 도면 페이지 수 */
var RENDER_MAX_W=4400;         /* PDF 래스터화 최대 폭 */
var HISTORY_MAX=20;
var MAX_PAGES=20;

var SEED=[
['꽝꽝나무','2','2','','','10'],['당종려','3','','','','39'],['에메랄드그린','2','1','','','230'],
['소나무(조형)','','','','50','80'],['소나무(조형)','','','','40','45'],['소나무(조형)','','','','30','14'],
['애기동백나무','3','1','','','5'],['은목서','5','5','','','3'],['은목서','2','1','','','90'],
['에메랄드골드','4','2','','','15'],['전나무','2','1','','','32'],['홍가시나무','2','1','','','140'],
['황칠나무','3','2','','','10'],['개회나무','4','','','15','15'],['꽃사과','4','','','10','31'],
['느티나무','5','','','15','10'],['대왕참나무','5','','','30','17'],['매화나무','','','','30','1'],
['매화나무','4','','','10','31'],['모과나무','','','','30','13'],['모과나무','4','','','15','15'],
['목련','','','','30','2'],['배롱나무','','','','30','2'],['배롱나무','3','','','8','25'],
['산딸나무','4','','','15','41'],['산수유','3','','','9','79'],['산수유','','','','30','14'],
['석류나무','','','','30','22'],['석류나무','3','','','8','6'],['왕벚나무','5','','20','','4'],
['왕벚나무','4','','15','','39'],['왕벚나무','4','','10','','12'],['이팝나무','','','','30','6'],
['이팝나무','5','','','20','109'],['중국단풍','4','','','15','25'],['참나무','','','','40','1'],
['청단풍','3','','','10','68'],['청단풍','','','','30','82'],['청단풍','5','','','20','94'],
['칠엽수','4','','','15','28'],['팽나무','','','','70','2'],['팽나무','','','','60','26'],
['팽나무','','','','50','13'],['팽나무','','','','40','3']
];

var S=null, curPage=1, UID=null, USER_LABEL='', USER_NAME='', LOCAL_ONLY=false;
var view={s:0.3,tx:0,ty:0};
var selNo=null, selItem=0, lastMarkT=0, createdStack=[], pdfMem=null;
var deviceQueue=[];            /* 기기(갤러리)에 아직 안 넘긴 촬영 원본 */
var DEVQ_MAX=12;               /* 메모리 보호: 미저장 촬영본 상한 */
var IS_IOS=/iP(hone|od|ad)/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
var AUTOSAVE_KEY='tds_v20_autosave', DEVNOTE_KEY='tds_v20_devnote';
function autoSaveOn(){try{return localStorage.getItem(AUTOSAVE_KEY)!=='0';}catch(e){return true;}}
function setAutoSave(v){try{localStorage.setItem(AUTOSAVE_KEY,v?'1':'0');}catch(e){}}
function devNoticeSeen(){try{return localStorage.getItem(DEVNOTE_KEY)==='1';}catch(e){return true;}}
function markDevNotice(){try{localStorage.setItem(DEVNOTE_KEY,'1');}catch(e){}}
var isTouchDevice=('ontouchstart' in window)||(navigator.maxTouchPoints>0);
var appMode='mark', pendingLeaderNo=null, pendingPointNo=null, pendingPointItem=0, draftTimer=null;
var undoStates=[], redoStates=[], lastSiteState='', historyReady=false, historyApplying=false;
var cv=null, ctx=null, boxCache=new WeakMap();
var ocrSel=null, ocrView={s:1,tx:0,ty:0,img:null,drag:null};

function $(id){return document.getElementById(id);}
function site(){return S&&S.cur&&S.sites[S.cur]?S.sites[S.cur]:null;}
function today(){var d=new Date(),z=function(n){return (n<10?'0':'')+n;};return d.getFullYear()+'-'+z(d.getMonth()+1)+'-'+z(d.getDate());}
function nowIso(){return new Date().toISOString();}
function uuid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();return 'x'+Date.now()+Math.random().toString(36).slice(2,10);}
function pad3(n){return ('000'+n).slice(-3);}
var toastT=null;
function toast(m){var t=$('toast');t.textContent=m;t.style.display='block';clearTimeout(toastT);toastT=setTimeout(function(){t.style.display='none';},2800);}
function setSaveState(text,kind){var el=$('saveState');if(el){el.textContent=text;el.className=kind||'';}}
function setSyncState(text,kind){var el=$('syncState');if(el){el.textContent=text;el.className=kind||'';}}
var splashT=null;
function hideSplash(){
  var s=$('splash');if(!s||!s.classList.contains('show'))return;
  clearTimeout(splashT);s.classList.add('out');setTimeout(function(){s.className='';s.setAttribute('aria-hidden','true');},430);}
function showSplash(){
  var s=$('splash');if(!s)return;
  s.className='show';s.setAttribute('aria-hidden','false');clearTimeout(splashT);splashT=setTimeout(hideSplash,5200);}

/* ===================== IndexedDB ===================== */
var _db=null;
function db(){return new Promise(function(res,rej){
  if(_db){res(_db);return;}
  var r=indexedDB.open(DBN,DBVER);
  r.onupgradeneeded=function(e){var d=e.target.result;
    ['draw','photo','meta','queue'].forEach(function(s){if(!d.objectStoreNames.contains(s))d.createObjectStore(s);});};
  r.onsuccess=function(e){_db=e.target.result;res(_db);};
  r.onerror=function(e){rej(e.target.error||e);};});}
function iput(st,k,v){return db().then(function(d){return new Promise(function(res,rej){var t=d.transaction(st,'readwrite');t.objectStore(st).put(v,k);t.oncomplete=function(){res();};t.onerror=function(e){rej(e.target.error||e);};});});}
function iget(st,k){return db().then(function(d){return new Promise(function(res,rej){var q=d.transaction(st).objectStore(st).get(k);q.onsuccess=function(){res(q.result);};q.onerror=function(e){rej(e.target.error||e);};});});}
function idel(st,k){return db().then(function(d){return new Promise(function(res,rej){var t=d.transaction(st,'readwrite');t.objectStore(st).delete(k);t.oncomplete=function(){res();};t.onerror=function(e){rej(e.target.error||e);};});});}
function ikeys(st){return db().then(function(d){return new Promise(function(res,rej){var q=d.transaction(st).objectStore(st).getAllKeys();q.onsuccess=function(){res(q.result||[]);};q.onerror=function(e){rej(e.target.error||e);};});});}

/* 계정별 키 네임스페이스 — 한 기기를 여러 사람이 써도 서로 안 섞임 */
function ns(){return (UID||'local')+'|';}
function drawKey(sid,p){return 'd|'+ns()+sid+'|'+p;}
function photoKey(sid,name){return 'p|'+ns()+sid+'|'+name;}
function stateKey(){return 'state|'+ns();}

/* ===================== 공용 ===================== */
function fileToDataURL(f){return new Promise(function(res,rej){var r=new FileReader();r.onload=function(){res(r.result);};r.onerror=rej;r.readAsDataURL(f);});}
function blobToDataURL(v){return (v instanceof Blob)?fileToDataURL(v):Promise.resolve(v);}
function dataURLToBlob(du){if(du instanceof Blob)return du;var p=String(du).split(',');var m=(p[0].match(/:(.*?);/)||[])[1]||'image/jpeg';var b=atob(p[1]||'');var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return new Blob([u],{type:m});}
function loadImg(src){return new Promise(function(res,rej){var im=new Image(),url=(src instanceof Blob)?URL.createObjectURL(src):src;im.onload=function(){if(src instanceof Blob)URL.revokeObjectURL(url);res(im);};im.onerror=function(e){if(src instanceof Blob)URL.revokeObjectURL(url);rej(e);};im.src=url;});}
function decodeBitmap(blob){
  if(window.createImageBitmap){return createImageBitmap(blob).catch(function(){return loadImg(blob);});}
  return loadImg(blob);}
function releaseBitmap(b){try{if(b&&b.close)b.close();}catch(e){}}
function canvasBlob(c,quality){return new Promise(function(res,rej){c.toBlob(function(b){b?res(b):rej(new Error('이미지 압축 실패'));},'image/jpeg',quality||0.72);});}
function shrink(f,maxW,quality){return loadImg(f).then(function(im){var sc=Math.min(1,maxW/im.width);var c=document.createElement('canvas');c.width=Math.max(1,Math.round(im.width*sc));c.height=Math.max(1,Math.round(im.height*sc));c.getContext('2d').drawImage(im,0,0,c.width,c.height);return canvasBlob(c,quality||0.72);});}
async function updateStorageState(){if(!navigator.storage||!navigator.storage.estimate)return;try{var e=await navigator.storage.estimate(),u=e.usage||0,q=e.quota||0,p=q?Math.round(u/q*100):0;$('storageState').textContent='저장공간 '+Math.round(u/1048576)+'MB / '+Math.round(q/1048576)+'MB ('+p+'%)';$('storageState').style.color=p>=85?'#b91c1c':'#64748b';}catch(err){}}
async function requestPersistentStorage(){try{if(navigator.storage&&navigator.storage.persist)await navigator.storage.persist();}catch(e){}updateStorageState();}
function loadScript(src){return new Promise(function(res,rej){var s=document.createElement('script');s.src=src;s.onload=function(){res();};s.onerror=function(e){rej(e);};document.head.appendChild(s);});}
function dlBlob(b,name){var a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=name;a.click();setTimeout(function(){URL.revokeObjectURL(a.href);},8000);}
function userNameFromUser(user){var m=(user&&user.user_metadata)||{};return (m.display_name||m.name||m.nickname||m.full_name||'').trim();}
function defaultAuthor(){return (USER_NAME||'').trim()||'LAKang';}
function siteAuthor(st){return ((st&&st.author)||'').trim()||defaultAuthor();}
function csvEsc(v){v=(v==null)?'':String(v);if(v.indexOf(',')>=0||v.indexOf('"')>=0||v.indexOf('\n')>=0){return '"'+v.split('"').join('""')+'"';}return v;}
function csvText(rows){return '﻿'+rows.map(function(r){return r.map(csvEsc).join(',');}).join('\r\n');}
function dlCsv(rows,name){dlBlob(new Blob([csvText(rows)],{type:'text/csv;charset=utf-8'}),name);}
function fmtSpec(o){var p=[];if(o.H!==''&&o.H!=null)p.push('H'+o.H);if(o.W!==''&&o.W!=null)p.push('W'+o.W);if(o.B!==''&&o.B!=null)p.push('B'+o.B);if(o.R!==''&&o.R!=null)p.push('R'+o.R);return p.join('x');}
function nv(x){if(x===''||x==null)return '';var f=parseFloat(x);return isNaN(f)?String(x).trim():String(f);}
function akey(o){return (o.sp||'')+'|'+nv(o.H)+'|'+nv(o.W)+'|'+nv(o.B)+'|'+nv(o.R);}

/* ===================== 데이터 모델 ===================== */
function v0(x){return (x==null)?'':String(x);}
function normQt(q){return {sp:q.sp||q.species||q.name||'',H:v0(q.H),W:v0(q.W),B:v0(q.B),R:v0(q.R),qty:v0(q.qty!=null?q.qty:(q.count!=null?q.count:(q.n!=null?q.n:'')))};}
function normItem(q){return {sp:q.sp||q.species||'',H:v0(q.H),W:v0(q.W),B:v0(q.B),R:v0(q.R),type:q.type||q.defect||'고사',qty:Math.max(1,Number(q.qty!=null?q.qty:(q.count!=null?q.count:1))||1),memo:q.memo||''};}
function ensureRec(r){
  if(!Array.isArray(r.items)||!r.items.length)r.items=[normItem(r)];else r.items=r.items.map(normItem);
  if(!Array.isArray(r.points)||!r.points.length)r.points=[{x:Number(r.x)||0,y:Number(r.y)||0,item:0}];
  r.points=r.points.map(function(p){return {x:Number(p.x)||0,y:Number(p.y)||0,item:Math.max(0,Math.min(r.items.length-1,Number(p.item)||0))};});
  if(!Array.isArray(r.photos))r.photos=[];
  r.ph=r.photos.length;
  r.x=r.points[0].x;r.y=r.points[0].y;syncLegacy(r);return r;}
function syncLegacy(r){if(!r.items||!r.items.length)return;var q=r.items[0];r.sp=q.sp;r.H=q.H;r.W=q.W;r.B=q.B;r.R=q.R;r.type=q.type;r.memo=q.memo;r.qty=r.items.reduce(function(n,it){return n+(Number(it.qty)||0);},0)||1;}
function recItems(r){ensureRec(r);return r.items;}
function recPoints(r){ensureRec(r);return r.points;}
function itemAt(r,n){var a=recItems(r);return a[Math.max(0,Math.min(a.length-1,n||0))];}
function itemText(q){return (q.sp||'미입력')+' '+(fmtSpec(q)||'-')+' '+(q.type||'고사')+' ('+(Number(q.qty)||1)+')';}
function recQty(r){return recItems(r).reduce(function(n,q){return n+(Number(q.qty)||0);},0);}
function normMarker(m){
  m=m||{};
  var point=Math.max(20,Math.min(250,Number(m.point)||100));
  var label=Math.max(20,Math.min(120,Number(m.label)||65));
  return {point:point,label:label,pointColor:m.pointColor||'#d90429',boxColor:m.boxColor||'#d90429'};}
function normRec(r,i){
  var n={no:(r.no!=null?r.no:(r.num!=null?r.num:i+1)),sp:r.sp||r.species||'',H:v0(r.H),W:v0(r.W),B:v0(r.B),R:v0(r.R),
    type:r.type||r.defect||'고사',qty:Number(r.qty!=null?r.qty:(r.count!=null?r.count:1))||1,memo:r.memo||'',
    page:r.page||1,x:Number(r.x)||0,y:Number(r.y)||0,lx:(r.lx!=null?Number(r.lx):160),ly:(r.ly!=null?Number(r.ly):-120),
    photos:Array.isArray(r.photos)?r.photos.slice():[],items:r.items,points:r.points};
  return ensureRec(n);}
function normSite(st,id){
  return {id:id,name:st.name||('현장'+id),date:st.date||st.surveyDate||'',pages:st.pages||st.pageCount||0,
    author:st.author||st.writer||st.createdBy||'',
    qt:(st.qt||st.qtable||st.table||[]).map(normQt),
    recs:(st.recs||st.records||[]).map(function(r,i){return normRec(r,i);}),
    marker:normMarker(st.marker||st.markerSettings||st.markerSizes||{}),
    updated:st.updated||nowIso(),dirty:st.dirty!==false};}
function normalizeAll(){if(!S||!S.sites)return;Object.keys(S.sites).forEach(function(k){S.sites[k]=normSite(S.sites[k],k);});}

/* ===================== 저장 (IndexedDB, 디바운스) ===================== */
var persistT=null, persistPending=false;
function touchSite(){var st=site();if(st){st.updated=nowIso();st.dirty=true;}}
function save(){                       /* 값 변경 저장 (되돌리기 기록 없음) */
  touchSite();schedulePersist();}
function saveH(){                      /* 구조 변경 저장 (되돌리기 기록 남김) */
  pushHistory();touchSite();schedulePersist();}
function saveQuiet(){schedulePersist();} /* 현장 내용 변경 아님 (사진 카운트 등) */
function schedulePersist(){
  persistPending=true;setSaveState('저장 중…','busy');
  clearTimeout(persistT);persistT=setTimeout(function(){persistNow();},400);}
async function persistNow(){
  clearTimeout(persistT);
  if(!S)return true;
  try{
    await iput('meta',stateKey(),JSON.stringify(S));
    persistPending=false;
    setSaveState('저장됨 '+new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'}),'');
    scheduleSync();
    return true;
  }catch(e){setSaveState('저장 실패','err');toast('기록 저장 실패: 기기 저장공간을 확인하세요');return false;}}

/* ===================== 되돌리기 (현재 현장만, 경량) ===================== */
function siteSnap(){var st=site();if(!st)return '';return JSON.stringify({id:S.cur,qt:st.qt,recs:st.recs,pages:st.pages,date:st.date,name:st.name,author:st.author,marker:st.marker});}
function updateHistoryButtons(){var u=$('btnUndo'),r=$('btnRedo');if(u)u.disabled=!undoStates.length;if(r)r.disabled=!redoStates.length;}
function initHistory(){undoStates=[];redoStates=[];lastSiteState=siteSnap();historyReady=true;updateHistoryButtons();}
function pushHistory(){
  if(!historyReady||historyApplying)return;
  var cur=siteSnap();
  if(cur&&cur!==lastSiteState){undoStates.push(lastSiteState);if(undoStates.length>HISTORY_MAX)undoStates.shift();redoStates=[];}
  lastSiteState=cur;updateHistoryButtons();}
async function applySnap(raw){
  if(!raw)return;
  var o=null;try{o=JSON.parse(raw);}catch(e){return;}
  if(!o.id||!S.sites[o.id]){toast('되돌릴 현장을 찾을 수 없습니다');return;}
  historyApplying=true;
  try{
    if(S.cur!==o.id){S.cur=o.id;refreshSiteSel();}
    var st=S.sites[o.id];
    st.qt=(o.qt||[]).map(normQt);
    st.recs=(o.recs||[]).map(function(r,i){return normRec(r,i);});
    st.pages=o.pages||0;st.date=o.date||'';st.name=o.name||st.name;st.marker=normMarker(o.marker||st.marker);
    st.updated=nowIso();st.dirty=true;
    boxCache=new WeakMap();
    createdStack=[];pendingLeaderNo=null;pendingPointNo=null;$('leaderCancel').style.display='none';
    if(curPage>(st.pages||1))curPage=Math.max(1,st.pages||1);
    selNo=null;$('panel').style.display='none';
    lastSiteState=siteSnap();
    await persistNow();
    renderAll();
    if($('mQt').style.display==='flex')renderQt();
  }finally{historyApplying=false;updateHistoryButtons();}}
async function undoHistory(){
  if(historyApplying)return;clearTimeout(draftTimer);applyPanelDraft();
  if(!undoStates.length){toast('이전 작업이 없습니다');return;}
  var cur=siteSnap();redoStates.push(cur);
  await applySnap(undoStates.pop());toast('이전 작업으로 돌아왔습니다');}
async function redoHistory(){
  if(historyApplying)return;clearTimeout(draftTimer);applyPanelDraft();
  if(!redoStates.length){toast('이후 작업이 없습니다');return;}
  var cur=siteSnap();undoStates.push(cur);if(undoStates.length>HISTORY_MAX)undoStates.shift();
  await applySnap(redoStates.pop());toast('이후 작업을 다시 적용했습니다');}

/* ===================== 넘버링 ===================== */
function usedNos(){var u={};site().recs.forEach(function(r){u[r.no]=1;});return u;}
function nextNo(){var u=usedNos();var i=1;while(u[i])i++;return i;}
function recByNo(no){var rs=site().recs;for(var i=0;i<rs.length;i++)if(rs[i].no===no)return rs[i];return null;}

/* ===================== 페이지 이미지 캐시 (먹통 1위 원인 해결) =====================
   v19는 도면 전 페이지를 디코딩한 채로 들고 있어 20페이지면 300MB 이상을 점유했다.
   여기서는 압축 blob만 저장소에 두고, 화면에 필요한 최대 2페이지만 디코딩해 보관한다. */
var pageCache=new Map(), pageLoading=new Map();
function cacheGet(p){var b=pageCache.get(p);if(b){pageCache.delete(p);pageCache.set(p,b);}return b;}
function cachePut(p,bmp){
  pageCache.set(p,bmp);
  while(pageCache.size>PAGE_CACHE_MAX){var oldest=pageCache.keys().next().value;releaseBitmap(pageCache.get(oldest));pageCache.delete(oldest);}}
function cacheClear(){pageCache.forEach(function(b){releaseBitmap(b);});pageCache.clear();pageLoading.clear();}
async function drawBlob(p){
  var st=site();if(!st)return null;
  var k=drawKey(st.id,p);
  var b=await iget('draw',k);
  if(b)return (b instanceof Blob)?b:dataURLToBlob(b);
  b=await pullDrawFromCloud(st.id,p);
  if(b){try{await iput('draw',k,b);}catch(e){}}
  return b;}
function getPageSync(p){return cacheGet(p);}
function ensurePage(p){
  if(pageCache.has(p))return Promise.resolve(cacheGet(p));
  if(pageLoading.has(p))return pageLoading.get(p);
  var pr=(async function(){
    try{
      var b=await drawBlob(p);
      if(!b)return null;
      var bmp=await decodeBitmap(b);
      cachePut(p,bmp);
      return bmp;
    }catch(e){return null;}
    finally{pageLoading.delete(p);}
  })();
  pageLoading.set(p,pr);return pr;}
async function withPage(p,fn){                 /* 내보내기용: 쓰고 바로 놓아준다 */
  var had=pageCache.has(p);
  var bmp=await ensurePage(p);
  if(!bmp)return null;
  try{return await fn(bmp);}
  finally{if(!had&&pageCache.size>=PAGE_CACHE_MAX){releaseBitmap(pageCache.get(p));pageCache.delete(p);}}}

/* ===================== 도면 렌더 ===================== */
function displayRatio(){var st=$('stage');return Math.min(window.devicePixelRatio||1,Math.sqrt(16000000/Math.max(1,st.clientWidth*st.clientHeight)));}
function syncViewportLayout(){
  var tb=$('toolbar'),st=$('stage');if(!tb||!st)return;
  document.documentElement.style.setProperty('--toolbar-h',Math.ceil(tb.getBoundingClientRect().height)+'px');
}
function resize(){syncViewportLayout();var st=$('stage');var dpr=displayRatio();cv.width=Math.round(st.clientWidth*dpr);cv.height=Math.round(st.clientHeight*dpr);draw();}
function circledNo(n){n=Number(n)||0;if(n>=1&&n<=20)return String.fromCodePoint(0x2460+n-1);if(n>=21&&n<=35)return String.fromCodePoint(0x3251+n-21);if(n>=36&&n<=50)return String.fromCodePoint(0x32B1+n-36);return String(n);}
function leaderItemText(q){return (q.sp||'미입력')+' '+(fmtSpec(q)||'-')+' '+(Number(q.qty)||1)+'주';}
function drawnBadgeNo(n){return Number(n)>50;}
function labelLines(r){var a=recItems(r);return a.map(function(q,i){return (i===0?(drawnBadgeNo(r.no)?'':circledNo(r.no)+' '):'　 ')+leaderItemText(q);});}
var MARKER_COLORS=['#d90429','#2563eb','#16a34a','#f59e0b','#7c3aed','#111827','#ffffff'];
function markerSettings(){
  var st=site(),old=(S&&S.markerSizes)||{};
  if(st&&!st.marker)st.marker=normMarker(old);
  return normMarker((st&&st.marker)||old);}
function markerColorButton(target,color,active){
  return '<button type="button" class="colorChip'+(active?' active':'')+'" data-color-target="'+target+'" data-color="'+color+'" title="'+color+'"><span class="colorDot" style="background:'+color+'"></span></button>';}
function renderPalette(id,target,active){
  var el=$(id);if(!el)return;
  el.innerHTML=MARKER_COLORS.map(function(c){return markerColorButton(target,c,c.toLowerCase()===String(active).toLowerCase());}).join('');}
function renderMarkerSizes(){
  var sizes=markerSettings();
  $('pointSize').value=sizes.point;$('pointSizeValue').value=sizes.point+'%';
  $('labelSize').value=sizes.label;$('labelSizeValue').value=sizes.label+'%';
  renderPalette('pointColors','pointColor',sizes.pointColor);
  renderPalette('boxColors','boxColor',sizes.boxColor);
  if($('markerPreview')){
    $('markerPreview').style.setProperty('--point-color',sizes.pointColor);
    $('markerPreview').style.setProperty('--box-color',sizes.boxColor);}}
/* measureText 결과 캐시 — v19는 손가락 움직임 한 번마다 마커 수 × 줄 수 만큼 재측정했다 */
function labelBox(x,r){
  var scale=markerSettings().label/100;
  var ls=labelLines(r),sig=scale+'|'+r.no+'|'+ls.join('');
  var c=boxCache.get(r);
  if(c&&c.sig===sig)return c.box;
  var font='600 '+(28*scale)+'px Pretendard, sans-serif';
  x.save();x.font=font;var w=0,badgeW=0;
  if(drawnBadgeNo(r.no))badgeW=Math.max(32*scale,x.measureText(String(r.no)).width+14*scale);
  for(var i=0;i<ls.length;i++){
    var lineW=x.measureText(ls[i]).width;
    if(i===0&&badgeW)lineW+=badgeW+8*scale;
    w=Math.max(w,lineW);}
  x.restore();
  var box={lines:ls,w:w+28*scale,h:(ls.length*38+18)*scale,scale:scale,font:font};
  boxCache.set(r,{sig:sig,box:box});return box;}
function invalidateBox(r){boxCache.delete(r);}
function drawNoBadge(x,no,cx,cy,scale,color){
  var txt=String(no),oldFont=x.font,px=(oldFont.match(/(\d+(?:\.\d+)?)px/)||[])[1],badgeFont=oldFont;
  if(px)badgeFont=oldFont.replace(/(\d+(?:\.\d+)?)px/,Math.max(9,Number(px)*0.62)+'px');
  x.font=badgeFont;
  var r=Math.max(10*scale,x.measureText(txt).width/2+4*scale);
  x.save();x.lineWidth=Math.max(1.5,2.4*scale);x.strokeStyle=color;x.fillStyle='rgba(255,255,255,.98)';
  x.beginPath();x.arc(cx+r,cy,r,0,6.2832);x.fill();x.stroke();
  x.fillStyle=color;x.textAlign='center';x.textBaseline='middle';x.fillText(txt,cx+r,cy);x.restore();x.font=oldFont;
  return r*2;}
function paintMarkers(x,p,interactive){
  var sizes=markerSettings();
  var rs=site().recs.filter(function(r){return r.page===p;});
  for(var i=0;i<rs.length;i++){
    var r=ensureRec(rs[i]);var sel=interactive&&r.no===selNo,pointCol=sizes.pointColor,boxCol=sizes.boxColor;
    var lx=r.x+r.lx,ly=r.y+r.ly,pts=recPoints(r),box=labelBox(x,r),bx=lx-box.w/2,by=ly-box.h/2;
    x.strokeStyle=boxCol;x.lineWidth=(sel?6:4)*box.scale;
    pts.forEach(function(pt,j){
      if(j<pts.length-1){x.beginPath();x.moveTo(pt.x,pt.y);x.lineTo(pts[j+1].x,pts[j+1].y);x.stroke();}
      x.fillStyle=pointCol;x.beginPath();x.arc(pt.x,pt.y,6*sizes.point/100,0,6.2832);x.fill();});
    var lastPt=pts[pts.length-1];x.beginPath();x.moveTo(lastPt.x,lastPt.y);x.lineTo(lx,ly);x.stroke();
    x.fillStyle='rgba(255,255,255,.96)';x.fillRect(bx,by,box.w,box.h);
    x.strokeStyle=boxCol;x.lineWidth=(sel?7:5)*box.scale;x.strokeRect(bx,by,box.w,box.h);
    x.fillStyle=boxCol;x.font=box.font;x.textAlign='left';x.textBaseline='middle';
    box.lines.forEach(function(s,j){
      var tx=bx+14*box.scale,ty=by+(28+j*38)*box.scale;
      if(j===0&&drawnBadgeNo(r.no)){tx+=drawNoBadge(x,r.no,tx,ty,box.scale,boxCol)+8*box.scale;x.font=box.font;x.textAlign='left';x.textBaseline='middle';x.fillStyle=boxCol;}
      x.fillText(s,tx,ty);});}}
/* rAF 병합 — v19는 pointermove 한 번마다 전체 재그리기를 했다 */
var drawReq=false;
function draw(){if(drawReq)return;drawReq=true;requestAnimationFrame(function(){drawReq=false;_draw();});}
function _draw(){
  if(!cv||!S||!site())return;
  var dpr=displayRatio();
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,cv.width/dpr,cv.height/dpr);
  var img=getPageSync(curPage);
  var st=site();
  if(!img){
    $('hint').style.display='flex';
    $('hint').textContent=(st&&st.pages)?'도면 페이지 '+curPage+' 불러오는 중…':'[① 도면 열기]로 도면(PDF/이미지)을 열어 주세요 — 한 번 열면 기기에 저장되고 서버에도 백업됩니다';
    if(st&&st.pages&&curPage<=st.pages)ensurePage(curPage).then(function(b){if(b){if(!view._fit){fitView();view._fit=true;}else draw();}});
    return;}
  $('hint').style.display='none';
  ctx.save();ctx.translate(view.tx,view.ty);ctx.scale(view.s,view.s);
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(img,0,0);paintMarkers(ctx,curPage,true);ctx.restore();}
function fitView(){
  var img=getPageSync(curPage);if(!img){ensurePage(curPage).then(function(b){if(b)fitView();});return;}
  var st=$('stage');var s=Math.min(st.clientWidth/img.width,st.clientHeight/img.height)*0.98;
  view.s=s;view.tx=(st.clientWidth-img.width*s)/2;view.ty=(st.clientHeight-img.height*s)/2;view._fit=true;draw();}
function toImg(cx,cy){return {x:(cx-view.tx)/view.s,y:(cy-view.ty)/view.s};}
function hitTest(ip){
  var rs=site().recs.filter(function(r){return r.page===curPage;});
  for(var i=rs.length-1;i>=0;i--){var r=ensureRec(rs[i]),lx=r.x+r.lx,ly=r.y+r.ly,b=labelBox(ctx,r);
    if(ip.x>=lx-b.w/2-8&&ip.x<=lx+b.w/2+8&&ip.y>=ly-b.h/2-8&&ip.y<=ly+b.h/2+8)return {t:'label',r:r};}
  for(var j=rs.length-1;j>=0;j--){var r2=ensureRec(rs[j]),pts=recPoints(r2);
    for(var k=pts.length-1;k>=0;k--)if(Math.hypot(ip.x-pts[k].x,ip.y-pts[k].y)<26)return {t:'marker',r:r2,pi:k};}
  return null;}

/* ===================== 포인터 ===================== */
var ptrs=new Map(), gest=null;
function pointerPos(e){var b=cv.getBoundingClientRect();return {x:e.clientX-b.left,y:e.clientY-b.top};}
function setMode(mode){
  appMode=mode;pendingLeaderNo=null;pendingPointNo=null;
  $('modeMark').classList.toggle('active',mode==='mark');$('modePan').classList.toggle('active',mode==='pan');
  $('leaderCancel').style.display='none';
  $('modeHint').textContent=mode==='mark'?(isTouchDevice?'한 손가락 입력 · 두 손가락 이동/확대':'도면을 클릭해 하자를 입력하세요'):'두 손가락 이동 · 확대';
  cv.style.cursor=mode==='mark'?'crosshair':'grab';}
function bindCanvas(){
  cv.addEventListener('pointerdown',function(e){
    e.preventDefault();var pp=pointerPos(e);try{cv.setPointerCapture(e.pointerId);}catch(er){}ptrs.set(e.pointerId,pp);
    if(ptrs.size===2){var pv=Array.from(ptrs.values());
      gest={t:'pinch',d:Math.hypot(pv[0].x-pv[1].x,pv[0].y-pv[1].y),mid:{x:(pv[0].x+pv[1].x)/2,y:(pv[0].y+pv[1].y)/2},s:view.s,tx:view.tx,ty:view.ty};return;}
    var ip=toImg(pp.x,pp.y);var forced=pendingLeaderNo!=null||pendingPointNo!=null;
    var touchPanOnly=e.pointerType==='touch'&&appMode==='pan';
    var hit=(forced||touchPanOnly)?null:hitTest(ip),t=forced?'mark':(hit?hit.t:(touchPanOnly?'touchwait':(appMode==='pan'?'pan':'mark')));
    gest={t:t,rec:hit?hit.r:null,pi:hit&&hit.pi!=null?hit.pi:0,sx:pp.x,sy:pp.y,tx:view.tx,ty:view.ty,moved:false,ip:ip,
      olx:hit?hit.r.lx:0,oly:hit?hit.r.ly:0,
      ox:hit&&hit.pi!=null?recPoints(hit.r)[hit.pi].x:(hit?hit.r.x:0),
      oy:hit&&hit.pi!=null?recPoints(hit.r)[hit.pi].y:(hit?hit.r.y:0)};});
  cv.addEventListener('pointermove',function(e){
    if(!ptrs.has(e.pointerId))return;var pp=pointerPos(e);ptrs.set(e.pointerId,pp);
    if(gest&&gest.t==='pinch'&&ptrs.size===2){
      var pv=Array.from(ptrs.values());var d=Math.hypot(pv[0].x-pv[1].x,pv[0].y-pv[1].y);if(gest.d<1)return;
      var k=d/gest.d;var ns2=Math.min(8,Math.max(0.04,gest.s*k));
      var mid={x:(pv[0].x+pv[1].x)/2,y:(pv[0].y+pv[1].y)/2};
      var ipx=(gest.mid.x-gest.tx)/gest.s,ipy=(gest.mid.y-gest.ty)/gest.s;
      view.s=ns2;view.tx=mid.x-ipx*ns2;view.ty=mid.y-ipy*ns2;draw();return;}
    if(!gest||gest.t==='pinch'||gest.t==='touchwait')return;
    var dx=pp.x-gest.sx,dy=pp.y-gest.sy;if(Math.abs(dx)+Math.abs(dy)>9)gest.moved=true;
    if(gest.t==='pan'&&gest.moved){view.tx=gest.tx+dx;view.ty=gest.ty+dy;draw();}
    else if(gest.t==='label'&&gest.moved){gest.rec.lx=gest.olx+dx/view.s;gest.rec.ly=gest.oly+dy/view.s;draw();}
    else if(gest.t==='marker'&&gest.moved){var pt=recPoints(gest.rec)[gest.pi];pt.x=gest.ox+dx/view.s;pt.y=gest.oy+dy/view.s;
      if(gest.pi===0){gest.rec.x=pt.x;gest.rec.y=pt.y;}draw();}});
  function up(e){
    ptrs.delete(e.pointerId);
    if(gest&&gest.t==='pinch'){if(ptrs.size<2)gest=null;return;}
    if(!gest)return;var g=gest;gest=null;
    if(g.moved){if(g.t==='label'||g.t==='marker')saveH();return;}
    if(g.t==='label'||g.t==='marker'){selNo=g.rec.no;openPanel(g.rec);draw();return;}
    if(g.t==='mark')handleMarkTap(g.ip);}
  cv.addEventListener('pointerup',up);
  cv.addEventListener('pointercancel',function(e){ptrs.delete(e.pointerId);gest=null;});
  cv.addEventListener('wheel',function(e){
    e.preventDefault();var k=e.deltaY<0?1.12:(1/1.12);var ns2=Math.min(8,Math.max(0.04,view.s*k));
    var ix=(e.offsetX-view.tx)/view.s,iy=(e.offsetY-view.ty)/view.s;
    view.tx=e.offsetX-ix*ns2;view.ty=e.offsetY-iy*ns2;view.s=ns2;draw();},{passive:false});}

function handleMarkTap(ip){
  if(pendingPointNo!=null){
    var ar=recByNo(pendingPointNo),ai=pendingPointItem;pendingPointNo=null;
    $('leaderCancel').style.display='none';$('modeHint').textContent='도면을 클릭해 하자를 입력하세요';
    if(ar){var had=recPoints(ar).some(function(p){return p.item===ai;});
      recPoints(ar).push({x:Math.round(ip.x),y:Math.round(ip.y),item:ai});
      var aq=itemAt(ar,ai);
      if(had)aq.qty=(Number(aq.qty)||0)+1;else aq.qty=Math.max(1,Number(aq.qty)||1);
      syncLegacy(ar);invalidateBox(ar);saveH();selNo=ar.no;selItem=ai;renderAll();openPanel(ar);
      toast('No.'+ar.no+' 하자 위치 추가됨 — 수량 '+aq.qty+'주');}
    return;}
  if(pendingLeaderNo!=null){
    var pr=recByNo(pendingLeaderNo);pendingLeaderNo=null;
    $('leaderCancel').style.display='none';$('modeHint').textContent='도면을 클릭해 하자를 입력하세요';
    if(pr){pr.lx=Math.round(ip.x-pr.x);pr.ly=Math.round(ip.y-pr.y);saveH();selNo=pr.no;renderAll();openPanel(pr);
      toast('인출선 위치 저장됨 — 내용을 입력하세요');}
    return;}
  tryCreate(ip);}
function tryCreate(ip){
  var img=getPageSync(curPage);if(!img)return;
  if(ip.x<0||ip.y<0||ip.x>img.width||ip.y>img.height)return;
  if(!site().date){showDate();return;}
  var now=Date.now();if(now-lastMarkT<600)return;lastMarkT=now;
  var no=nextNo(),px=Math.round(ip.x),py=Math.round(ip.y);
  var r={no:no,sp:'',H:'',W:'',B:'',R:'',type:'고사',qty:1,memo:'',page:curPage,x:px,y:py,lx:180,ly:-130,
    photos:[],items:[{sp:'',H:'',W:'',B:'',R:'',type:'고사',qty:1,memo:''}],points:[{x:px,y:py,item:0}]};
  site().recs.push(r);createdStack.push(no);selNo=no;selItem=0;saveH();renderAll();
  if(isTouchDevice){pendingLeaderNo=no;$('leaderCancel').style.display='inline-block';
    $('modeHint').textContent='이제 인출선 표기가 놓일 위치를 누르세요';
    toast('하자 위치 저장됨 — 인출선 표기 위치를 한 번 더 누르세요');}
  else openPanel(r);}

/* ===================== 입력 패널 ===================== */
function spList(){var seen={},out=[];site().qt.forEach(function(q){if(q.sp&&!seen[q.sp]){seen[q.sp]=1;out.push(q.sp);}});return out;}
function buildSp(r){
  var sel=$('fSp');sel.innerHTML='';
  var o0=document.createElement('option');o0.value='';o0.textContent='— 수종 선택 —';sel.appendChild(o0);
  var list=spList();if(r.sp&&list.indexOf(r.sp)<0)list.push(r.sp);
  list.forEach(function(sp){var o=document.createElement('option');o.value=sp;o.textContent=sp;sel.appendChild(o);});
  sel.value=r.sp||'';}
function buildSpec(r){
  var sel=$('fSpec');sel.innerHTML='';
  var o0=document.createElement('option');o0.value='-1';o0.textContent='— 규격 선택 (직접입력 가능) —';sel.appendChild(o0);
  var sp=$('fSp').value;var match='-1';
  site().qt.forEach(function(q,i){if(q.sp!==sp)return;
    var o=document.createElement('option');o.value=String(i);o.textContent=fmtSpec(q)+' ('+q.qty+'주)';sel.appendChild(o);
    if(akey(q)===akey({sp:sp,H:r.H,W:r.W,B:r.B,R:r.R}))match=String(i);});
  sel.value=match;}
function renderItemSelect(r){
  var s=$('fItem'),a=recItems(r);s.innerHTML='';
  a.forEach(function(q,i){var o=document.createElement('option');o.value=String(i);o.textContent=(i+1)+'. '+itemText(q);s.appendChild(o);});
  selItem=Math.max(0,Math.min(a.length-1,selItem));s.value=String(selItem);}
function updateDeviceSaveButton(){
  var n=deviceQueue.length,show=n>0;
  var b=$('btnSaveDevice');
  if(b){b.style.display=show?'block':'none';b.textContent='📱 촬영본 '+n+'장 사진첩에 저장';}
  var h=$('deviceSaveHint');
  if(h){h.style.display=show?'block':'none';h.textContent=IS_IOS
    ?'공유창이 열리면 [이미지 저장]을 누르세요 — 사진첩에 들어갑니다.'
    :'다운로드 폴더에 저장되며 갤러리의 Download 앨범에서 보입니다.';}
  var c=$('devChip');
  if(c){c.style.display=show?'inline-block':'none';c.textContent='📱 미저장 '+n+'장';}
  var t=$('autoSaveTgl');if(t)t.checked=autoSaveOn();}
function openPanel(r){
  ensureRec(r);selNo=r.no;selItem=Math.max(0,Math.min(recItems(r).length-1,selItem));
  var q=itemAt(r,selItem);
  $('panel').style.display='block';
  $('pTitle').textContent='No.'+r.no+' 하자 입력 · 위치 '+recPoints(r).length+'개';
  $('fNo').value=r.no;
  renderItemSelect(r);buildSp(q);buildSpec(q);
  $('fH').value=q.H;$('fW').value=q.W;$('fB').value=q.B;$('fR').value=q.R;
  $('fType').value=q.type;$('fQty').value=q.qty;$('fMemo').value=q.memo;
  $('phCnt').textContent=r.photos.length;
  $('phRule').textContent='사진파일명 규칙: '+pad3(r.no)+'_수종_규격_1.jpg (자동 저장분은 사진대지에 포함)';
  updateDeviceSaveButton();draw();}
function applyPanelDraft(){
  var r=selNo!=null&&site()?recByNo(selNo):null;
  if(!r||$('panel').style.display==='none')return false;
  var q=itemAt(r,selItem);
  q.sp=$('fSp').value;q.H=$('fH').value.trim();q.W=$('fW').value.trim();q.B=$('fB').value.trim();q.R=$('fR').value.trim();
  q.type=$('fType').value;q.qty=Math.max(1,parseInt($('fQty').value,10)||1);q.memo=$('fMemo').value;
  syncLegacy(r);invalidateBox(r);renderItemSelect(r);return true;}
function queueDraftSave(){
  clearTimeout(draftTimer);setSaveState('입력 저장 중…','busy');
  draftTimer=setTimeout(function(){if(applyPanelDraft()){save();renderRecords();renderAgg();draw();}},350);}
function closePanel(){clearTimeout(draftTimer);if(applyPanelDraft())save();$('panel').style.display='none';selNo=null;draw();}
/* 화면에 떠 있는 입력값을 "버리고" 패널을 닫는다.
   서버에서 새 자료를 받아 기록이 통째로 교체될 때 옛 입력값이 덮어쓰지 않도록 반드시 먼저 호출한다. */
function discardPanel(){clearTimeout(draftTimer);$('panel').style.display='none';selNo=null;}
function addItem(){
  var r=recByNo(selNo);if(!r)return;applyPanelDraft();
  recItems(r).push({sp:'',H:'',W:'',B:'',R:'',type:'고사',qty:1,memo:''});
  selItem=r.items.length-1;syncLegacy(r);invalidateBox(r);saveH();openPanel(r);toast('No.'+r.no+'에 수종·규격 항목 추가됨');}
function delItem(){
  var r=recByNo(selNo);if(!r)return;applyPanelDraft();
  if(recItems(r).length<=1){alert('번호에는 수종·규격 항목이 최소 1개 필요합니다.');return;}
  if(!confirm('현재 수종·규격 항목과 그 항목에 추가한 위치를 삭제할까요?'))return;
  var old=selItem,labx=r.x+r.lx,laby=r.y+r.ly;
  r.items.splice(old,1);
  r.points=r.points.filter(function(p){return p.item!==old;}).map(function(p){if(p.item>old)p.item--;return p;});
  if(!r.points.length)r.points=[{x:r.x,y:r.y,item:0}];
  selItem=Math.min(old,r.items.length-1);
  r.x=r.points[0].x;r.y=r.points[0].y;r.lx=labx-r.x;r.ly=laby-r.y;
  syncLegacy(r);invalidateBox(r);saveH();renderAll();openPanel(r);toast('현재 항목 삭제됨');}
function startAddPoint(){
  var r=recByNo(selNo);if(!r)return;applyPanelDraft();save();
  pendingPointNo=r.no;pendingPointItem=selItem;appMode='mark';
  $('modeMark').classList.add('active');$('modePan').classList.remove('active');
  $('leaderCancel').style.display='inline-block';$('modeHint').textContent='도면에서 추가 하자 위치를 누르세요';
  $('panel').style.display='none';cv.style.cursor='crosshair';toast('No.'+r.no+'의 추가 하자 위치를 누르세요');}

/* ---- 촬영본 기기(사진첩) 저장 ----
   웹앱은 DCIM 폴더에 직접 쓸 수 없다. 기기별로 갈 수 있는 최선은 다음 둘뿐이다.
   · 안드로이드/PC : <a download> → 다운로드 폴더에 저장 → 갤러리가 Download 앨범으로 인덱싱 (탭 불필요 = 자동)
   · 아이폰        : 공유창(navigator.share)에서 [이미지 저장] → 사진첩. iOS는 사용자 탭이 반드시 필요하므로
                     여러 장을 모아 두었다가 한 번의 탭으로 전부 저장한다. */
function safeShortName(s){return String(s||'').replace(/[\\/:*?"<>|]/g,'').replace(/\s+/g,'_').slice(0,24);}
function captureFileName(r,seq,src){
  var ext=(src&&src.name&&(src.name.match(/\.[a-z0-9]+$/i)||[])[0])||(((src&&src.type)||'').indexOf('png')>=0?'.png':'.jpg');
  var st=site()||{},q=r?itemAt(r,selItem):null;
  var parts=['교목하자',safeShortName(st.name||'현장'),String(st.date||today()).replace(/-/g,''),'No'+pad3(r?r.no:0)];
  if(q&&q.sp)parts.push(safeShortName(q.sp));
  return parts.join('_')+'_'+seq+ext;}
function namedFile(src,nm){
  try{return new File([src],nm,{type:src.type||'image/jpeg',lastModified:src.lastModified||Date.now()});}
  catch(e){return src;}}
function queueCaptured(r,files){
  var base=(r&&r.photos?r.photos.length:0)+1;
  for(var i=0;i<files.length;i++)deviceQueue.push(namedFile(files[i],captureFileName(r,base+i,files[i])));
  if(deviceQueue.length>DEVQ_MAX){
    deviceQueue=deviceQueue.slice(-DEVQ_MAX);
    toast('미저장 촬영본이 '+DEVQ_MAX+'장을 넘어 오래된 것부터 정리했습니다 — 조사 기록의 사진은 그대로입니다');}
  updateDeviceSaveButton();}
function downloadOne(f){
  return new Promise(function(res){
    var url=URL.createObjectURL(f),a=document.createElement('a');
    a.href=url;a.download=f.name||('교목하자촬영_'+today()+'.jpg');
    a.style.display='none';document.body.appendChild(a);a.click();a.remove();
    setTimeout(function(){URL.revokeObjectURL(url);res();},700);});}
async function downloadAll(list){for(var i=0;i<list.length;i++)await downloadOne(list[i]);}
async function shareAll(list){
  if(!(navigator.share&&navigator.canShare&&navigator.canShare({files:list})))return 'unsupported';
  try{await navigator.share({files:list,title:'교목 하자조사 촬영본'});return 'ok';}
  catch(e){return (e&&e.name==='AbortError')?'cancel':'fail';}}
/* 자동 저장 — 탭 없이 되는 기기(안드로이드/PC)에서만 동작한다 */
async function autoSaveCaptured(){
  if(!autoSaveOn()||!deviceQueue.length)return false;
  if(IS_IOS)return false;                      /* iOS는 공유창 탭이 필수 → 버튼/칩으로 유도 */
  var list=deviceQueue.slice();deviceQueue=[];updateDeviceSaveButton();
  try{await downloadAll(list);}
  catch(e){deviceQueue=list.concat(deviceQueue);updateDeviceSaveButton();toast('기기 저장에 실패했습니다 — [미저장] 칩을 눌러 다시 시도하세요');return false;}
  if(!devNoticeSeen()){markDevNotice();
    toast('촬영본을 기기에 저장했습니다 — "여러 파일 다운로드" 확인창이 뜨면 [허용]을 누르세요');}
  else toast('촬영본 '+list.length+'장 기기 저장됨 (갤러리 → Download 앨범)');
  return true;}
/* 수동 저장 — 모아 둔 촬영본을 한 번에 */
async function saveCapturedToDevice(){
  if(!deviceQueue.length){toast('기기에 저장할 촬영본이 없습니다');return;}
  var list=deviceQueue.slice();
  var r=await shareAll(list);
  if(r==='cancel'){toast('저장이 취소되었습니다 — 촬영본은 그대로 남아 있습니다');return;}
  if(r==='ok'){deviceQueue=[];updateDeviceSaveButton();toast(list.length+'장을 사진첩에 저장했습니다');return;}
  deviceQueue=[];updateDeviceSaveButton();
  try{await downloadAll(list);}
  catch(e){deviceQueue=list.concat(deviceQueue);updateDeviceSaveButton();toast('기기 저장에 실패했습니다 — 다시 시도해 주세요');return;}
  toast(list.length+'장 저장됨 — 갤러리의 Download 앨범을 확인하세요');}

/* ---- 사진 ---- */
async function getPhotoBlob(sid,name){
  var k=photoKey(sid,name);
  var b=await iget('photo',k);
  if(b)return (b instanceof Blob)?b:dataURLToBlob(b);
  b=await pullPhotoFromCloud(sid,name);
  if(b){try{await iput('photo',k,b);}catch(e){}}
  return b;}
async function savePanel(){
  var r=recByNo(selNo);if(!r)return;
  var newNo=parseInt($('fNo').value,10);
  if(!newNo||newNo<1){alert('번호는 1 이상의 숫자여야 합니다.');return;}
  if(newNo!==r.no){
    var u=usedNos();
    if(u[newNo]){alert('No.'+newNo+'은(는) 이미 사용 중입니다. 비어 있는 번호: No.'+nextNo());return;}
    var si=createdStack.indexOf(r.no);if(si>=0)createdStack[si]=newNo;
    r.no=newNo;selNo=newNo;}
  applyPanelDraft();invalidateBox(r);saveH();renderAll();openPanel(r);toast('No.'+r.no+' 저장됨');}
async function delRec(no,silent){
  var r=recByNo(no);if(!r)return false;
  if(!silent&&!confirm('No.'+no+' 기록을 삭제할까요? 번호는 회수되어 다음 마킹에 재사용됩니다.'))return false;
  var sid=site().id;
  for(var i=0;i<r.photos.length;i++){try{await idel('photo',photoKey(sid,r.photos[i]));}catch(e){}
    queueFile('del','photo',sid,r.photos[i]);}
  site().recs=site().recs.filter(function(x){return x.no!==no;});
  if(selNo===no){selNo=null;$('panel').style.display='none';}
  saveH();renderAll();return true;}
async function cleanEmpty(){
  var list=site().recs.filter(function(r){return recItems(r).every(function(q){return !q.sp;});}).map(function(r){return r.no;});
  if(!list.length){toast('미입력 기록이 없습니다');return;}
  if(!confirm('수종 미입력 '+list.length+'건(No.'+list.join(', No.')+')을 삭제하고 번호를 회수할까요?'))return;
  for(var i=0;i<list.length;i++)await delRec(list[i],true);
  toast(list.length+'건 정리 완료');}
async function renumber(){
  var rs=site().recs.slice().sort(function(a,b){return a.no-b.no;});
  if(!rs.length){toast('기록이 없습니다');return;}
  if(!confirm('빈 번호를 당겨 1번부터 순서대로 재정렬할까요?'))return;
  rs.forEach(function(r,i){r.no=i+1;invalidateBox(r);});
  createdStack=[];selNo=null;$('panel').style.display='none';saveH();renderAll();toast('번호 재정렬 완료');}

/* ===================== 집계 ===================== */
function aggregate(){
  var st=site(),rows=[],idx={},ex={};
  st.qt.forEach(function(q){var k=akey(q),n=Number(q.qty)||0;
    if(idx.hasOwnProperty(k)){rows[idx[k]].qty+=n;}
    else{idx[k]=rows.length;rows.push({sp:q.sp,H:q.H,W:q.W,B:q.B,R:q.R,qty:n,def:0});}});
  st.recs.forEach(function(r){recItems(r).forEach(function(q){
    if(!q.sp)return;var k=akey(q);
    if(idx.hasOwnProperty(k))rows[idx[k]].def+=Number(q.qty)||0;
    else{if(!ex[k])ex[k]={sp:q.sp,H:q.H,W:q.W,B:q.B,R:q.R,def:0};ex[k].def+=Number(q.qty)||0;}});});
  return {rows:rows,extra:Object.keys(ex).map(function(k){return ex[k];})};}
function pageAggregate(){
  var st=site(),pages=Math.max(st.pages||0,1),out=[];
  for(var p=1;p<=pages;p++)out.push({page:p,recs:0,qty:0,species:{}});
  st.recs.forEach(function(r){
    var p=Math.max(1,Math.min(pages,Number(r.page)||1)),row=out[p-1];row.recs++;
    recItems(r).forEach(function(q){var n=Number(q.qty)||0;row.qty+=n;if(q.sp)row.species[q.sp]=(row.species[q.sp]||0)+n;});});
  return out;}

/* ===================== 렌더 ===================== */
function refreshSiteSel(){
  var sel=$('siteSel');sel.innerHTML='';
  Object.keys(S.sites).forEach(function(id){var o=document.createElement('option');o.value=id;o.textContent=S.sites[id].name;sel.appendChild(o);});
  sel.value=S.cur;}
function updPageInd(){var st=site();$('pInd').textContent=(st&&st.pages)?(curPage+'/'+st.pages):'—';}
function renderRecords(){
  var tb=$('tRec').querySelector('tbody');tb.innerHTML='';
  var rs=site().recs.slice().sort(function(a,b){return a.no-b.no;});
  $('recMeta').textContent='총 '+rs.length+'개 번호 · '+rs.reduce(function(n,r){return n+recQty(r);},0)+'주 — 행 클릭 시 해당 마커로 이동';
  var frag=document.createDocumentFragment();
  rs.forEach(function(r){recItems(r).forEach(function(q,ii){
    var tr=document.createElement('tr');tr.className='clickable';
    tr.innerHTML='<td style="color:#2563eb">'+r.no+(r.items.length>1?'-'+(ii+1):'')+'</td>'+
      '<td'+(q.sp?'':' class="red"')+'>'+(q.sp||'미입력')+'</td><td>'+fmtSpec(q)+'</td><td>'+q.type+'</td>'+
      '<td class="num">'+q.qty+'</td><td class="num">'+(ii===0?r.photos.length:'-')+'</td><td class="num">'+r.page+'</td>';
    tr.addEventListener('click',function(){selItem=ii;gotoRec(r);});frag.appendChild(tr);});});
  tb.appendChild(frag);}
function gotoRec(r){
  var st=$('stage');
  if(curPage!==r.page){curPage=r.page;view._fit=false;}
  view.tx=st.clientWidth/2-(r.x+r.lx)*view.s;view.ty=st.clientHeight/2-(r.y+r.ly)*view.s;
  selNo=r.no;updPageInd();openPanel(r);ensurePage(curPage).then(function(){draw();});
  window.scrollTo({top:0,behavior:'smooth'});}
function renderAgg(){
  var tb=$('tAgg').querySelector('tbody');tb.innerHTML='';var a=aggregate();
  var frag=document.createDocumentFragment();
  a.rows.forEach(function(q){
    var qty=Number(q.qty)||0;var rate=(qty>0&&q.def>0)?(Math.round(q.def/qty*1000)/10+'%'):(q.def>0?'-':'');
    var tr=document.createElement('tr');
    tr.innerHTML='<td>'+q.sp+'</td><td class="num">'+q.H+'</td><td class="num">'+q.W+'</td><td class="num">'+q.B+'</td><td class="num">'+q.R+'</td><td class="num">'+q.qty+'</td><td class="num'+(q.def>0?' red':'')+'">'+(q.def>0?q.def:'-')+'</td><td class="num">'+rate+'</td>';
    frag.appendChild(tr);});
  a.extra.forEach(function(q){
    var tr=document.createElement('tr');
    tr.innerHTML='<td class="red">'+q.sp+' (수량표외)</td><td class="num">'+q.H+'</td><td class="num">'+q.W+'</td><td class="num">'+q.B+'</td><td class="num">'+q.R+'</td><td class="num">-</td><td class="num red">'+q.def+'</td><td class="num">-</td>';
    frag.appendChild(tr);});
  tb.appendChild(frag);renderPageAgg();}
function renderPageAgg(){
  var t=$('tPageAgg');if(!t)return;
  var tb=t.querySelector('tbody');tb.innerHTML='';
  var frag=document.createDocumentFragment();
  pageAggregate().forEach(function(p){
    var top=Object.keys(p.species).sort(function(a,b){return p.species[b]-p.species[a];}).slice(0,4).map(function(k){return k+' '+p.species[k]+'주';}).join(', ')||'-';
    var tr=document.createElement('tr');tr.className='clickable';
    tr.innerHTML='<td class="num">'+p.page+'</td><td class="num">'+p.recs+'</td><td class="num'+(p.qty>0?' red':'')+'">'+p.qty+'</td><td>'+top+'</td>';
    tr.addEventListener('click',function(){curPage=p.page;selNo=null;view._fit=false;updPageInd();ensurePage(curPage).then(function(){fitView();renderAll();});window.scrollTo({top:0,behavior:'smooth'});});
    frag.appendChild(tr);});
  tb.appendChild(frag);}
function renderAll(){
  if(!site())return;
  renderMarkerSizes();
  refreshSiteSel();$('date').value=site().date||'';
  $('badge').textContent='다음 번호 No.'+nextNo();
  updPageInd();renderRecords();renderAgg();draw();}

/* ===================== CSV ===================== */
function csvAgg(){
  applyPanelDraft();save();var st=site();var a=aggregate();
  dlCsv(csvAggRows(st,a),'수량표하자집계_'+st.name+'_'+(st.date||today())+'.csv');}
function csvDetail(){
  applyPanelDraft();save();var st=site();
  dlCsv(csvDetailRows(st),'하자조사상세_'+st.name+'_'+(st.date||today())+'.csv');}
function csvAggRows(st,a){
  a=a||aggregate();
  var rows=[['현장명','수종명','수고 H(m)','수관폭 W(m)','흉고직경 B(cm)','근원직경 R(cm)','총수량(주)','하자수량(주)','하자율(%)']];
  a.rows.forEach(function(q){var total=Number(q.qty)||0,def=Number(q.def)||0;
    rows.push([st.name,q.sp,q.H,q.W,q.B,q.R,total,def,total?Math.round(def/total*1000)/10:'']);});
  a.extra.forEach(function(q){rows.push([st.name,q.sp+' (수량표외)',q.H,q.W,q.B,q.R,'',Number(q.def)||0,'']);});
  return rows;}
function csvDetailRows(st){
  var rows=[['No','조사일자','수종','수고H(m)','수관폭W(m)','흉고직경B(cm)','근원직경R(cm)','하자유형','하자수량(주)','메모','사진수','페이지','사진파일명규칙']];
  st.recs.slice().sort(function(a,b){return a.no-b.no;}).forEach(function(r){
    recItems(r).forEach(function(q,ii){
      rows.push([r.no+(r.items.length>1?'-'+(ii+1):''),st.date||'',q.sp||'미입력',q.H,q.W,q.B,q.R,q.type,q.qty,q.memo,
        (ii===0?r.photos.length:0),r.page,pad3(r.no)+'_'+(q.sp||'수종')+'_'+(fmtSpec(q)||'규격')+'_1.jpg']);});});
  return rows;}

/* ===================== 내보내기 (도면/사진대지) ===================== */
async function composePage(p){
  return await withPage(p,function(img){
    var c=document.createElement('canvas');c.width=img.width;c.height=img.height;var x=c.getContext('2d');
    x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(img,0,0);paintMarkers(x,p,false);
    var st=site(),n=st.recs.filter(function(r){return r.page===p;}).length,author=siteAuthor(st);
    var lines=['수목하자조사 도면','현장명: '+st.name,'조사일: '+(st.date||'-'),'페이지: P'+p+'   표기: '+n+'건','작성자: '+author+'   서 명 :'];
    x.textAlign='left';x.textBaseline='alphabetic';
    x.font='800 52px Pretendard, sans-serif';var w=x.measureText(lines[0]).width;
    x.font='600 36px Pretendard, sans-serif';
    for(var i=1;i<lines.length;i++)w=Math.max(w,x.measureText(lines[i]).width);
    w=Math.min(c.width-40,w+56);var h=252;
    x.fillStyle='rgba(255,255,255,0.94)';x.fillRect(20,20,w,h);
    x.strokeStyle='#0f172a';x.lineWidth=4;x.strokeRect(20,20,w,h);
    x.fillStyle='#0f172a';x.font='800 52px Pretendard, sans-serif';x.fillText(lines[0],48,82);
    x.fillStyle='#334155';x.font='600 36px Pretendard, sans-serif';
    for(var j=1;j<lines.length;j++)x.fillText(lines[j],48,82+j*40);
    drawWatermark(x,c.width,c.height);
    return c;});}
async function expPng(){
  var c=await composePage(curPage);if(!c){alert('도면이 없습니다');return;}
  c.toBlob(function(b){dlBlob(b,'하자조사도면_'+site().name+'_P'+curPage+'_'+(site().date||today())+'.png');},'image/png');}
async function expPdf(){
  var st=site();if(!st.pages){alert('도면이 없습니다');return;}
  toast('도면 PDF 생성 중…');
  var JS=window.jspdf.jsPDF;var doc=null;
  for(var p=1;p<=st.pages;p++){
    var c=await composePage(p);if(!c)continue;
    var wm=c.width*25.4/300,hm=c.height*25.4/300;var ori=wm>hm?'landscape':'portrait';
    if(!doc)doc=new JS({orientation:ori,unit:'mm',format:[wm,hm]});else doc.addPage([wm,hm],ori);
    doc.addImage(c.toDataURL('image/jpeg',0.8),'JPEG',0,0,wm,hm);
    c.width=c.height=0;                     /* 캔버스 메모리 즉시 반납 */
    await new Promise(function(r){setTimeout(r,0);});}
  if(doc)doc.save('하자조사도면_'+st.name+'_'+(st.date||today())+'.pdf');
  else alert('도면이 없습니다');}
async function photoSheet(){
  var st=site();var items=[];
  var rs=st.recs.slice().sort(function(a,b){return a.no-b.no;});
  rs.forEach(function(r){r.photos.forEach(function(nm,j){items.push({r:r,name:nm,i:j+1});});});
  if(!items.length){alert('첨부된 사진이 없습니다. 입력 패널의 [사진 촬영/첨부]로 넣은 사진이 사진대지에 들어갑니다.');return;}
  var out=await buildPhotoSheetDoc(st,items);
  out.doc.save(out.name);}
async function buildPhotoSheetDoc(st,items){
  toast('보고서형 사진대지 생성 중… ('+items.length+'장)');
  var per=8,tot=Math.ceil(items.length/per),author=siteAuthor(st);
  var JS=window.jspdf.jsPDF;var doc=new JS({orientation:'portrait',unit:'mm',format:'a4'});
  for(var p=0;p<tot;p++){
    if(p>0)doc.addPage('a4','portrait');
    var c=document.createElement('canvas');c.width=1240;c.height=1754;var x=c.getContext('2d');
    x.fillStyle='#fff';x.fillRect(0,0,1240,1754);
    x.fillStyle='#0f172a';x.font='800 36px Pretendard, sans-serif';x.textAlign='left';x.textBaseline='alphabetic';
    x.fillText('수목하자조사 사진대지',40,54);
    x.font='600 20px Pretendard, sans-serif';x.fillStyle='#475569';
    x.fillText('(Tree Defect Inspection Photo Report)',450,54);
    x.font='600 22px Pretendard, sans-serif';x.fillStyle='#334155';
    x.fillText('현장명: '+st.name,40,94);x.fillText('조사일: '+(st.date||'-'),430,94);x.fillText('페이지: '+(p+1)+' / '+tot,760,94);
    x.fillText('작성자: '+author,40,130);x.fillText('서 명 :',430,130);
    x.strokeStyle='#0f172a';x.lineWidth=3;x.beginPath();x.moveTo(40,154);x.lineTo(1200,154);x.stroke();
    for(var s=0;s<per;s++){
      var it=items[p*per+s];if(!it)break;
      var col=s%2,row=Math.floor(s/2);var cx=40+col*590,cy=180+row*385;
      try{
        var blob=await getPhotoBlob(st.id,it.name);
        if(blob){var im=await loadImg(blob);var fit=Math.min(560/im.width,270/im.height);
          var w=im.width*fit,h=im.height*fit;x.drawImage(im,cx+(560-w)/2,cy+(270-h)/2,w,h);}
      }catch(e2){}
      x.strokeStyle='#cbd5e1';x.lineWidth=2;x.strokeRect(cx,cy,560,270);
      x.fillStyle='#f8fafc';x.fillRect(cx,cy+270,560,82);x.strokeRect(cx,cy+270,560,82);
      x.fillStyle='#0f172a';x.font='700 20px Pretendard, sans-serif';
      var caps=photoCaptionLines(it.r);
      for(var cl=0;cl<Math.min(2,caps.length);cl++)x.fillText(caps[cl],cx+14,cy+304+cl*26);
      if(caps.length>2)x.fillText('외 '+(caps.length-2)+'개 항목',cx+14,cy+340);}
    drawWatermark(x,1240,1754);
    doc.addImage(c.toDataURL('image/jpeg',0.78),'JPEG',0,0,210,297);
    c.width=c.height=0;
    await new Promise(function(r){setTimeout(r,0);});}
  return {doc:doc,name:'사진대지_'+st.name+'_'+(st.date||today())+'.pdf'};}
function photoCaptionLines(r){
  var a=recItems(r);
  return a.map(function(q,i){return 'No.'+r.no+(a.length>1?'-'+(i+1):'')+' '+(q.sp||'미입력')+' '+(fmtSpec(q)||'-')+' '+(q.type||'고사')+' '+(Number(q.qty)||1)+'주';});}
function drawWatermark(x,w,h){
  x.save();x.globalAlpha=.18;x.fillStyle='#0f172a';x.font='800 34px Pretendard, sans-serif';x.textAlign='right';x.textBaseline='bottom';
  x.fillText('LAKang',w-42,h-34);x.font='500 15px Pretendard, sans-serif';x.fillText('Landscape Architecture Kang',w-42,h-13);x.restore();}
function drawCheckBox(x,label,x0,y0){
  x.strokeStyle='#94a3b8';x.lineWidth=2;x.strokeRect(x0,y0,28,28);
  x.fillStyle='#334155';x.font='20px Pretendard, sans-serif';x.textAlign='left';x.textBaseline='middle';x.fillText(label,x0+38,y0+15);}
function safeName(s){return String(s||'').replace(/[\\/:*?"<>|]/g,'_').replace(/\s+/g,'_').slice(0,80)||'site';}
var CRC_TABLE=null;
function crc32(u){if(!CRC_TABLE){CRC_TABLE=[];for(var n=0;n<256;n++){var c=n;for(var k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);CRC_TABLE[n]=c>>>0;}}var crc=0xffffffff;for(var i=0;i<u.length;i++)crc=CRC_TABLE[(crc^u[i])&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
function u16(n){var b=new Uint8Array(2);new DataView(b.buffer).setUint16(0,n,true);return b;}
function u32(n){var b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n,true);return b;}
function bytes(s){return new TextEncoder().encode(s);}
function concatBytes(arr){var len=arr.reduce(function(n,a){return n+a.length;},0),out=new Uint8Array(len),p=0;arr.forEach(function(a){out.set(a,p);p+=a.length;});return out;}
async function makeZip(files){
  var chunks=[],central=[],offset=0;
  for(var i=0;i<files.length;i++){
    var name=bytes(files[i].name),data=new Uint8Array(await files[i].blob.arrayBuffer()),crc=crc32(data);
    var local=concatBytes([u32(0x04034b50),u16(20),u16(2048),u16(0),u16(0),u16(0),u32(crc),u32(data.length),u32(data.length),u16(name.length),u16(0),name,data]);
    chunks.push(local);
    central.push(concatBytes([u32(0x02014b50),u16(20),u16(20),u16(2048),u16(0),u16(0),u16(0),u32(crc),u32(data.length),u32(data.length),u16(name.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(offset),name]));
    offset+=local.length;}
  var cdir=concatBytes(central),body=concatBytes(chunks);
  var end=concatBytes([u32(0x06054b50),u16(0),u16(0),u16(files.length),u16(files.length),u32(cdir.length),u32(body.length),u16(0)]);
  return new Blob([body,cdir,end],{type:'application/zip'});}
async function exportSiteZip(){
  applyPanelDraft();await persistNow();
  var st=site(),base=safeName(st.name)+'('+(st.date||today())+')',files=[];
  toast('현장 ZIP 생성 중…');
  files.push({name:base+'/README.txt',blob:new Blob(['Tree Defect Inspection (L.A.Kang) 현장 내보내기\r\n현장명: '+st.name+'\r\n조사일: '+(st.date||'-')+'\r\nMade by LAKang\r\n'],{type:'text/plain;charset=utf-8'})});
  files.push({name:base+'/CSV/수량표하자집계.csv',blob:new Blob([csvText(csvAggRows(st))],{type:'text/csv;charset=utf-8'})});
  files.push({name:base+'/CSV/하자조사상세.csv',blob:new Blob([csvText(csvDetailRows(st))],{type:'text/csv;charset=utf-8'})});
  files.push({name:base+'/백업/백업.json',blob:new Blob([JSON.stringify({v:20,S:{sites:(function(){var o={};o[st.id]=st;return o;})(),cur:st.id}})],{type:'application/json'})});
  for(var p=1;p<=(st.pages||0);p++){var c=await composePage(p);if(c){var b=await new Promise(function(res){c.toBlob(res,'image/png');});files.push({name:base+'/도면/도면_P'+p+'.png',blob:b});c.width=c.height=0;}}
  var photoItems=[];st.recs.forEach(function(r){r.photos.forEach(function(nm,j){photoItems.push({r:r,name:nm,i:j+1});});});
  for(var i=0;i<photoItems.length;i++){var it=photoItems[i],pb=await getPhotoBlob(st.id,it.name);if(pb)files.push({name:base+'/사진/'+pad3(it.r.no)+'_'+safeName(it.name),blob:pb});}
  if(photoItems.length){var sheet=await buildPhotoSheetDoc(st,photoItems);files.push({name:base+'/보고서/'+sheet.name,blob:sheet.doc.output('blob')});}
  var zip=await makeZip(files);dlBlob(zip,base+'.zip');toast('현장 ZIP 생성 완료');}

/* ===================== 백업 / 복원 ===================== */
async function backup(){
  toast('백업 생성 중…(도면·사진 포함, 시간이 걸릴 수 있습니다)');
  applyPanelDraft();await persistNow();
  var draw={},photo={};
  var ids=Object.keys(S.sites);
  for(var i=0;i<ids.length;i++){
    var st=S.sites[ids[i]];
    for(var p=1;p<=(st.pages||0);p++){
      try{var b=await drawBlob2(st.id,p);if(b)draw[st.id+'|'+p]=await blobToDataURL(b);}catch(e){}}
    for(var r=0;r<st.recs.length;r++){
      var rec=st.recs[r];
      for(var j=0;j<rec.photos.length;j++){
        try{var pb=await getPhotoBlob(st.id,rec.photos[j]);if(pb)photo[st.id+'|'+rec.photos[j]]=await blobToDataURL(pb);}catch(e){}}}}
  dlBlob(new Blob([JSON.stringify({v:20,S:S,draw:draw,photo:photo})],{type:'application/json'}),'백업_교목하자조사_'+today()+'.json');
  toast('백업 파일 생성 완료');}
async function drawBlob2(sid,p){var b=await iget('draw',drawKey(sid,p));return b?((b instanceof Blob)?b:dataURLToBlob(b)):null;}
async function restore(f){
  var j=null;try{j=JSON.parse(await f.text());}catch(e){alert('JSON 파일이 아닙니다');return;}
  if(!j||!j.S||!j.S.sites){alert('이 도구의 백업 파일 형식이 아닙니다');return;}
  var importIds=Object.keys(j.S.sites);
  if(!importIds.length){alert('백업 파일에 복원할 현장이 없습니다');return;}
  var map={},existNames=Object.keys(S.sites).map(function(k){return S.sites[k].name;});
  importIds.forEach(function(oid){
    var so=j.S.sites[oid];var nid=S.sites[oid]?uuid():oid;map[oid]=nid;
    var nm=so.name||'복원현장';if(S.sites[oid]||existNames.indexOf(nm)>=0)nm=nm+' (복원)';
    var ns2=normSite(so,nid);ns2.name=nm;ns2.dirty=true;ns2.updated=nowIso();
    S.sites[nid]=ns2;});
  if(j.draw)for(var k in j.draw){var bi=k.lastIndexOf('|');if(bi<0)continue;
    var oid2=k.substring(0,bi),pg=k.substring(bi+1);var nid2=map[oid2]||oid2;
    var blob=dataURLToBlob(j.draw[k]);await iput('draw',drawKey(nid2,pg),blob);queueFile('put','draw',nid2,pg);}
  if(j.photo)for(var k2 in j.photo){var bi2=k2.indexOf('|');if(bi2<0)continue;
    var oid3=k2.substring(0,bi2),nm2=k2.substring(bi2+1);var nid3=map[oid3]||oid3;
    var pblob=dataURLToBlob(j.photo[k2]);await iput('photo',photoKey(nid3,nm2),pblob);queueFile('put','photo',nid3,nm2);}
  S.cur=(j.S.cur&&map[j.S.cur])?map[j.S.cur]:map[importIds[0]];
  cacheClear();view._fit=false;
  await persistNow();initHistory();refreshSiteSel();renderAll();fitView();
  toast('복원 완료 — 백업 당시 현장을 열었습니다 (기존 기록 유지)');}

/* ===================== 수량표 모달 ===================== */
var QF=['sp','H','W','B','R','qty'];
function renderQt(){
  $('qtSite').textContent=site().name;
  var tb=$('tQt').querySelector('tbody');tb.innerHTML='';
  site().qt.forEach(function(q,i){
    var tr=document.createElement('tr');
    for(var f=0;f<QF.length;f++){
      var td=document.createElement('td');var inp=document.createElement('input');
      inp.value=q[QF[f]];inp.dataset.i=String(i);inp.dataset.f=QF[f];
      inp.addEventListener('input',function(e){var t=e.target;site().qt[Number(t.dataset.i)][t.dataset.f]=t.value.trim();save();renderAgg();});
      td.appendChild(inp);tr.appendChild(td);}
    var tdd=document.createElement('td');var del=document.createElement('button');del.textContent='✕';
    del.addEventListener('click',function(){site().qt.splice(i,1);saveH();renderQt();renderAgg();});
    tdd.appendChild(del);tr.appendChild(tdd);tb.appendChild(tr);});}
function parseQtText(t){
  var out=[];var lines=t.split('\n');
  for(var li=0;li<lines.length;li++){
    var ln=lines[li].trim();if(!ln)continue;
    if(ln.indexOf('수종')>=0&&ln.indexOf('수량')>=0)continue;
    var row={sp:'',H:'',W:'',B:'',R:'',qty:''};
    if(ln.indexOf('\t')>=0){
      var c=ln.split('\t').map(function(s){return s.trim();});
      var off=0;if(c.length>=7&&c[1]&&isNaN(parseFloat(c[1])))off=1;
      if(c.length>=off+6){row.sp=c[off];row.H=c[off+1]||'';row.W=c[off+2]||'';row.B=c[off+3]||'';row.R=c[off+4]||'';row.qty=c[off+5]||'';}
      if(row.sp&&isNaN(parseFloat(row.sp))&&row.qty!==''){out.push(row);continue;}
      row={sp:'',H:'',W:'',B:'',R:'',qty:''};}
    var re=new RegExp('([HWBR])\\s*([0-9]+(?:\\.[0-9]+)?)','g');var m;var found=false;
    while((m=re.exec(ln))!==null){row[m[1]]=m[2];found=true;}
    var rest=ln.replace(new RegExp('[HWBR]\\s*[0-9]+(?:\\.[0-9]+)?','g'),' ');
    var spm=rest.match(new RegExp('[가-힣][가-힣()·A-Za-z0-9]*'));
    row.sp=spm?spm[0]:'';
    var nums=rest.match(new RegExp('[0-9]+(?:\\.[0-9]+)?','g'))||[];
    if(nums.length)row.qty=nums[nums.length-1];
    if(row.sp&&(found||row.qty!==''))out.push(row);}
  return out;}

function ocrCanvasPoint(e){
  var r=$('ocrCanvas').getBoundingClientRect(),t=e.touches&&e.touches[0]?e.touches[0]:e;
  return {x:t.clientX-r.left,y:t.clientY-r.top};}
function ocrToImg(p){return {x:(p.x-ocrView.tx)/ocrView.s,y:(p.y-ocrView.ty)/ocrView.s};}
function normRect(a,b,img){
  var x=Math.max(0,Math.min(a.x,b.x)),y=Math.max(0,Math.min(a.y,b.y));
  var w=Math.min(img.width,Math.max(a.x,b.x))-x,h=Math.min(img.height,Math.max(a.y,b.y))-y;
  return {x:Math.round(x),y:Math.round(y),w:Math.round(Math.max(1,w)),h:Math.round(Math.max(1,h))};}
function drawOcrCanvas(){
  var can=$('ocrCanvas'),wrap=$('ocrWrap'),img=ocrView.img;if(!can||!img)return;
  var dpr=window.devicePixelRatio||1;can.width=Math.round(wrap.clientWidth*dpr);can.height=Math.round(wrap.clientHeight*dpr);
  can.style.width=wrap.clientWidth+'px';can.style.height=wrap.clientHeight+'px';
  var x=can.getContext('2d');x.setTransform(dpr,0,0,dpr,0,0);x.clearRect(0,0,wrap.clientWidth,wrap.clientHeight);
  ocrView.s=Math.min(wrap.clientWidth/img.width,wrap.clientHeight/img.height);
  ocrView.tx=(wrap.clientWidth-img.width*ocrView.s)/2;ocrView.ty=(wrap.clientHeight-img.height*ocrView.s)/2;
  x.fillStyle='#e2e8f0';x.fillRect(0,0,wrap.clientWidth,wrap.clientHeight);
  x.drawImage(img,ocrView.tx,ocrView.ty,img.width*ocrView.s,img.height*ocrView.s);
  var r=ocrSel;if(ocrView.drag)r=normRect(ocrView.drag.a,ocrView.drag.b,img);
  if(r){
    var rx=ocrView.tx+r.x*ocrView.s,ry=ocrView.ty+r.y*ocrView.s,rw=r.w*ocrView.s,rh=r.h*ocrView.s;
    x.fillStyle='rgba(37,99,235,.12)';x.fillRect(rx,ry,rw,rh);
    x.strokeStyle='#2563eb';x.lineWidth=2;x.strokeRect(rx,ry,rw,rh);}}
async function openAreaOcr(){
  var img=await ensurePage(curPage);if(!img){alert('현재 페이지 도면을 먼저 불러오세요');return;}
  ocrView={s:1,tx:0,ty:0,img:img,drag:null};ocrSel=null;$('ocrPage').textContent=curPage;$('mOcr').style.display='flex';
  setTimeout(drawOcrCanvas,0);}
function preprocessOcrCrop(img,r){
  var scale=Math.max(1,Math.min(4,2400/Math.max(1,r.w)));
  var c=document.createElement('canvas');c.width=Math.round(r.w*scale);c.height=Math.round(r.h*scale);
  var x=c.getContext('2d');x.imageSmoothingEnabled=true;x.imageSmoothingQuality='high';x.drawImage(img,r.x,r.y,r.w,r.h,0,0,c.width,c.height);
  var d=x.getImageData(0,0,c.width,c.height),a=d.data;
  for(var i=0;i<a.length;i+=4){var g=a[i]*.299+a[i+1]*.587+a[i+2]*.114;var v=g>190?255:(g<120?0:Math.round((g-120)*255/70));a[i]=a[i+1]=a[i+2]=v;}
  x.putImageData(d,0,0);return c;}
function canvasToBlobPng(c){return new Promise(function(res,rej){c.toBlob(function(b){b?res(b):rej(new Error('OCR 이미지 생성 실패'));},'image/png');});}
async function runOcrBlob(blob){
  if(!navigator.onLine){alert('OCR은 인터넷 연결이 필요합니다. (엔진과 한글 학습데이터를 내려받아야 합니다)');return;}
  toast('OCR 엔진 로딩 중…');
  if(!window.Tesseract)await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
  toast('OCR 인식 중… (수십 초 걸릴 수 있습니다)');
  var res=await window.Tesseract.recognize(blob,'kor+eng');
  $('qtTxt').value=res.data.text;toast('OCR 완료 — 텍스트 확인 후 [붙여넣기 파싱]');}
async function runAreaOcr(){
  if(!ocrSel){alert('먼저 수량표 영역을 드래그해 지정하세요');return;}
  try{
    var c=preprocessOcrCrop(ocrView.img,ocrSel),b=await canvasToBlobPng(c);c.width=c.height=0;
    await runOcrBlob(b);$('mOcr').style.display='none';$('mQt').style.display='flex';
  }catch(err){alert('OCR 실패: '+err);}}

/* ===================== 도면 열기 ===================== */
async function openDrawFile(f){
  var st=site();toast('도면 처리 중…');await requestPersistentStorage();
  try{
    var isPdf=(f.type==='application/pdf')||/\.pdf$/i.test(f.name||'');
    /* 기존 페이지 정리 */
    for(var op=1;op<=(st.pages||0);op++){try{await idel('draw',drawKey(st.id,op));}catch(e){}}
    cacheClear();
    if(isPdf){
      var buf=await f.arrayBuffer();
      var pdf=await pdfjsLib.getDocument({data:buf}).promise;pdfMem=pdf;
      var n=Math.min(pdf.numPages,MAX_PAGES);
      if(pdf.numPages>MAX_PAGES)toast('페이지가 많아 앞 '+MAX_PAGES+'장만 사용합니다');
      for(var p=1;p<=n;p++){
        toast('도면 페이지 '+p+'/'+n+' 변환 중…');
        var pg=await pdf.getPage(p);
        var vp0=pg.getViewport({scale:1});
        var sc=Math.min(6,RENDER_MAX_W/vp0.width,Math.sqrt(16000000/(vp0.width*vp0.height)));
        var vp=pg.getViewport({scale:sc});
        var c=document.createElement('canvas');c.width=Math.round(vp.width);c.height=Math.round(vp.height);
        await pg.render({canvasContext:c.getContext('2d'),viewport:vp}).promise;
        var blob=await new Promise(function(resolve,reject){c.toBlob(function(b){b?resolve(b):reject(new Error('도면 변환 실패'));},'image/png');});
        c.width=c.height=0;                    /* 페이지마다 즉시 반납 — 누적 안 시킴 */
        try{await iput('draw',drawKey(st.id,p),blob);}
        catch(err){alert('도면 저장에 실패했습니다. 기기 저장공간을 확보한 뒤 다시 시도하세요.');throw err;}
        queueFile('put','draw',st.id,p);
        await new Promise(function(r){setTimeout(r,0);});}
      st.pages=n;
    }else{
      /* 도면은 선과 작은 글자의 손실을 막기 위해 원본 파일로 보관한다. */
      var checked=await decodeBitmap(f);releaseBitmap(checked);
      var blob2=f;pdfMem=null;
      try{await iput('draw',drawKey(st.id,1),blob2);}
      catch(err2){alert('도면 저장에 실패했습니다. 기기 저장공간을 확보한 뒤 다시 시도하세요.');throw err2;}
      queueFile('put','draw',st.id,1);st.pages=1;}
    curPage=1;view._fit=false;
    saveH();await persistNow();initHistory();
    await ensurePage(1);fitView();renderAll();updateStorageState();
    toast('도면 저장 완료 — 껐다 켜도 유지되고 서버에도 올라갑니다');
    if(!st.date)showDate();
    scheduleSync();
  }catch(e){alert('도면을 여는 데 실패했습니다: '+e);}}

/* ===================== 계정 / Supabase ===================== */
var sb=null, SYNC_ON=false, syncT=null, syncing=false;
function cfgOk(){return !!(window.TDS_CONFIG&&TDS_CONFIG.url&&TDS_CONFIG.key);}
/* 설정이 비어 보이면 캐시를 건너뛰고 config.js를 다시 받아 본다.
   서비스워커가 옛 config.js를 들고 있으면 설정을 채워 배포해도 "비어 있습니다"가 뜬다.
   그 상태에서 사용자가 할 수 있는 일이 없으므로 앱이 스스로 한 번 회복한다.
   (파일을 실행하지 않고 값만 뽑아낸다 — 남의 스크립트를 돌리지 않기 위해서다.) */
async function reloadConfigFromNetwork(){
  if(location.protocol==='file:'||!navigator.onLine)return false;
  try{
    var r=await fetch('config.js?t='+Date.now(),{cache:'no-store'});
    if(!r.ok)return false;
    var t=await r.text();
    var u=t.match(/url\s*:\s*['"]([^'"]+)['"]/), k=t.match(/key\s*:\s*['"]([^'"]+)['"]/);
    if(!u||!k||!u[1]||!k[1])return false;
    window.TDS_CONFIG={url:u[1],key:k[1]};
    return true;
  }catch(e){return false;}}
function sbInit(){
  if(!cfgOk()||!window.supabase)return false;
  try{sb=window.supabase.createClient(TDS_CONFIG.url,TDS_CONFIG.key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});return true;}
  catch(e){return false;}}
function authMsg(text,kind){var m=$('authMsg');m.textContent=text;m.className=kind||'info';m.style.display=text?'block':'none';}
var authMode='login';
function setAuthMode(m){
  authMode=m;
  var isReset=m==='reset', isNewPw=m==='newpw';
  var isSignup=m==='signup';
  $('auGo').textContent=isReset?'재설정 메일 보내기':(isNewPw?'새 비밀번호 저장':(m==='login'?'로그인':'회원가입'));
  $('auToggle').textContent=(m==='login')?'계정이 없으신가요? 회원가입':'로그인으로 돌아가기';
  $('auReset').classList.toggle('hide',m!=='login');
  $('auNameLabel').classList.toggle('hide',!isSignup);
  $('auName').classList.toggle('hide',!isSignup);
  $('auEmailLabel').classList.toggle('hide',isNewPw);
  $('auEmail').classList.toggle('hide',isNewPw);
  $('auPwLabel').classList.toggle('hide',isReset);
  $('auPw').classList.toggle('hide',isReset);
  $('auPw').setAttribute('autocomplete',m==='login'?'current-password':'new-password');
  $('authSub').innerHTML=isReset?'가입한 이메일을 입력하면 비밀번호 재설정 링크를 보내드립니다.':(isNewPw?'새 비밀번호를 입력해 주세요. 저장 후 바로 앱으로 들어갑니다.':(isSignup?'사진대지와 도면에 표시될 이름/별명을 함께 입력하세요.':'회사 이메일과 비밀번호로 로그인하세요.<br>내 계정의 조사 자료만 보이고, 다른 기기에서도 이어서 볼 수 있습니다.'));
  authMsg('');}
function showAuth(){$('auth').style.display='flex';}
function hideAuth(){$('auth').style.display='none';}
async function doAuth(){
  var email=$('auEmail').value.trim(),pw=$('auPw').value,displayName=$('auName').value.trim();
  if(!sb){authMsg('서버 설정(config.js)이 비어 있습니다. 아래 "이 기기에서만 사용하기"로 진행하거나 설정을 채워 주세요.','err');return;}
  $('auGo').disabled=true;authMsg('처리 중…','info');
  try{
    if(authMode==='reset'){
      if(!email){authMsg('재설정 링크를 받을 이메일을 입력하세요.','err');return;}
      var rr=await sb.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname});
      if(rr.error)throw rr.error;
      authMsg('재설정 메일을 보냈습니다. 메일함의 링크를 눌러 새 비밀번호를 설정하세요.','ok');
      return;
    }
    if(authMode==='newpw'){
      if(!pw){authMsg('새 비밀번호를 입력하세요.','err');return;}
      if(pw.length<6){authMsg('비밀번호는 6자 이상이어야 합니다.','err');return;}
      var nr=await sb.auth.updateUser({password:pw});
      if(nr.error)throw nr.error;
      authMsg('비밀번호를 바꿨습니다. 앱으로 이동합니다.','ok');
      await enterApp(nr.data.user);
      return;
    }
    if(!email||!pw){authMsg('이메일과 비밀번호를 입력하세요.','err');return;}
    if(authMode==='signup'&&!displayName){authMsg('사진대지와 도면에 표시할 이름/별명을 입력하세요.','err');return;}
    if(pw.length<6){authMsg('비밀번호는 6자 이상이어야 합니다.','err');return;}
    var res;
    if(authMode==='login')res=await sb.auth.signInWithPassword({email:email,password:pw});
    else res=await sb.auth.signUp({email:email,password:pw,options:{data:{display_name:displayName,name:displayName,nickname:displayName}}});
    if(res.error)throw res.error;
    if(authMode==='signup'&&!res.data.session){
      authMsg('가입 요청이 접수되었습니다. 메일함에서 인증 링크를 누른 뒤 로그인하세요.','ok');
      setAuthMode('login');$('auGo').disabled=false;return;}
    await enterApp(res.data.user);
  }catch(e){
    var msg=(e&&e.message)||String(e);
    if(/Invalid login credentials/i.test(msg))msg='이메일 또는 비밀번호가 맞지 않습니다.';
    else if(/already registered/i.test(msg))msg='이미 가입된 이메일입니다. 로그인해 주세요.';
    else if(/Failed to fetch|NetworkError/i.test(msg))msg='서버에 연결할 수 없습니다. 통신 상태를 확인하거나 "이 기기에서만 사용하기"로 진행하세요.';
    authMsg(msg,'err');
  }finally{$('auGo').disabled=false;}}
async function doLogout(){
  if(!confirm('로그아웃할까요? 아직 동기화되지 않은 내용이 있으면 먼저 동기화됩니다.'))return;
  try{await persistNow();if(SYNC_ON)await syncNow(true);}catch(e){}
  try{if(sb)await sb.auth.signOut();}catch(e){}
  location.reload();}

/* ---- 동기화 ---- */
function queueFile(op,store,sid,name){
  if(!SYNC_ON)return;
  var path=storagePath(sid,store,name);
  iput('queue',path,{op:op,store:store,sid:sid,name:String(name),path:path}).catch(function(){});}
function storagePath(sid,store,name){return UID+'/'+sid+'/'+store+'/'+name+(store==='draw'?'.jpg':'');}
function scheduleSync(){
  if(!SYNC_ON)return;
  clearTimeout(syncT);syncT=setTimeout(function(){syncNow();},4000);}
async function syncNow(silent){
  if(!SYNC_ON||syncing)return;
  if(!navigator.onLine){setSyncState('오프라인','off');return;}
  syncing=true;setSyncState('동기화 중…','busy');
  try{
    clearTimeout(draftTimer);applyPanelDraft();   /* 화면 입력분을 먼저 기록에 반영한 뒤 올린다 */
    await persistNow();
    await pushSites();
    await pushFiles();
    await pullSites();
    await persistNow();
    renderAll();
    setSyncState('동기화됨 '+new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'}),'');
    if(!silent)updateStorageState();
  }catch(e){
    setSyncState('동기화 실패','err');
    if(!silent)toast('동기화 실패: '+((e&&e.message)||e));
  }finally{syncing=false;}}
async function pushSites(){
  var ids=Object.keys(S.sites),rows=[];
  ids.forEach(function(id){var st=S.sites[id];if(!st.dirty)return;
    rows.push({id:id,user_id:UID,name:st.name,survey_date:st.date||'',pages:st.pages||0,
      qt:st.qt,recs:st.recs,updated_at:st.updated||nowIso(),deleted:!!st.deleted});});
  if(!rows.length)return;
  var res=await sb.from('sites').upsert(rows,{onConflict:'id'});
  if(res.error)throw res.error;
  rows.forEach(function(r){if(S.sites[r.id])S.sites[r.id].dirty=false;});}
async function pushFiles(){
  var keys=await ikeys('queue');
  for(var i=0;i<keys.length;i++){
    var q=await iget('queue',keys[i]);if(!q)continue;
    try{
      if(q.op==='del'){await sb.storage.from('tds').remove([q.path]);}
      else{
        var localKey=(q.store==='draw')?drawKey(q.sid,q.name):photoKey(q.sid,q.name);
        var blob=await iget(q.store,localKey);
        if(blob){
          if(!(blob instanceof Blob))blob=dataURLToBlob(blob);
          var up=await sb.storage.from('tds').upload(q.path,blob,{upsert:true,contentType:blob.type||'application/octet-stream'});
          if(up.error)throw up.error;}}
      await idel('queue',keys[i]);
    }catch(e){ /* 다음 동기화 때 재시도 */ }}}
async function pullSites(){
  var res=await sb.from('sites').select('*').eq('user_id',UID);
  if(res.error)throw res.error;
  var changed=false;
  (res.data||[]).forEach(function(row){
    if(row.deleted){
      if(S.sites[row.id]){if(row.id===S.cur)discardPanel();delete S.sites[row.id];changed=true;}
      return;}
    var local=S.sites[row.id];
    var server={name:row.name,date:row.survey_date||'',author:(local&&local.author)||'',pages:row.pages||0,qt:row.qt||[],recs:row.recs||[],
      marker:local&&local.marker,
      updated:row.updated_at||nowIso(),dirty:false};
    if(!local){S.sites[row.id]=normSite(server,row.id);S.sites[row.id].dirty=false;changed=true;return;}
    if(local.dirty)return;                                   /* 내 기기 미전송분 우선 */
    if(new Date(server.updated)>new Date(local.updated||0)){
      /* 열려 있던 입력 패널의 옛 값이 새 기록을 덮어쓰지 않도록 먼저 버린다 */
      if(row.id===S.cur){discardPanel();cacheClear();view._fit=false;boxCache=new WeakMap();}
      S.sites[row.id]=normSite(server,row.id);S.sites[row.id].dirty=false;
      changed=true;}});
  if(!S.cur||!S.sites[S.cur])S.cur=Object.keys(S.sites)[0]||null;
  return changed;}
async function pullDrawFromCloud(sid,p){
  if(!SYNC_ON||!navigator.onLine)return null;
  try{var r=await sb.storage.from('tds').download(storagePath(sid,'draw',p));return r.error?null:r.data;}catch(e){return null;}}
async function pullPhotoFromCloud(sid,name){
  if(!SYNC_ON||!navigator.onLine)return null;
  try{var r=await sb.storage.from('tds').download(storagePath(sid,'photo',name));return r.error?null:r.data;}catch(e){return null;}}

/* ===================== v19 데이터 가져오기 ===================== */
async function importV19(){
  var raw=null;try{raw=localStorage.getItem(OLD_LS);}catch(e){}
  if(!raw){for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);
    if(!/^tds_v1[1-9]$/.test(k||''))continue;var v=localStorage.getItem(k);
    if(v&&v.charAt(0)==='{'){raw=v;break;}}}
  if(!raw)return 0;
  var old=null;try{old=JSON.parse(raw);}catch(e){return 0;}
  if(!old||!old.sites)return 0;
  var oldIds=Object.keys(old.sites);if(!oldIds.length)return 0;
  /* 이미 가져온 적 있으면 건너뜀 */
  var flag=await iget('meta','importedV19|'+ns());
  if(flag)return 0;
  var idmap={},n=0;
  for(var a=0;a<oldIds.length;a++){
    var oid=oldIds[a],so=old.sites[oid];if(!so)continue;
    var nid=S.sites[oid]?uuid():oid;idmap[oid]=nid;
    var st=normSite(so,nid);st.dirty=true;st.updated=nowIso();
    S.sites[nid]=st;n++;}
  /* 예전 IndexedDB(tds_v16_db)에서 도면·사진 옮기기 */
  try{
    var od=await new Promise(function(res,rej){var rq=indexedDB.open(OLD_DBN);
      rq.onsuccess=function(e){res(e.target.result);};rq.onerror=function(e){rej(e);};
      rq.onupgradeneeded=function(e){try{e.target.transaction.abort();}catch(x){}rej(new Error('none'));};});
    var stores=Array.prototype.slice.call(od.objectStoreNames);
    for(var s=0;s<stores.length;s++){
      var sn=stores[s];var kind=(sn.indexOf('photo')===0)?'photo':((sn.indexOf('draw')===0)?'draw':null);
      if(!kind)continue;
      var entries=await new Promise(function(res,rej){
        var out=[],tr=od.transaction(sn),cur=tr.objectStore(sn).openCursor();
        cur.onsuccess=function(e){var c=e.target.result;if(c){out.push({k:c.key,v:c.value});c.continue();}else res(out);};
        cur.onerror=function(e){rej(e);};});
      for(var e2=0;e2<entries.length;e2++){
        var key=String(entries[e2].k);var parts=key.split('|');
        if(parts.length<2)continue;
        var sid=idmap[parts[0]];if(!sid)continue;
        var blob=entries[e2].v;if(!(blob instanceof Blob))blob=dataURLToBlob(blob);
        if(kind==='draw'){await iput('draw',drawKey(sid,parts[1]),blob);queueFile('put','draw',sid,parts[1]);}
        else{
          var recNo=Number(parts[1]),fname=parts.slice(2).join('|')||String(Date.now());
          await iput('photo',photoKey(sid,fname),blob);queueFile('put','photo',sid,fname);
          var tgt=S.sites[sid];
          if(tgt){for(var rr=0;rr<tgt.recs.length;rr++){
            if(tgt.recs[rr].no===recNo&&tgt.recs[rr].photos.indexOf(fname)<0){tgt.recs[rr].photos.push(fname);tgt.recs[rr].ph=tgt.recs[rr].photos.length;break;}}}}}}
    od.close();
  }catch(e){}
  await iput('meta','importedV19|'+ns(),nowIso());
  return n;}

/* ===================== 초기화 ===================== */
function ensureSeed(){
  var has=false;Object.keys(S.sites).forEach(function(k){var nm=S.sites[k].name;if(nm==='예시현장'||nm==='대명자이그랜드시티')has=true;});
  if(has)return;
  var id=uuid();
  S.sites[id]={id:id,name:'예시현장',date:'',pages:0,
    qt:SEED.map(function(a){return {sp:a[0],H:a[1],W:a[2],B:a[3],R:a[4],qty:a[5]};}),
    recs:[],updated:nowIso(),dirty:true};
  if(!S.cur)S.cur=id;}
function addSite(name,date,author){
  var id=uuid();
  S.sites[id]={id:id,name:name,date:date||'',author:(author||'').trim(),pages:0,qt:[],recs:[],updated:nowIso(),dirty:true};
  S.cur=id;cacheClear();view._fit=false;save();return id;}
function buildStatic(){
  var t=$('fType');t.innerHTML='';
  TYPES.forEach(function(ty){var o=document.createElement('option');o.value=ty;o.textContent=ty;t.appendChild(o);});}
function showDate(){$('dDate').value=site().date||today();$('dAuthor').value=site().author||'';$('mDate').style.display='flex';}
function setToolbarCollapsed(on){
  $('toolbar').classList.toggle('collapsed',!!on);
  $('toolbarFold').textContent=on?'펼치기':'접기';
  try{localStorage.setItem('tds_ui_toolbar_collapsed',on?'1':'0');}catch(e){}
  setTimeout(resize,30);
}
function setModeDetailsCollapsed(on){
  $('modeBar').classList.toggle('controlsCollapsed',!!on);
  $('modeFold').textContent=on?'상세 펼치기':'상세 접기';
  try{localStorage.setItem('tds_ui_mode_details_collapsed',on?'1':'0');}catch(e){}
}
function setQtPasteCollapsed(on){
  $('qtPasteBox').classList.toggle('qtPasteCollapsed',!!on);
  $('qtPasteFold').textContent=on?'붙여넣기 펼치기':'붙여넣기 접기';
  try{localStorage.setItem('tds_ui_qt_paste_collapsed',on?'1':'0');}catch(e){}
}
function setSectionCollapsed(sec,on){
  sec.classList.toggle('collapsed',!!on);
  var b=sec.querySelector('.secToggle');if(b)b.textContent=on?'펼치기':'접기';
}
function syncAllTablesButton(){
  var secs=[].slice.call(document.querySelectorAll('.sec.foldable'));
  var all=secs.length&&secs.every(function(s){return s.classList.contains('collapsed');});
  $('tablesFoldAll').textContent=all?'표 펼치기':'표 접기';
}
function scrollToTables(sec){
  var target=sec||$('secRecords');if(!target)return;
  setTimeout(function(){target.scrollIntoView({behavior:'smooth',block:'start'});},60);
}
function bindLayoutControls(){
  try{setToolbarCollapsed(localStorage.getItem('tds_ui_toolbar_collapsed')==='1');}catch(e){setToolbarCollapsed(false);}
  try{setModeDetailsCollapsed(localStorage.getItem('tds_ui_mode_details_collapsed')==='1');}catch(e){setModeDetailsCollapsed(false);}
  try{setQtPasteCollapsed(localStorage.getItem('tds_ui_qt_paste_collapsed')==='1');}catch(e){setQtPasteCollapsed(false);}
  $('toolbarFold').addEventListener('click',function(){setToolbarCollapsed(!$('toolbar').classList.contains('collapsed'));});
  $('modeFold').addEventListener('click',function(){setModeDetailsCollapsed(!$('modeBar').classList.contains('controlsCollapsed'));});
  $('qtPasteFold').addEventListener('click',function(){setQtPasteCollapsed(!$('qtPasteBox').classList.contains('qtPasteCollapsed'));});
  $('tablesFoldAll').addEventListener('click',function(){
    var secs=[].slice.call(document.querySelectorAll('.sec.foldable'));
    var next=!secs.every(function(s){return s.classList.contains('collapsed');});
    secs.forEach(function(s){setSectionCollapsed(s,next);});
    syncAllTablesButton();
    scrollToTables(secs[0]);
  });
  document.querySelectorAll('.sec.foldable').forEach(function(sec){
    var b=sec.querySelector('.secToggle');if(!b)return;
    b.addEventListener('click',function(){setSectionCollapsed(sec,!sec.classList.contains('collapsed'));syncAllTablesButton();scrollToTables(sec);});
  });
  syncAllTablesButton();
}

async function loadState(){
  var raw=await iget('meta',stateKey());
  S=raw?JSON.parse(raw):{sites:{},cur:null};
  if(!S.sites)S.sites={};
  Object.keys(S.sites).forEach(function(id){if(!S.sites[id].id)S.sites[id].id=id;});
  normalizeAll();}

async function enterApp(user){
  UID=user?user.id:null;
  USER_NAME=userNameFromUser(user);
  if(user&&USER_NAME){try{localStorage.setItem('tds_user_name',USER_NAME);}catch(e){}}
  if(!USER_NAME){try{USER_NAME=localStorage.getItem('tds_user_name')||'';}catch(e){}}
  USER_LABEL=user?((USER_NAME?USER_NAME+' · ':'')+(user.email||user.id)):'이 기기 전용';
  LOCAL_ONLY=!user;
  SYNC_ON=!!(user&&sb);
  $('whoami').textContent=USER_LABEL;
  $('btnLogout').style.display=LOCAL_ONLY?'none':'';
  setSyncState(SYNC_ON?'동기화 대기':'서버 미사용',SYNC_ON?'':'off');
  hideAuth();

  await loadState();
  var imported=await importV19();
  ensureSeed();
  if(!S.cur||!S.sites[S.cur])S.cur=Object.keys(S.sites)[0]||null;
  if(!S.cur)addSite('새 현장',today());
  await persistNow();
  initHistory();buildStatic();bindEvents();bindCanvas();resize();
  setMode(appMode);requestPersistentStorage();
  window.addEventListener('resize',resize);
  renderAll();
  await ensurePage(1);fitView();renderAll();
  showSplash();
  if(imported)toast('이전 버전(v19) 자료 '+imported+'개 현장을 가져왔습니다');
  if(SYNC_ON)syncNow(true);}

window.addEventListener('load',async function(){
  cv=$('cv');ctx=cv.getContext('2d');
  if(window.pdfjsLib)pdfjsLib.GlobalWorkerOptions.workerSrc='lib/pdf.worker.min.js';
  if('serviceWorker' in navigator&&location.protocol!=='file:'){
    navigator.serviceWorker.register('sw.js').catch(function(){});}

  $('auGo').addEventListener('click',doAuth);
  $('auPw').addEventListener('keydown',function(e){if(e.key==='Enter')doAuth();});
  $('auToggle').addEventListener('click',function(){setAuthMode(authMode==='login'?'signup':'login');});
  $('auReset').addEventListener('click',function(){setAuthMode('reset');});
  $('splashSkip').addEventListener('click',hideSplash);
  bindLayoutControls();
  $('authLocal').addEventListener('click',function(){
    if(!confirm('서버를 쓰지 않고 이 기기에서만 사용합니다.\n다른 기기로 자료가 따라가지 않습니다. 진행할까요?'))return;
    enterApp(null);});
  setAuthMode('login');

  if(!cfgOk())await reloadConfigFromNetwork();
  if(!cfgOk()){
    $('authSub').innerHTML='아직 서버 설정(config.js)이 비어 있습니다.<br>아래 "이 기기에서만 사용하기"로 바로 쓸 수 있고, 설정을 채우면 로그인·동기화가 켜집니다.';
    showAuth();return;}
  if(!sbInit()){showAuth();authMsg('서버 연결 준비에 실패했습니다.','err');return;}
  var recoveryLink=/type=recovery/.test(location.hash+location.search);

  sb.auth.onAuthStateChange(function(evt,session){
    if(evt==='PASSWORD_RECOVERY'){showAuth();setAuthMode('newpw');return;}
    if(evt==='SIGNED_OUT'){location.reload();}});

  try{
    var g=await sb.auth.getSession();
    if(g.data&&g.data.session&&g.data.session.user){
      if(recoveryLink){showAuth();setAuthMode('newpw');return;}
      await enterApp(g.data.session.user);return;}
  }catch(e){}
  if(recoveryLink){showAuth();setAuthMode('newpw');return;}
  showAuth();
});

/* ===================== 이벤트 ===================== */
function bindEvents(){
  ['pointSize','labelSize'].forEach(function(id){
    $(id).addEventListener('input',function(){
      var st=site();if(!st)return;
      st.marker=normMarker(Object.assign({},st.marker,{point:Number($('pointSize').value),label:Number($('labelSize').value)}));
      boxCache=new WeakMap();renderMarkerSizes();save();draw();});});
  ['pointColors','boxColors'].forEach(function(id){
    $(id).addEventListener('click',function(e){
      var b=e.target.closest('button[data-color-target]');if(!b)return;
      var st=site();if(!st)return;
      var next=Object.assign({},st.marker);next[b.dataset.colorTarget]=b.dataset.color;
      st.marker=normMarker(next);renderMarkerSizes();save();draw();});});
  $('siteSel').addEventListener('change',async function(e){
    clearTimeout(draftTimer);applyPanelDraft();await persistNow();
    S.cur=e.target.value;createdStack=[];selNo=null;$('panel').style.display='none';
    cacheClear();curPage=1;view._fit=false;boxCache=new WeakMap();
    await persistNow();initHistory();renderAll();await ensurePage(1);fitView();renderAll();});
  $('btnNewSite').addEventListener('click',function(){$('nName').value='';$('nDate').value=today();$('nAuthor').value='';$('mSite').style.display='flex';});
  $('nOk').addEventListener('click',async function(){
    var nm=$('nName').value.trim();if(!nm){alert('현장명을 입력하세요');return;}
    addSite(nm,$('nDate').value||today(),$('nAuthor').value);$('mSite').style.display='none';
    createdStack=[];selNo=null;$('panel').style.display='none';
    await persistNow();initHistory();renderAll();toast('현장 "'+nm+'" 생성됨');});
  $('nX').addEventListener('click',function(){$('mSite').style.display='none';});
  $('btnDelSite').addEventListener('click',async function(){
    var st=site();if(!st)return;
    if(Object.keys(S.sites).length<=1){alert('마지막 현장은 삭제할 수 없습니다.');return;}
    if(!confirm('현장 "'+st.name+'"을(를) 삭제할까요?\n도면·사진·기록이 모두 지워지며 서버에서도 삭제됩니다.'))return;
    for(var p=1;p<=(st.pages||0);p++){try{await idel('draw',drawKey(st.id,p));}catch(e){}queueFile('del','draw',st.id,p);}
    for(var i=0;i<st.recs.length;i++){var r=st.recs[i];
      for(var j=0;j<r.photos.length;j++){try{await idel('photo',photoKey(st.id,r.photos[j]));}catch(e){}queueFile('del','photo',st.id,r.photos[j]);}}
    if(SYNC_ON){try{await sb.from('sites').update({deleted:true,updated_at:nowIso()}).eq('id',st.id);}catch(e){}}
    delete S.sites[st.id];
    S.cur=Object.keys(S.sites)[0]||null;
    cacheClear();curPage=1;view._fit=false;selNo=null;$('panel').style.display='none';
    await persistNow();initHistory();renderAll();await ensurePage(1);fitView();renderAll();
    toast('현장이 삭제되었습니다');});
  $('btnLogout').addEventListener('click',doLogout);
  $('syncState').addEventListener('click',function(){if(SYNC_ON)syncNow();else toast('서버를 사용하지 않는 모드입니다');});
  $('date').addEventListener('change',function(e){site().date=e.target.value;save();toast('조사일자 '+(e.target.value||'(없음)')+' 저장됨');});
  $('dOk').addEventListener('click',function(){var st=site();st.date=$('dDate').value||today();st.author=$('dAuthor').value.trim();save();$('mDate').style.display='none';renderAll();toast('조사일자 '+st.date+' — 조사 시작');});
  $('btnDraw').addEventListener('click',function(){$('fileDraw').click();});
  $('btnSaveAll').addEventListener('click',async function(){
    clearTimeout(draftTimer);applyPanelDraft();
    if(await persistNow()){renderRecords();renderAgg();toast('현재 입력과 조사 기록을 저장했습니다');}
    updateStorageState();if(SYNC_ON)syncNow();});
  $('modeMark').addEventListener('click',function(){setMode('mark');});
  $('modePan').addEventListener('click',function(){setMode('pan');});
  $('leaderCancel').addEventListener('click',function(){
    var no=pendingPointNo;pendingLeaderNo=null;pendingPointNo=null;
    $('leaderCancel').style.display='none';$('modeHint').textContent='도면을 클릭해 하자를 입력하세요';
    if(no!=null&&recByNo(no)){selNo=no;openPanel(recByNo(no));}
    toast('위치 추가 입력을 취소했습니다.');});
  $('fileDraw').addEventListener('change',function(e){var f=e.target.files[0];e.target.value='';if(f)openDrawFile(f);});
  $('btnQt').addEventListener('click',function(){renderQt();$('mQt').style.display='flex';});
  $('qtX').addEventListener('click',function(){$('mQt').style.display='none';renderAll();});
  $('qtDone').addEventListener('click',function(){$('mQt').style.display='none';renderAll();toast('수량표 저장됨');});
  $('qtAdd').addEventListener('click',function(){site().qt.push({sp:'',H:'',W:'',B:'',R:'',qty:''});saveH();renderQt();});
  $('qtClear').addEventListener('click',function(){if(!confirm('수량표 전체를 비울까요?'))return;site().qt=[];saveH();renderQt();renderAgg();});
  $('qtParse').addEventListener('click',function(){
    var rows=parseQtText($('qtTxt').value);
    if(!rows.length){alert('파싱된 행이 없습니다. 형식을 확인하세요.');return;}
    rows.forEach(function(r){site().qt.push(r);});saveH();renderQt();renderAgg();toast(rows.length+'행 추가됨');});
  $('qtPdf').addEventListener('click',async function(){
    if(!pdfMem){alert('이 세션에서 연 PDF가 없습니다. [① 도면 열기]로 PDF를 먼저 열어 주세요. (자동 복원된 도면은 이미지라 텍스트 추출이 불가)');return;}
    var out=[];
    for(var p=1;p<=pdfMem.numPages;p++){var pg=await pdfMem.getPage(p);var tc=await pg.getTextContent();
      out.push(tc.items.map(function(it){return it.str;}).join(' '));}
    $('qtTxt').value=out.join('\n');toast('PDF 텍스트 추출 완료 — 수량표 부분만 남기고 [붙여넣기 파싱]');});
  $('qtAreaOcr').addEventListener('click',openAreaOcr);
  $('ocrX').addEventListener('click',function(){$('mOcr').style.display='none';});
  $('ocrCancel').addEventListener('click',function(){$('mOcr').style.display='none';});
  $('ocrRun').addEventListener('click',runAreaOcr);
  $('ocrCanvas').addEventListener('pointerdown',function(e){
    if(!ocrView.img)return;this.setPointerCapture(e.pointerId);
    var p=ocrToImg(ocrCanvasPoint(e));ocrView.drag={a:p,b:p};drawOcrCanvas();});
  $('ocrCanvas').addEventListener('pointermove',function(e){
    if(!ocrView.drag)return;ocrView.drag.b=ocrToImg(ocrCanvasPoint(e));drawOcrCanvas();});
  $('ocrCanvas').addEventListener('pointerup',function(e){
    if(!ocrView.drag)return;ocrView.drag.b=ocrToImg(ocrCanvasPoint(e));ocrSel=normRect(ocrView.drag.a,ocrView.drag.b,ocrView.img);ocrView.drag=null;drawOcrCanvas();});
  $('qtOcrBtn').addEventListener('click',function(){$('fileOcr').click();});
  $('fileOcr').addEventListener('change',async function(e){
    var f=e.target.files[0];e.target.value='';if(!f)return;
    try{
      await runOcrBlob(f);
    }catch(err){alert('OCR 실패: '+err);}});
  $('btnUndo').addEventListener('click',function(){undoHistory();});
  $('btnRedo').addEventListener('click',function(){redoHistory();});
  $('btnClean').addEventListener('click',function(){cleanEmpty();});
  $('btnRenum').addEventListener('click',function(){renumber();});
  $('pPrev').addEventListener('click',async function(){
    if(curPage>1){curPage--;selNo=null;view._fit=false;updPageInd();draw();await ensurePage(curPage);fitView();}});
  $('pNext').addEventListener('click',async function(){
    var st=site();if(st&&curPage<(st.pages||1)){curPage++;selNo=null;view._fit=false;updPageInd();draw();await ensurePage(curPage);fitView();}});
  $('zi').addEventListener('click',function(){view.s=Math.min(8,view.s*1.25);draw();});
  $('zo').addEventListener('click',function(){view.s=Math.max(0.04,view.s/1.25);draw();});
  $('zf').addEventListener('click',fitView);
  $('pClose').addEventListener('click',closePanel);
  $('pSave').addEventListener('click',function(){savePanel();});
  $('pDel').addEventListener('click',function(){if(selNo!=null)delRec(selNo,false);});
  $('fItem').addEventListener('change',function(e){
    var n=parseInt(e.target.value,10)||0;applyPanelDraft();selItem=n;
    var r=recByNo(selNo);if(r)openPanel(r);});
  $('btnAddItem').addEventListener('click',addItem);
  $('btnDelItem').addEventListener('click',delItem);
  $('btnAddPoint').addEventListener('click',startAddPoint);
  $('fSp').addEventListener('change',function(){
    var r=recByNo(selNo);
    if(r)buildSpec({sp:$('fSp').value,H:$('fH').value,W:$('fW').value,B:$('fB').value,R:$('fR').value});
    queueDraftSave();});
  $('fSpec').addEventListener('change',function(e){
    var i=parseInt(e.target.value,10);
    if(i>=0&&site().qt[i]){var q=site().qt[i];$('fH').value=q.H;$('fW').value=q.W;$('fB').value=q.B;$('fR').value=q.R;}
    queueDraftSave();});
  ['fH','fW','fB','fR','fQty','fMemo'].forEach(function(id){$(id).addEventListener('input',queueDraftSave);});
  $('fType').addEventListener('change',queueDraftSave);

  async function addSelectedPhotos(e,fromCamera){
    var r=recByNo(selNo);var fs=Array.prototype.slice.call(e.target.files);e.target.value='';
    if(!r||!fs.length)return;
    if(fromCamera)queueCaptured(r,fs);   /* 원본을 기기 저장 대기열에 (앱 저장분은 압축본) */
    toast('사진 압축·저장 중…');await requestPersistentStorage();
    var sid=site().id,saved=0;
    for(var i=0;i<fs.length;i++){
      try{
        var blob=await shrink(fs[i],1280,0.70);
        var name=pad3(r.no)+'_'+Date.now()+'_'+i+'.jpg';
        try{await iput('photo',photoKey(sid,name),blob);}
        catch(first){blob=await shrink(fs[i],960,0.56);await iput('photo',photoKey(sid,name),blob);}
        r.photos.push(name);queueFile('put','photo',sid,name);saved++;
      }catch(err){
        alert('사진 '+(i+1)+' 저장에 실패했습니다. 앞서 저장된 '+saved+'장은 유지됩니다. 저장공간을 확보한 뒤 나머지를 다시 첨부하세요.');break;}}
    r.ph=r.photos.length;save();
    $('phCnt').textContent=r.ph;renderRecords();updateStorageState();
    toast('사진 '+saved+'장 저장됨');
    if(fromCamera){
      var auto=await autoSaveCaptured();
      if(!auto&&deviceQueue.length)
        toast(IS_IOS
          ?'사진첩 저장은 [📱 촬영본 '+deviceQueue.length+'장 사진첩에 저장]을 눌러 한 번에 하세요'
          :'기기 저장 대기 '+deviceQueue.length+'장 — 상단 [📱 미저장] 칩을 누르세요');}}
  $('btnPhoto').addEventListener('click',function(){
    $('photoTip').textContent=IS_IOS
      ?'아이폰: 앱 안에서 찍은 사진은 사진첩에 자동으로 들어가지 않습니다. 촬영 후 [📱 사진첩에 저장]을 한 번 누르면 모아 둔 촬영본이 한꺼번에 저장됩니다. (카메라 앱으로 먼저 찍고 [사진첩 선택]으로 넣어도 됩니다)'
      :'갤럭시/PC: [촬영본 자동 저장]이 켜져 있으면 찍는 즉시 기기에도 저장됩니다. 갤러리의 Download 앨범에서 보입니다.';
    $('mPhotoChoice').style.display='flex';});
  $('photoCamera').addEventListener('click',function(){$('mPhotoChoice').style.display='none';$('fileCamera').click();});
  $('photoGallery').addEventListener('click',function(){$('mPhotoChoice').style.display='none';$('filePhoto').click();});
  $('photoCancel').addEventListener('click',function(){$('mPhotoChoice').style.display='none';});
  $('btnSaveDevice').addEventListener('click',saveCapturedToDevice);
  $('devChip').addEventListener('click',saveCapturedToDevice);
  $('autoSaveTgl').addEventListener('change',function(e){
    setAutoSave(e.target.checked);
    if(e.target.checked&&IS_IOS)toast('아이폰은 사진첩 저장에 탭이 필요합니다 — 촬영 후 [📱 사진첩에 저장]을 눌러 주세요');
    else toast(e.target.checked?'촬영본 자동 저장 켜짐':'촬영본 자동 저장 꺼짐');
    if(e.target.checked)autoSaveCaptured();});
  $('autoSaveTgl').checked=autoSaveOn();
  updateDeviceSaveButton();
  $('fileCamera').addEventListener('change',function(e){addSelectedPhotos(e,true);});
  $('filePhoto').addEventListener('change',function(e){addSelectedPhotos(e,false);});
  $('btnPhClear').addEventListener('click',async function(){
    var r=recByNo(selNo);if(!r)return;
    if(!confirm('No.'+r.no+'의 사진 '+r.photos.length+'장을 모두 삭제할까요?'))return;
    var sid=site().id;
    for(var i=0;i<r.photos.length;i++){try{await idel('photo',photoKey(sid,r.photos[i]));}catch(e){}queueFile('del','photo',sid,r.photos[i]);}
    r.photos=[];r.ph=0;save();$('phCnt').textContent='0';renderRecords();});
  $('btnPng').addEventListener('click',function(){expPng();});
  $('btnPdf').addEventListener('click',function(){expPdf();});
  $('btnSheet').addEventListener('click',function(){photoSheet();});
  $('btnCsvA').addEventListener('click',csvAgg);
  $('btnCsvD').addEventListener('click',csvDetail);
  $('btnZip').addEventListener('click',function(){exportSiteZip();});
  $('btnBk').addEventListener('click',function(){backup();});
  $('btnRs').addEventListener('click',function(){$('fileRestore').click();});
  $('btnInstall').addEventListener('click',function(){$('mInstall').style.display='flex';});
  $('installX').addEventListener('click',function(){$('mInstall').style.display='none';});
  $('btnTips').addEventListener('click',function(){$('mTips').style.display='flex';});
  $('tipsX').addEventListener('click',function(){$('mTips').style.display='none';});
  $('fileRestore').addEventListener('change',function(e){var f=e.target.files[0];e.target.value='';if(f)restore(f);});
  ['mSite','mDate','mQt','mPhotoChoice','mTips'].forEach(function(id){
    $(id).addEventListener('click',function(e){if(e.target===$(id)){$(id).style.display='none';if(id==='mQt')renderAll();}});});
  document.addEventListener('keydown',function(e){
    var mod=e.ctrlKey||e.metaKey,key=(e.key||'').toLowerCase();
    if(mod&&key==='z'){e.preventDefault();if(e.shiftKey)redoHistory();else undoHistory();return;}
    if(mod&&key==='y'){e.preventDefault();redoHistory();return;}
    if(e.key==='Escape'){['mSite','mDate','mQt','mPhotoChoice','mTips'].forEach(function(id){
      if($(id).style.display==='flex'){$(id).style.display='none';if(id==='mQt')renderAll();}});}});
  window.addEventListener('online',function(){setSyncState('동기화 대기','');if(SYNC_ON)syncNow(true);});
  window.addEventListener('offline',function(){setSyncState('오프라인','off');});
  window.addEventListener('pagehide',function(){clearTimeout(draftTimer);applyPanelDraft();persistNow();});
  document.addEventListener('visibilitychange',function(){
    if(document.visibilityState==='hidden'){clearTimeout(draftTimer);applyPanelDraft();persistNow();}
    else if(SYNC_ON&&navigator.onLine)scheduleSync();});
  /* 메모리 압박 시 도면 캐시 비우기 (안드로이드 크롬) */
  if('onfreeze' in document)document.addEventListener('freeze',function(){cacheClear();});
}

