// 端到端浏览器冒烟：通过 CDP 驱动真实 Chrome 操作 index.html
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'file:///D:/code/startup_projects/engineering-playbook/keepsake/index.html';
const PORT = 9333;

function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
function httpGet(path){
  return new Promise((res,rej)=>{
    http.get({host:'127.0.0.1',port:PORT,path},r=>{
      let d=''; r.on('data',c=>d+=c); r.on('end',()=>res(d));
    }).on('error',rej);
  });
}

(async()=>{
  const chrome = spawn(CHROME, [
    '--headless=new','--disable-gpu','--no-sandbox','--window-size=1440,1000','--window-size=1440,1000',
    '--remote-debugging-port='+PORT,
    '--user-data-dir=D:/code/startup_projects/engineering-playbook/keepsake/__cdp_profile',
    URL
  ], {stdio:'ignore'});

  try {
    // 等 CDP 就绪
    let targets;
    for (let i=0;i<40;i++){
      try { targets = JSON.parse(await httpGet('/json/list')); if(targets.find(t=>t.type==='page')) break; } catch(e){}
      await sleep(250);
    }
    const page = targets.find(t=>t.type==='page');
    if(!page) throw new Error('CDP page target not found');

    const WebSocket = global.WebSocket;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res,rej)=>{ ws.onopen=res; ws.onerror=rej; });

    let id=0; const pending={};
    ws.onmessage=(ev)=>{
      const m=JSON.parse(ev.data);
      if(m.id && pending[m.id]){ pending[m.id](m); delete pending[m.id]; }
    };
    function cdp(method, params={}){
      return new Promise((res)=>{ const myid=++id; pending[myid]=res; ws.send(JSON.stringify({id:myid,method,params})); });
    }
    async function evaluate(expr){
      const r = await cdp('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});
      if(r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
      return r.result.result.value;
    }
    await cdp('Runtime.enable');
    await sleep(600); // 等页面 init

    // 清零上次运行残留的 localStorage，保证测试可重复（复用同一 CDP profile）
    await evaluate(`localStorage.removeItem('keepsake-data'); true`);
    await cdp('Page.reload',{ignoreCache:true});
    await sleep(700);

    const results=[];
    function check(name, cond, detail){ results.push({name,pass:!!cond,detail}); }

    // 1. 初始状态
    let r = await evaluate(`JSON.stringify({items:keepsake.getData().items.length,list:keepsake.getData().lists.map(l=>l.name)})`);
    let d = JSON.parse(r);
    check('初始空数据+未分类列表', d.items===0 && d.list.includes('未分类'), JSON.stringify(d));

    // 2. 新建列表（走 UI：调用领域函数）
    r = await evaluate(`(function(){ var r=keepsake.createList('前端'); return JSON.stringify({ok:r.ok,name:keepsake.getData().lists.map(l=>l.name)}); })()`);
    d=JSON.parse(r);
    check('新建列表', d.ok && d.name.includes('前端'), JSON.stringify(d));

    // 3. 新建收藏，勾选前端+未分类（多对多）
    r = await evaluate(`(function(){
      var lid=keepsake.getData().lists.find(l=>l.name==='前端').id;
      var r=keepsake.createItem({url:'https://example.com/a',title:'测试收藏',note:'备注<script>alert(1)</script>',listIds:[lid,'__uncategorized__']});
      return JSON.stringify({ok:r.ok,id:r.value&&r.value.id,lids:r.value&&r.value.listIds});
    })()`);
    d=JSON.parse(r);
    check('新增收藏并归属2个列表', d.ok && d.lids.length===2, JSON.stringify(d));
    const itemId=d.id;

    // 4. 多对多可见性 + XSS 转义（渲染后 DOM 不应有可执行 script 标签）
    r = await evaluate(`(function(){
      var lid=keepsake.getData().lists.find(l=>l.name==='前端').id;
      var inFront=keepsake.getItemsByList(lid).some(i=>i.id==='${itemId}');
      var inUncat=keepsake.getItemsByList('__uncategorized__').some(i=>i.id==='${itemId}');
      var cardHtml=document.querySelector('.card')?document.querySelector('.card').innerHTML:'';
      var safe=cardHtml.indexOf('&lt;script&gt;')>=0 && cardHtml.indexOf('<script>alert')<0;
      return JSON.stringify({inFront,inUncat,safe});
    })()`);
    d=JSON.parse(r);
    check('多对多两列表均可见', d.inFront && d.inUncat, JSON.stringify(d));
    check('XSS 备注被转义', d.safe, JSON.stringify(d));

    // 5. 搜索
    r = await evaluate(`JSON.stringify(keepsake.searchItems('测试','global').length)`);
    check('搜索命中', Number(r)===1, 'hits='+r+' type='+typeof r);

    // 6. 删除列表（级联语义）：多归属收藏仍保留（前端 + 未分类，删前端后只剩未分类）
    r = await evaluate(`(function(){
      window.confirm=function(){return true;};
      var lid=keepsake.getData().lists.find(l=>l.name==='前端').id;
      keepsake.deleteList(lid);
      var it=keepsake.getData().items.find(i=>i.id==='${itemId}');
      return JSON.stringify({alive:!!it,lids:it&&it.listIds});
    })()`);
    d=JSON.parse(r);
    check('删列表后多归属收藏保留、移除被删归属', d.alive && d.lids.length===1 && d.lids[0]==='__uncategorized__', JSON.stringify(d));

    // 7. 两阶段合并
    r = await evaluate(`(function(){
      var inc={version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[{id:'${itemId}',url:'https://example.com/a',title:'测试收藏',note:'备注<script>alert(1)</script>',listIds:['__uncategorized__'],createdAt:1,updatedAt:1}]};
      var before=keepsake.getData().items.length;
      var m=keepsake.buildMerge(keepsake.normalize(inc));
      var after=keepsake.getData().items.length;
      return JSON.stringify({conflicts:m.conflicts.length,before:before,after:after});
    })()`);
    d=JSON.parse(r);
    check('阶段一不落库', d.before===d.after, JSON.stringify(d));

    // 8b. 契约函数 importJSON/applyImport 可调用性（不依赖 DOM）
    var contract = await evaluate(`(function(){
      var has = typeof keepsake.importJSON==='function' && typeof keepsake.applyImport==='function' && typeof keepsake.exportJSON==='function';
      return JSON.stringify({has:has});
    })()`);
    var cj = JSON.parse(contract);
    check('契约函数 importJSON/applyImport/exportJSON 已暴露', cj.has, JSON.stringify(cj));

    // 8b. 契约函数 importJSON/applyImport 可调用性（不依赖 DOM）
    var contract = await evaluate(`(function(){
      var has = typeof keepsake.importJSON==='function' && typeof keepsake.applyImport==='function' && typeof keepsake.exportJSON==='function';
      return JSON.stringify({has:has});
    })()`);
    var cj = JSON.parse(contract);
    // 8. 控制台错误检查
    const logs = await evaluate(`window.__errs ? window.__errs.length : -1`);

    // 9. 长按拖拽：同级排序 / 跨层级移入 / 持久化
    async function mouse(type,x,y){
      return cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
    }
    async function rectOf(name){
      const s = await evaluate(`(function(){var l=keepsake.getData().lists.find(x=>x.name==='${name}');var el=document.querySelector('.list-item[data-id="'+l.id+'"]');if(!el)return null;var r=el.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2,top:r.y,bottom:r.bottom,id:l.id});})()`);
      return s ? JSON.parse(s) : null;
    }
    await evaluate(`localStorage.setItem('keepsake-data',JSON.stringify({version:1,lists:[
      {id:'__uncategorized__',name:'未分类',parentId:null,order:0,updatedAt:1},
      {id:'t1',name:'甲',parentId:null,order:0,updatedAt:1},
      {id:'t2',name:'乙',parentId:null,order:1,updatedAt:1},
      {id:'t3',name:'丙',parentId:null,order:2,updatedAt:1}
    ],items:[]})); location.reload(); true`);
    await sleep(800);
    let p1 = await rectOf('甲'), p2 = await rectOf('乙');
    await mouse('mousePressed',p1.x,p1.y);
    await sleep(460); // 超过 380ms 长按阈值
    await mouse('mouseMoved',p2.x,p2.bottom-3);
    await sleep(80);
    await mouse('mouseReleased',p2.x,p2.bottom-3);
    await sleep(200);
    r = await evaluate(`JSON.stringify(keepsake.childrenOf(null).map(l=>l.name))`);
    d = JSON.parse(r);
    check('长按拖拽同级排序（甲移到乙之后）', d.join(',')==='未分类,乙,甲,丙', JSON.stringify(d));

    p1 = await rectOf('甲'); p2 = await rectOf('丙');
    await mouse('mousePressed',p1.x,p1.y);
    await sleep(460);
    await mouse('mouseMoved',p2.x,(p2.top+p2.bottom)/2);
    await sleep(80);
    await mouse('mouseReleased',p2.x,(p2.top+p2.bottom)/2);
    await sleep(200);
    r = await evaluate(`(function(){var bing=keepsake.getData().lists.find(l=>l.name==='丙');var jia=keepsake.getData().lists.find(l=>l.name==='甲');var saved=JSON.parse(localStorage.getItem('keepsake-data')).lists.find(l=>l.name==='甲');return JSON.stringify({roots:keepsake.childrenOf(null).map(l=>l.name),kids:keepsake.childrenOf(bing.id).map(l=>l.name),parent:jia.parentId,savedParent:saved.parentId,bingId:bing.id});})()`);
    d = JSON.parse(r);
    check('长按拖拽跨层级移入子目录并持久化', d.kids.join(',')==='甲' && d.roots.join(',')==='未分类,乙,丙' && d.parent===d.bingId && d.savedParent===d.bingId, JSON.stringify(d));

    // 拖到二级目录中部：降级为同级 after，不产生第三层
    p1 = await rectOf('乙'); p2 = await rectOf('甲');
    await mouse('mousePressed',p1.x,p1.y);
    await sleep(460);
    await mouse('mouseMoved',p2.x,(p2.top+p2.bottom)/2);
    await sleep(80);
    await mouse('mouseReleased',p2.x,(p2.top+p2.bottom)/2);
    await sleep(200);
    r = await evaluate(`JSON.stringify({depth:keepsake.listDepth('t2'),parent:keepsake.getData().lists.find(l=>l.id==='t2').parentId,bingId:keepsake.getData().lists.find(l=>l.name==='丙').id})`);
    d = JSON.parse(r);
    check('拖到二级目录中部不产生第三层', d.depth===2 && d.parent===d.bingId, JSON.stringify(d));

    // 短按仍是普通点击（定位目录），不进入拖拽；等过拖拽后的 click 抑制窗口
    await sleep(400);
    p1 = await rectOf('甲');
    await mouse('mousePressed',p1.x,p1.y);
    await sleep(90);
    await mouse('mouseReleased',p1.x,p1.y);
    await sleep(150);
    r = await evaluate(`JSON.stringify({active:document.querySelector('.list-item[data-id="t1"]').classList.contains('active')})`);
    d = JSON.parse(r);
    check('短按仍为普通点击定位', d.active, JSON.stringify(d));

    // 拖到侧栏空白处：提升到顶层
    p1 = await rectOf('甲');
    const aside = await evaluate(`(function(){var r=document.getElementById('lists').getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.bottom-14});})()`);
    const a = JSON.parse(aside);
    await mouse('mousePressed',p1.x,p1.y);
    await sleep(460);
    await mouse('mouseMoved',a.x,a.y);
    await sleep(80);
    await mouse('mouseReleased',a.x,a.y);
    await sleep(200);
    r = await evaluate(`JSON.stringify({depth:keepsake.listDepth('t1'),roots:keepsake.childrenOf(null).map(l=>l.name)})`);
    d = JSON.parse(r);
    check('拖到侧栏空白处提升到顶层', d.depth===1 && d.roots.includes('甲'), JSON.stringify(d));

    // 10. 卡片长按拖拽：组内排序 + 跨目录移动
    await evaluate(`localStorage.setItem('keepsake-data',JSON.stringify({version:1,lists:[
      {id:'__uncategorized__',name:'未分类',parentId:null,order:0,updatedAt:1},
      {id:'G1',name:'甲组',parentId:null,order:0,updatedAt:1},
      {id:'G2',name:'乙组',parentId:null,order:1,updatedAt:1}
    ],items:[
      {id:'c1',url:'https://one.example',title:'卡片一',note:'',listIds:['G1'],createdAt:100,updatedAt:100},
      {id:'c2',url:'https://two.example',title:'卡片二',note:'',listIds:['G1'],createdAt:200,updatedAt:200},
      {id:'c3',url:'https://three.example',title:'卡片三',note:'',listIds:['G2'],createdAt:300,updatedAt:300}
    ]})); location.reload(); true`);
    await sleep(800);
    async function cardRect(id){
      const s = await evaluate(`(function(){var el=document.querySelector('.card[data-id="${id}"]');if(!el)return null;var r=el.getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2,left:r.left,w:r.width});})()`);
      return s ? JSON.parse(s) : null;
    }
    // 组内：把 c1（后）拖到 c2（前）左侧 → c1 在前
    let c1 = await cardRect('c1'), c2 = await cardRect('c2');
    await mouse('mousePressed',c1.x,c1.y);
    await sleep(460);
    await mouse('mouseMoved',c2.left+4,c2.y);
    await sleep(80);
    await mouse('mouseReleased',c2.left+4,c2.y);
    await sleep(200);
    r = await evaluate(`JSON.stringify(keepsake.getItemsByList('G1').map(i=>i.id))`);
    d = JSON.parse(r);
    check('卡片长按拖拽组内排序', d.join(',')==='c1,c2', JSON.stringify(d));

    // 跨目录：把 c1 拖到左栏「乙组」目录项 → 从甲组移到乙组
    c1 = await cardRect('c1');
    const navG2 = await evaluate(`(function(){var el=Array.prototype.find.call(document.querySelectorAll('#lists .list-item'),x=>x.textContent.indexOf('乙组')>=0);if(!el)return null;var r=el.getBoundingClientRect();return JSON.stringify({x:r.x+20,y:r.y+r.height/2});})()`);
    const ng = JSON.parse(navG2);
    await mouse('mousePressed',c1.x,c1.y);
    await sleep(460);
    await mouse('mouseMoved',ng.x,ng.y);
    await sleep(80);
    await mouse('mouseReleased',ng.x,ng.y);
    await sleep(200);
    r = await evaluate(`JSON.stringify({g1:keepsake.getItemsByList('G1').map(i=>i.id),g2:keepsake.getItemsByList('G2').map(i=>i.id),lids:keepsake.getData().items.find(i=>i.id==='c1').listIds,saved:JSON.parse(localStorage.getItem('keepsake-data')).items.find(i=>i.id==='c1').listIds})`);
    d = JSON.parse(r);
    check('卡片长按拖拽跨目录移动并持久化', d.g1.join(',')==='c2' && d.g2.indexOf('c1')>=0 && d.lids.join(',')==='G2' && d.saved.join(',')==='G2', JSON.stringify(d));

    // 短按卡片不进入拖拽态（click 跳转由浏览器原生处理，此处验证无拖拽残留）
    await sleep(400);
    c1 = await cardRect('c1');
    await mouse('mousePressed',c1.x,c1.y);
    await sleep(80);
    const shortState = JSON.parse(await evaluate(`JSON.stringify({src:!!document.querySelector('.card.drag-source'),ghost:!!document.querySelector('.drag-ghost')})`));
    await mouse('mouseReleased',c1.x,c1.y);
    await sleep(120);
    check('卡片短按不进入拖拽态', !shortState.src && !shortState.ghost, JSON.stringify(shortState));

    // 子目录 tab 下的卡片拖动：orders 键为顶层分组，渲染必须按 root order，拖后 DOM 顺序要跟着变（回归“拖不动”）
    await sleep(400);
    await evaluate(`keepsake.setData({version:1,lists:[
      {id:'__uncategorized__',name:'未分类',parentId:null,order:0,updatedAt:1},
      {id:'G1',name:'我的收藏',parentId:null,order:1,updatedAt:1},
      {id:'ETH',name:'eth',parentId:'G1',order:0,updatedAt:1}],
      items:[
      {id:'c1',url:'https://one.example',title:'A-one',note:'',listIds:['ETH'],createdAt:100,updatedAt:100},
      {id:'c2',url:'https://two.example',title:'B-two',note:'',listIds:['ETH'],createdAt:200,updatedAt:200},
      {id:'c3',url:'https://three.example',title:'C-three',note:'',listIds:['ETH'],createdAt:300,updatedAt:300}]}); 
      render();
      (function(){var b=document.querySelector('.subtabs button[data-sub="ETH"]');if(b)b.click();})(); true`);
    await sleep(250);
    const beforeDom = JSON.parse(await evaluate(`JSON.stringify([].map.call(document.querySelectorAll('.card[data-id]'),e=>e.getAttribute('data-id')))`));
    const cr1 = await cardRect('c1');
    const cr3 = await cardRect('c3');
    await mouse('mousePressed',cr1.x,cr1.y);
    await sleep(460);
    const dropX = cr3.left + cr3.w*0.8;
    await mouse('mouseMoved',dropX,cr3.y);
    await sleep(80);
    await mouse('mouseReleased',dropX,cr3.y);
    await sleep(200);
    const afterDom = JSON.parse(await evaluate(`JSON.stringify([].map.call(document.querySelectorAll('.card[data-id]'),e=>e.getAttribute('data-id')))`));
    const subOrders = JSON.parse(await evaluate(`JSON.stringify({o:keepsake.getData().items.map(i=>({id:i.id,o:i.orders.G1})),saved:JSON.parse(localStorage.getItem('keepsake-data')).items.map(i=>({id:i.id,o:i.orders.G1}))})`));
    check('子目录tab下拖动后DOM顺序随orders变化', beforeDom.join(',')==='c3,c2,c1' && afterDom.join(',')==='c3,c1,c2' && subOrders.o.find(x=>x.id==='c1').o===10 && subOrders.saved.find(x=>x.id==='c1').o===10, JSON.stringify({beforeDom,afterDom,subOrders}));

    // 级联删除：删顶层目录连带子目录与其中收藏；多归属收藏保留
    await sleep(200);
    r = await evaluate(`(function(){
      window.confirm=function(){return true;};
      keepsake.setData({version:1,lists:[
        {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
        {id:'TOP',name:'顶层',parentId:null,updatedAt:1},
        {id:'SUB',name:'子目录',parentId:'TOP',updatedAt:1},
        {id:'OTHER',name:'其他',parentId:null,updatedAt:1}],
        items:[
        {id:'only',url:'https://a.example',title:'仅子目录',listIds:['SUB'],createdAt:1,updatedAt:1},
        {id:'multi',url:'https://b.example',title:'子目录与其他',listIds:['SUB','OTHER'],createdAt:2,updatedAt:2}]});
      render();
      var res=keepsake.deleteList('TOP');
      var d=keepsake.getData();
      return JSON.stringify({res:res,lists:d.lists.map(l=>l.id),items:d.items.map(i=>({id:i.id,lids:i.listIds})),saved:JSON.parse(localStorage.getItem('keepsake-data')).lists.map(l=>l.id)});
    })()`);
    d = JSON.parse(r);
    check('级联删除顶层连带子目录与仅归属收藏，多归属收藏保留', d.res.deletedLists===2 && d.res.deletedItems===1 && d.lists.join()==='__uncategorized__,OTHER' && d.items.length===1 && d.items[0].id==='multi' && d.items[0].lids.join()==='OTHER' && d.saved.join()==='__uncategorized__,OTHER', JSON.stringify(d));

    // 删除目录的确认改为页面内模态框（与删除收藏一致），不再使用原生 confirm
    r = await evaluate(`(function(){
      window.confirm=function(){throw new Error('原生 confirm 不应再被调用');};
      keepsake.setData({version:1,lists:[
        {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
        {id:'TOPX',name:'待删顶层',parentId:null,updatedAt:1},
        {id:'SUBX',name:'待删子目录',parentId:'TOPX',updatedAt:1}
      ],items:[]});
      render();
      var btn=document.querySelector('.list-item[data-id="TOPX"] [data-act="del"]');
      if(!btn) return JSON.stringify({err:'no del button'});
      btn.click();
      var modal=document.getElementById('confirm-modal');
      var out={hidden:modal.hidden, title:document.getElementById('confirm-title').textContent, msg:document.getElementById('confirm-msg').textContent};
      document.getElementById('confirm-cancel').click();
      out.afterCancel=keepsake.getData().lists.some(l=>l.id==='TOPX');
      btn.click();
      document.getElementById('confirm-ok').click();
      out.afterOk=keepsake.getData().lists.map(l=>l.id).join(',');
      return JSON.stringify(out);
    })()`);
    d = JSON.parse(r);
    check('删除目录走页面内确认弹窗：取消不删、确认才删', !d.err && d.hidden===false && d.title==='确认操作' && d.msg.indexOf('待删顶层')>=0 && d.msg.indexOf('1 个子列表')>=0 && d.afterCancel===true && d.afterOk==='__uncategorized__', JSON.stringify(d));

    // 导入放置方式：flat 平铺为一级 / nest 归拢到新建顶层
    r = await evaluate(`(function(){
      var nativeAlerts=0; window.alert=function(){nativeAlerts++;}; // 应为 0：改走页面内提示
      var raw={version:1,lists:[
        {id:'ROOT',name:'包装',parentId:null,order:0,updatedAt:1},
        {id:'K1',name:'甲分类',parentId:'ROOT',order:0,updatedAt:1},
        {id:'K2',name:'乙分类',parentId:'ROOT',order:1,updatedAt:1}
      ],items:[{id:'it1',url:'https://k.example',title:'K',note:'',listIds:['K1'],createdAt:1,updatedAt:1}]};
      function run(mode){
        keepsake.setData({version:1,lists:[],items:[]});
        var placed=keepsake.applyPlacement(raw,mode,'我的集合','x.json');
        var normalized=keepsake.normalize(placed);
        var merged=keepsake.buildMerge(normalized);
        keepsake.applyImport(merged,{});
        var d=keepsake.getData();
        return {roots:d.lists.filter(l=>!l.parentId&&l.id!=='__uncategorized__').map(l=>l.name),
                total:d.lists.length, items:d.items.length};
      }
      var flat=run('flat'), nest=run('nest');
      var nm=document.getElementById('notice-modal');
      return JSON.stringify({flat:flat, nest:nest, nativeAlerts:nativeAlerts,
        noticeHidden:nm.hidden, noticeTitle:document.getElementById('notice-title').textContent, noticeMsg:document.getElementById('notice-msg').textContent});
    })()`);
    d = JSON.parse(r);
    check('导入 flat：包装根被丢弃、两分类成为一级目录', !d.flat.roots.includes('包装') && d.flat.roots.includes('甲分类') && d.flat.roots.includes('乙分类') && d.flat.total===3 && d.flat.items===1, JSON.stringify(d.flat));
    check('导入 nest：归拢到指定顶层目录、子分类不升级', d.nest.roots.join()==='我的集合' && d.nest.total===4 && d.nest.items===1, JSON.stringify(d.nest));
    check('导入完成走页面内提示弹窗、不触发原生 alert', d.nativeAlerts===0 && d.noticeHidden===false && d.noticeTitle==='导入完成' && d.noticeMsg.indexOf('新增')>=0, JSON.stringify({nativeAlerts:d.nativeAlerts,noticeHidden:d.noticeHidden,noticeTitle:d.noticeTitle,noticeMsg:d.noticeMsg}));

    // 导入弹窗交互：importJSON 设置原始 incoming 后，切换放置方式单选项重算预览摘要
    r = await evaluate(`(async function(){
      window.alert=function(){};
      var raw={version:1,lists:[
        {id:'ROOT',name:'包装',parentId:null,order:0,updatedAt:1},
        {id:'K1',name:'甲分类',parentId:'ROOT',order:0,updatedAt:1}
      ],items:[]};
      var file=new File([JSON.stringify(raw)],'demo.json',{type:'application/json'});
      await keepsake.importJSON(file);
      var radioFlat=document.querySelector('input[name="place-mode"][value="flat"]');
      var radioNest=document.querySelector('input[name="place-mode"][value="nest"]');
      radioFlat.checked=true;
      radioFlat.dispatchEvent(new Event('change',{bubbles:true}));
      var flatSummary=document.getElementById('import-summary').textContent;
      radioNest.checked=true;
      radioNest.dispatchEvent(new Event('change',{bubbles:true}));
      var nestSummary=document.getElementById('import-summary').textContent;
      var nameDisabled=document.getElementById('import-top-name').disabled;
      radioFlat.checked=true;
      radioFlat.dispatchEvent(new Event('change',{bubbles:true}));
      var backFlat=document.getElementById('import-summary').textContent;
      return JSON.stringify({flatSummary:flatSummary,nestSummary:nestSummary,backFlat:backFlat,nameDisabled:nameDisabled});
    })()`);
    d = JSON.parse(r);
    check('导入弹窗切换放置方式重算摘要', d.flatSummary.indexOf('平铺为一级目录')>=0 && d.nestSummary.indexOf('归拢到顶层目录')>=0 && d.nameDisabled===false && d.backFlat.indexOf('平铺为一级目录')>=0, JSON.stringify(d));

    // 子目录 tab：「全部」置于末位、默认选中第一个子目录，内容区默认收敛到第一个子类
    await sleep(200);
    await evaluate(`keepsake.setData({version:1,lists:[
      {id:'__uncategorized__',name:'未分类',parentId:null,order:0,updatedAt:1},
      {id:'R9',name:'测试根',parentId:null,order:1,updatedAt:1},
      {id:'R9A',name:'子类甲',parentId:'R9',order:0,updatedAt:1},
      {id:'R9B',name:'子类乙',parentId:'R9',order:1,updatedAt:1}],
      items:[
      {id:'t1',url:'https://t1.example',title:'T1',note:'',listIds:['R9A'],createdAt:100,updatedAt:100},
      {id:'t2',url:'https://t2.example',title:'T2',note:'',listIds:['R9B'],createdAt:200,updatedAt:200}]});
      render(); true`);
    await sleep(200);
    const tabState = JSON.parse(await evaluate(`JSON.stringify((function(){
      var bar=document.querySelector('.subtabs[data-root="R9"]');
      if(!bar) return {err:'no bar'};
      var bs=[].map.call(bar.querySelectorAll('button'),function(b){return {sub:b.getAttribute('data-sub'),active:b.classList.contains('active')};});
      var cards=[].map.call(document.querySelectorAll('.card[data-id]'),function(e){return e.getAttribute('data-id');});
      return {subs:bs,cards:cards};
    })())`));
    check('子目录tab全部置末位且默认选中第一个',
      tabState.subs && tabState.subs.map(function(x){return x.sub;}).join(',')==='R9A,R9B,__all__'
      && tabState.subs[0].active===true && tabState.subs[2].active===false,
      JSON.stringify(tabState));
    check('默认收敛到第一个子目录卡片', tabState.cards && tabState.cards.join(',')==='t1', JSON.stringify(tabState.cards));
    // 点「全部」应显示所有子类卡片
    await evaluate(`(function(){var b=document.querySelector('.subtabs[data-root="R9"] button[data-sub="__all__"]');if(b)b.click();})(); true`);
    await sleep(150);
    const allCards = JSON.parse(await evaluate(`JSON.stringify([].map.call(document.querySelectorAll('.card[data-id]'),function(e){return e.getAttribute('data-id');}).sort())`));
    check('点全部显示所有子类卡片', allCards.join(',')==='t1,t2', JSON.stringify(allCards));

    // 内容区分组顺序须与左栏目录顺序一致（两侧都按 order 排，不按数组插入顺序）
    await sleep(150);
    await evaluate(`keepsake.setData({version:1,lists:[
      {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
      {id:'C',name:'丙',parentId:null,order:3,updatedAt:1},
      {id:'A',name:'甲',parentId:null,order:1,updatedAt:1},
      {id:'B',name:'乙',parentId:null,order:2,updatedAt:1}],
      items:[
      {id:'ic',url:'https://c.example',title:'丙1',note:'',listIds:['C'],createdAt:300,updatedAt:300},
      {id:'ia',url:'https://a.example',title:'甲1',note:'',listIds:['A'],createdAt:100,updatedAt:100},
      {id:'ib',url:'https://b.example',title:'乙1',note:'',listIds:['B'],createdAt:200,updatedAt:200}]});
      render(); true`);
    await sleep(150);
    const orderState = JSON.parse(await evaluate(`JSON.stringify((function(){
      var left=[].map.call(document.querySelectorAll('#lists .list-item'),function(e){return e.getAttribute('data-id');}).filter(function(x){return x&&x!=='__uncategorized__';});
      var right=[].map.call(document.querySelectorAll('#content-list .card-group'),function(e){return e.getAttribute('data-group');});
      return {left:left,right:right};
    })())`));
    check('左右两侧目录顺序一致且按order', orderState.left.join(',')==='A,B,C' && orderState.right.join(',')==='A,B,C', JSON.stringify(orderState));

    // 清理孤儿收藏：按钮出现、确认弹窗文案含条数、确认后删除并提示、按钮消失
    await sleep(150);
    await evaluate(`keepsake.setData({version:1,lists:[
      {id:'__uncategorized__',name:'未分类',parentId:null,order:0,updatedAt:1},
      {id:'OK',name:'有效',parentId:null,order:1,updatedAt:1}],
      items:[
      {id:'o1',url:'https://o1.example',title:'孤儿1',note:'',listIds:['__uncategorized__'],createdAt:100,updatedAt:100},
      {id:'o2',url:'https://o2.example',title:'孤儿2',note:'',listIds:[],createdAt:200,updatedAt:200},
      {id:'k1',url:'https://k1.example',title:'保留',note:'',listIds:['OK'],createdAt:300,updatedAt:300}]});
      render(); true`);
    await sleep(200);
    const purgeUi = JSON.parse(await evaluate(`JSON.stringify({
      hasBtn: !!document.getElementById('btn-purge'),
      btnText: document.getElementById('btn-purge') ? document.getElementById('btn-purge').textContent : ''
    })`));
    check('检测到孤儿时显示清理按钮并标注条数', purgeUi.hasBtn && purgeUi.btnText.indexOf('2')>=0, JSON.stringify(purgeUi));
    // 点按钮 → 确认弹窗文案
    await evaluate(`document.getElementById('btn-purge').click(); true`);
    await sleep(120);
    const confirmText = await evaluate(`document.getElementById('confirm-msg').textContent`);
    check('清理确认弹窗显示条数与不可逆警告', confirmText.indexOf('2')>=0 && confirmText.indexOf('不可撤销')>=0, confirmText);
    // 确认
    await evaluate(`document.getElementById('confirm-ok').click(); true`);
    await sleep(200);
    const purgeResult = JSON.parse(await evaluate(`JSON.stringify({
      ids: keepsake.getData().items.map(function(i){return i.id;}),
      noticeShown: !document.getElementById('notice-modal').hidden,
      noticeText: document.getElementById('notice-msg').textContent,
      hasBtn: !!document.getElementById('btn-purge')
    })`));
    check('确认后删除孤儿、保留有效条目、提示并隐藏按钮',
      purgeResult.ids.join(',')==='k1' && purgeResult.noticeShown && purgeResult.noticeText.indexOf('2')>=0 && !purgeResult.hasBtn,
      JSON.stringify(purgeResult));
    await evaluate(`document.getElementById('notice-ok').click(); true`);
    await sleep(80);

    // 目录默认折叠：初始隐藏子目录；点 ▸ 展开；再点折叠
    await sleep(150);
    await evaluate(`keepsake.setData({version:1,lists:[
      {id:'__uncategorized__',name:'未分类',parentId:null,order:0,updatedAt:1},
      {id:'FOLD1',name:'折叠父',parentId:null,order:1,updatedAt:1},
      {id:'FOLD1C',name:'折叠子',parentId:'FOLD1',order:0,updatedAt:1}],
      items:[{id:'fi',url:'https://f.example',title:'F',note:'',listIds:['FOLD1C'],createdAt:100,updatedAt:100}]});
      render(); true`);
    await sleep(150);
    const kidVisible = () => evaluate(`!!Array.from(document.querySelectorAll('#lists .list-item')).find(function(e){return e.getAttribute('data-id')==='FOLD1C';})`);
    const fold0 = await kidVisible();
    await evaluate(`(function(){var t=document.querySelector('#lists .tw[data-id="FOLD1"]');if(t)t.click();})(); true`);
    await sleep(120);
    const fold1 = await kidVisible();
    await evaluate(`(function(){var t=document.querySelector('#lists .tw[data-id="FOLD1"]');if(t)t.click();})(); true`);
    await sleep(120);
    const fold2 = await kidVisible();
    check('目录默认折叠、点开展开、再点折叠', fold0===false && fold1===true && fold2===false, JSON.stringify({fold0,fold1,fold2}));

    console.log('\n===== E2E 浏览器冒烟结果 =====');
    let pass=0,fail=0;
    results.forEach(x=>{ console.log((x.pass?'[PASS] ':'[FAIL] ')+x.name+(x.pass?'':' :: '+x.detail)); x.pass?pass++:fail++; });
    console.log('PASS='+pass+' FAIL='+fail);
    ws.close();
    process.exit(fail===0?0:1);
  } finally {
    chrome.kill('SIGTERM');
  }
})().catch(e=>{ console.error('E2E ERROR:', e.message); process.exit(2); });
