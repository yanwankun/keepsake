// keepsake 核心逻辑测试（node 环境，DOM stub）
const fs = require('fs');
const vm = require('vm');

// ---- 极简 DOM / 浏览器 stub ----
function mkEl() {
  const el = {
    _text: '', value: '', hidden: true, files: null, disabled: false,
    style: {}, classList: { toggle(){}, add(){}, remove(){} },
    set innerHTML(v){ this._html = v; }, get innerHTML(){ return this._html || ''; },
    set textContent(v){ this._text = v; }, get textContent(){ return this._text; },
    addEventListener(){}, appendChild(){}, removeChild(){}, click(){},
    querySelector(){ return null; }, querySelectorAll(){ return []; },
    getAttribute(){ return null; }, focus(){}, closest(){ return null; },
  };
  return el;
}
const store = {};
const sandbox = {
  console,
  window: {
    localStorage: {
      getItem(k){ return Object.prototype.hasOwnProperty.call(store,k) ? store[k] : null; },
      setItem(k,v){ store[k] = String(v); },
      removeItem(k){ delete store[k]; },
    },
    crypto: { randomUUID: () => 'u-' + Math.random().toString(36).slice(2) },
    confirm(){ return true; },
    alert(){},
    addEventListener(){},
    URL: URL,
    Blob: function(){},
    FileReader: function(){},
    setTimeout: setTimeout,
  },
  document: {
    addEventListener(){},
    getElementById(id){ if(!this._els) this._html_els = this._html_els || {}; return (this._els||(this._els={}))[id] || (this._els[id]=mkEl()); },
    querySelectorAll(){ return []; },
    querySelector(){ return mkEl(); },
    createElement(){ return mkEl(); },
    body: { appendChild(){}, removeChild(){} },
  },
  URL: URL, Blob: function(){}, FileReader: function(){},
  Date, Math, JSON, String, Number, Array, Object, Boolean, RegExp, Error,
  setTimeout: (fn)=>0,
};
sandbox.window.localStorage = {
  getItem(k){ return store[k] === undefined ? null : store[k]; },
  setItem(k,v){ store[k] = String(v); },
  removeItem(k){ delete store[k]; }
};
sandbox.window.crypto = { randomUUID: () => 'u-' + (s._id = (s._id||0)+1) };
sandbox.window.confirm = () => true;
sandbox.window.alert = () => {};
var s = {};
// window 自身需要指向 sandbox
sandbox.window.window = sandbox.window;

const html = fs.readFileSync('index.html', 'utf8');
const code = html.match(/<script>([\s\S]*?)<\/script>/)[1];
vm.createContext(sandbox);
vm.runInContext(code, sandbox);

// ---- 断言框架 ----
let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; }
  else { fail++; console.error('  FAIL:', msg); }
}
function section(n) { console.log('\n== ' + n + ' =='); }

const K = sandbox.window.keepsake;
const D = () => K.getData();

// ---- T01 数据层 ----
section('T01 数据层');
let d0 = K.emptyData();
ok(d0.lists.length === 1 && d0.lists[0].id === '__uncategorized__', '空数据含未分类列表');
ok(d0.version === 1, '版本号=1');
ok(K.isValidUrl('https://a.com') && !K.isValidUrl('javascript:alert(1)') && !K.isValidUrl('ftp://a.com'), 'URL 协议白名单');
// normalize 修复悬空引用与空 listIds
const fixed = K.normalize({version:1, lists:[{id:'__uncategorized__',name:'未分类'}], items:[
  {id:'i1',url:'https://a.com',title:'x',listIds:['ghost']},
  {id:'i2',url:'https://b.com',title:'y',listIds:[]}
]});
ok(fixed.items[0].listIds[0] === '__uncategorized__', '悬空引用被修正为未分类');
ok(fixed.items.every(it => it.listIds.length >= 1), 'listIds 全部非空');

// ---- T02-T04 列表 CRUD ----
section('T02-T04 列表 CRUD');
let r1 = K.createList('前端'); ok(r1.ok, '创建列表成功');
let l1 = r1.value.id;
ok(K.createList('前端').ok === false, '重名列表被拒绝');
ok(K.createList('   ').ok === false, '空名列表被拒绝');
ok(K.renameList(l1, '前端开发').ok, '重命名列表成功');
ok(K.renameList('__uncategorized__', 'X').ok === false, '未分类不可重命名');

// ---- T05-T07 收藏项 CRUD（多对多）----
section('T05-T07 收藏项 CRUD + 多对多');
let r2 = K.createItem({url:'https://a.com/x', title:'文章A', note:'note', listIds:[l1,'__uncategorized__']});
ok(r2.ok, '新增收藏成功');
ok(r2.value.listIds.length === 2, '一条收藏归属两个列表（多对多）');
ok(!K.createItem({url:'javascript:alert(1)',title:'x',listIds:[]}).ok, 'javascript: URL 被拒绝');
ok(!K.createItem({url:'https://a.com',title:'',listIds:[]}).ok, '空标题被拒绝');
ok(K.createItem({url:'https://a.com',title:'无归属',listIds:[]}).value.listIds[0]==='__uncategorized__', '无归属归入未分类');

// 多对多可见性
let inL1 = K.getItemsByList(l1);
ok(inL1.some(i=>i.id===r2.value.id), '条目在列表1可见');
let inUncat = K.getItemsByList('__uncategorized__');
ok(inUncat.some(i=>i.id===r2.value.id), '条目在未分类也可见');

// 移出一个列表不删本体
K.removeItemFromList(r2.value.id, l1);
ok(!K.getItemsByList(l1).some(i=>i.id===r2.value.id), '从列表1移除后不可见');
ok(K.getItemsByList('__uncategorized__').some(i=>i.id===r2.value.id), '移除后未分类仍可见（本体保留）');

// 删除列表（级联语义 2026-12-12）：仅属于被删列表的收藏一并删除；仍有其他归属的收藏保留
K.createItem({url:'https://b.com',title:'仅列表1',listIds:[l1]});
K.createItem({url:'https://c.com',title:'列表1与未分类',listIds:[l1,'__uncategorized__']});
let delRes = K.deleteList(l1); // 确认已上移到 UI 层（askConfirm），领域函数直接删除
ok(delRes.ok && delRes.deletedItems===1, '删除列表返回成功且报告删除1条仅归属收藏');
ok(!K.getData().items.some(i=>i.title==='仅列表1'), '仅属于被删列表的收藏被级联删除');
let multiKeep = K.getData().items.find(i=>i.title==='列表1与未分类');
ok(!!multiKeep && multiKeep.listIds.join()==='__uncategorized__', '多归属收藏保留并移除被删列表归属');
ok(!K.getData().lists.some(l=>l.id===l1), '被删列表从列表集合移除');
ok(!K.deleteList('__uncategorized__').ok, '未分类不可删除');

// 排序 R18
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[]});
K.createItem({url:'https://1.com',title:'先',listIds:[]});
const t1=Date.now();
// 手动插入一个更新时间更早的
const dd=K.getData(); dd.items[0].createdAt = 1000;
K.setData(dd);
K.createItem({url:'https://2.com',title:'后',listIds:[]});
const ordered=K.getItemsByList('__all__');
ok(ordered[0].title==='后', '按创建时间倒序（R18）');

// ---- T09 搜索 ----
section('T09 搜索');
// 大小写不敏感
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[]});
K.createItem({url:'https://A.COM/Hello',title:'Hello World',note:'Note',listIds:[]});
ok(K.searchItems('hello','global').length===1, '搜索大小写不敏感');
ok(K.searchItems('A.COM','global').length===1, 'URL 可搜索');
ok(K.searchItems('zzz','global').length===0, '无匹配返回空');
ok(K.searchItems('','global').length===1, '空关键词返回全部');
ok(K.searchItems('x','list').length===0, 'list 作用域缺 listId 返回空');

// ---- T11 两阶段合并 ----
section('T11 两阶段合并');
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',updatedAt:1},
  {id:'L1',name:'本地列表',updatedAt:1}
],items:[
  {id:'I1',url:'https://local.com',title:'本地标题',note:'本地备注',listIds:['L1'],createdAt:1,updatedAt:1}
]});
const incoming = {version:1,lists:[
  {id:'__uncategorized__',name:'未分类',updatedAt:1},
  {id:'L2',name:'导入列表',updatedAt:1}
],items:[
  {id:'I1',url:'https://remote.com',title:'导入标题',note:'导入备注',listIds:['L2'],createdAt:1,updatedAt:2},
  {id:'I2',url:'https://new.com',title:'新条目',note:'',listIds:['L2'],createdAt:2,updatedAt:2}
]};
const merged = K.buildMerge(K.normalize(incoming));
ok(merged.addedLists===1, '新增列表计数=1');
ok(merged.addedItems===1, '新增收藏计数=1');
ok(merged.conflicts.length===1 && merged.conflicts[0].key==='item:I1', '同 id 内容冲突被识别');
const mI1 = merged.items.find(x=>x.id==='I1');
ok(mI1.listIds.includes('L1') && mI1.listIds.includes('L2'), '同 id 条目 listIds 取并集');
ok(mI1.url==='https://local.com', '阶段一不落库：仍保留本地值');
ok(K.getData().items.length===1, '阶段一后现有数据未被改动');

// XSS 转义
section('XSS 防护');
ok(K.escapeHtml('<img src=x onerror=alert(1)>') === '&lt;img src=x onerror=alert(1)&gt;', 'HTML 标签被转义');
ok(K.escapeHtml(`a'b"c&d`) === 'a&#39;b&quot;c&amp;d', '引号与 & 被转义');

// ============ 门禁 C 修复回归断言 ============
section('修复1：原型键绕过');
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[]});
const protoInc = K.normalize({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[
  {id:'evil',url:'https://evil.com',title:'原型键',listIds:['__proto__','constructor','toString'],createdAt:1,updatedAt:1}
]});
ok(protoInc.items[0].listIds.length===1 && protoInc.items[0].listIds[0]==='__uncategorized__', '原型键 listIds 被修正为未分类（无悬空引用）');

section('修复2：导入非法 URL 被拒');
const urlInc = K.normalize({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[
  {id:'bad',url:'javascript:alert(1)',title:'坏URL',listIds:[],createdAt:1,updatedAt:1},
  {id:'good',url:'https://ok.com',title:'好URL',listIds:[],createdAt:1,updatedAt:1}
]}, {});
ok(urlInc.items.length===1 && urlInc.items[0].id==='good', '非法 URL 条目被丢弃');

section('修复3：导入重名列表转冲突');
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1},{id:'A',name:'工作',updatedAt:1}],items:[]});
const dupMerge = K.buildMerge(K.normalize({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',updatedAt:1},{id:'B',name:'工作',updatedAt:2}
],items:[]}));
ok(dupMerge.conflicts.some(c=>c.kind==='listname'), '新增列表重名生成 listname 冲突');
ok(!dupMerge.lists.some(l=>l.id==='B'), '重名列表未被直接加入');

section('修复4：只读降级拒绝写入');
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[]});
K.setStorageOK(false);
const roCreate = K.createList('只读测试');
const roItem = K.createItem({url:'https://x.com',title:'只读',listIds:[]});
ok(!roCreate.ok && !roItem.ok, '存储不可用时创建列表/收藏被拒');
ok(K.getData().lists.length===1 && K.getData().items.length===0, '只读时内存数据未被改动');
K.setStorageOK(true);

section('修复6：导出异常提示（存在性）');
ok(typeof K.exportJSON==='function', 'exportJSON 暴露可测');

section('修复7：冲突默认取较新 + updatedAt');
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[
  {id:'OLD',url:'https://old.com',title:'旧本地',note:'',listIds:[],createdAt:1,updatedAt:1}
]});
const newerInc = K.normalize({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[
  {id:'OLD',url:'https://new.com',title:'新导入',note:'',listIds:[],createdAt:2,updatedAt:99}
]});
const newerMerge = K.buildMerge(newerInc);
const nc = newerMerge.conflicts.find(c=>c.id==='OLD');
ok(nc && nc.incomingUpdatedAt > nc.localUpdatedAt, '冲突带双方 updatedAt 且导入较新');
K.applyImport(newerMerge, {'item:OLD':'import'});
const applied = K.getData().items.find(x=>x.id==='OLD');
ok(applied.title==='新导入' && applied.updatedAt>=99, '采用导入后内容与 updatedAt 一致');

section('修复10：normalize 去重');
const dedup = K.normalize({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',updatedAt:1},
  {id:'X',name:'甲',updatedAt:1},{id:'X',name:'乙',updatedAt:5},
  {id:'Y',name:'甲',updatedAt:1}
],items:[
  {id:'D',url:'https://d.com',title:'v1',listIds:[],createdAt:1,updatedAt:1},
  {id:'D',url:'https://d.com',title:'v2',listIds:[],createdAt:1,updatedAt:9}
]});
ok(dedup.lists.filter(l=>l.id==='X').length===1 && dedup.lists.find(l=>l.id==='X').name==='乙', '重复 id 列表保留较新');
ok(dedup.lists.filter(l=>l.name==='甲').length===1, '列表名去重');
ok(dedup.items.filter(i=>i.id==='D').length===1 && dedup.items[0].title==='v2', '重复 id 条目保留较新');

section('修复12：未分类单归属无移出按钮（逻辑）');
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',updatedAt:1}],items:[
  {id:'ONLY',url:'https://only.com',title:'仅未分类',listIds:['__uncategorized__'],createdAt:1,updatedAt:1}
]});
const only = K.getData().items[0];
ok(only.listIds.length===1 && only.listIds[0]==='__uncategorized__', '条目仅属未分类');

// ============ 子目录（树结构）专项断言 ============
section('子目录：树结构 CRUD');
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1}],items:[]});
const root = K.createList('工作');
const child = K.createList('前端', root.value.id);
ok(root.ok && child.ok && child.value.parentId === root.value.id, '两层列表创建成功且 parentId 正确');
// 目录最多两层：不能在第二层下再建第三层
const grand = K.createList('框架', child.value.id);
ok(!grand.ok && /最多两层/.test(grand.msg), '拒绝创建第三层目录');
// 防环：不能把父移到自己的子下
const badMove = K.moveList(root.value.id, child.value.id);
ok(!badMove.ok, '不能把父列表移到自己的后代下（防环）');
// 删父列表（级联语义）：子列表连同其中收藏一并删除；多归属收藏只移除被删子树归属
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'R',name:'工作',parentId:null,updatedAt:1},
  {id:'C',name:'前端',parentId:'R',updatedAt:1},
  {id:'G',name:'框架',parentId:'C',updatedAt:1},
  {id:'X',name:'其他根',parentId:null,updatedAt:1}
],items:[
  {id:'I',url:'https://x.com',title:'仅框架',listIds:['G'],createdAt:1,updatedAt:1,orders:{G:0}},
  {id:'I2',url:'https://y.com',title:'框架与其他',listIds:['G','X'],createdAt:1,updatedAt:1,orders:{G:0,X:0}}
]});
const cascadeRes = K.deleteList('R'); // R 为顶层，C/G 为其一层子目录（合法两层结构）
const afterDel = K.getData();
ok(cascadeRes.ok && cascadeRes.deletedLists===3 && cascadeRes.deletedItems===1, '级联删除报告：3个列表(根+2子)、1条仅归属收藏');
ok(!afterDel.lists.some(l=>l.id==='R'||l.id==='C'||l.id==='G'), '顶层及其子列表被一并删除，不留孤立目录');
ok(!afterDel.items.some(i=>i.id==='I'), '仅属于子树深处的收藏被删除');
let kept = afterDel.items.find(i=>i.id==='I2');
ok(!!kept && kept.listIds.join()==='X' && kept.orders.G===undefined && kept.orders.X===0, '多归属收藏保留、移除被删归属并清 order');

section('子目录：防环与悬空父引用');
const cyc = K.normalize({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'A',name:'A',parentId:'B',updatedAt:1},
  {id:'B',name:'B',parentId:'A',updatedAt:1},
  {id:'C',name:'C',parentId:'ghost',updatedAt:1}
],items:[]});
ok(cyc.lists.filter(l=>l.id==='A'||l.id==='B').every(l=>l.parentId===null), 'A↔B 环路被断开为根');
ok(cyc.lists.find(l=>l.id==='C').parentId === null, '悬空父引用置根');

section('子目录：导入 parentId 保留');
K.setData({version:1,lists:[{id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1}],items:[]});
const treeInc = K.normalize({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'P',name:'父',parentId:null,updatedAt:1},
  {id:'S',name:'子',parentId:'P',updatedAt:1}
],items:[]});
const treeMerge = K.buildMerge(treeInc);
const mergedS = treeMerge.lists.find(l=>l.id==='S');
ok(mergedS && mergedS.parentId === 'P', '导入合并保留 parentId');

// 子树汇总：subtreeIds 收集父+后代，前序，防环
K.setData({version:K.getData().version,lists:[
  {id:'R',name:'根',parentId:null,updatedAt:1},
  {id:'A',name:'子A',parentId:'R',updatedAt:1},
  {id:'B',name:'子B',parentId:'R',updatedAt:1},
  {id:'C',name:'子C',parentId:'R',updatedAt:1}
],items:[]});
const sids = K.subtreeIds('R');
ok(sids.length===4 && sids[0]==='R' && sids.indexOf('C')>=0, 'subtreeIds 收集整棵子树(前序)');
ok(K.subtreeIds('A').length===1 && K.subtreeIds('A')[0]==='A', 'subtreeIds 叶子起点只含自身');
// 三层数据导入时自动拍平到两层
K.setData({version:K.getData().version,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'R',name:'根',parentId:null,updatedAt:1},
  {id:'A',name:'子A',parentId:'R',updatedAt:1},
  {id:'G',name:'孙G',parentId:'A',updatedAt:1}
],items:[]});
ok(K.listDepth('G')===2 && K.getData().lists.find(l=>l.id==='G').parentId==='R', '三层数据导入时拍平到顶层下(深度2)');
// 环防护：A↔B 互指不能无限递归
K.setData({version:K.getData().version,lists:[
  {id:'X',name:'X',parentId:'Y',updatedAt:1},
  {id:'Y',name:'Y',parentId:'X',updatedAt:1}
],items:[]});
ok(K.subtreeIds('X').length<=2, 'subtreeIds 环路不死循环');

// 目录排序与跨层级拖拽（2026-12-12）
section('目录排序：order 迁移与 reorderList');
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'A',name:'A',parentId:null,updatedAt:1},
  {id:'B',name:'B',parentId:null,updatedAt:1},
  {id:'C',name:'C',parentId:null,updatedAt:1}
],items:[]});
ok(K.childrenOf(null).map(l=>l.id).join(',')==='__uncategorized__,A,B,C', '旧数据无 order 时按原数组顺序迁移');
const rb = K.reorderList('C','A','before');
ok(rb.ok && K.childrenOf(null).map(l=>l.id).join(',')==='__uncategorized__,C,A,B', 'reorder before 同级前插并持久化顺序');
const ra = K.reorderList('C','B','after');
ok(ra.ok && K.childrenOf(null).map(l=>l.id).join(',')==='__uncategorized__,A,B,C', 'reorder after 同级后插');
const ri = K.reorderList('C','B','into');
ok(ri.ok && K.getData().lists.find(l=>l.id==='C').parentId==='B' && K.listDepth('C')===2, 'reorder into 成为目标子目录');
ok(K.reorderList('A','C','into').ok===false, '不能移入二级目录形成三层');
ok(K.reorderList('C',null,'top').ok===true && K.listDepth('C')===1, 'reorder top 提升到顶层');
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'P',name:'P',parentId:null,updatedAt:1},
  {id:'Q',name:'Q',parentId:null,updatedAt:1},
  {id:'S',name:'S',parentId:'P',updatedAt:1}
],items:[]});
ok(K.reorderList('P','Q','into').ok===false, '带子目录的顶层不能移入其他目录(否则三层)');
ok(K.reorderList('S','Q','into').ok===true && K.getData().lists.find(l=>l.id==='S').parentId==='Q', '叶子子目录可换父');
ok(K.reorderList('Q','S','into').ok===false, '不能移入自己的后代(防环)');
const rt = K.reorderList('S',null,'top');
ok(rt.ok && K.listDepth('S')===1, '子目录可提升到顶层');
const persisted = JSON.parse(store['keepsake-data']);
ok(persisted.lists.find(l=>l.id==='S').parentId===null, 'reorder 后写入 localStorage');
ok(persisted.lists.every(l=>typeof l.order==='number'), '所有列表均带 order 字段');

section('卡片排序：逐目录 orders 迁移与 reorderItem');
// 旧数据无 orders：按 createdAt 倒序迁移（新在前），同一分组压实为 0,10,20
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'G1',name:'分组1',parentId:null,updatedAt:1},
  {id:'G2',name:'分组2',parentId:null,updatedAt:1}
],items:[
  {id:'i1',url:'https://a.com',title:'旧',listIds:['G1'],createdAt:100,updatedAt:100},
  {id:'i2',url:'https://b.com',title:'新',listIds:['G1'],createdAt:200,updatedAt:200},
  {id:'i3',url:'https://c.com',title:'另一组',listIds:['G2'],createdAt:150,updatedAt:150}
]});
const gd = K.getData();
const gi2 = gd.items.find(i=>i.id==='i2'), gi1 = gd.items.find(i=>i.id==='i1');
ok(gi2.orders.G1 < gi1.orders.G1, '旧数据 orders 按 createdAt 倒序迁移（新的在前）');
ok(typeof K.itemOrderIn(gi2,'G1')==='number' && K.itemOrderIn(gi2,'G2')===null, 'itemOrderIn 只返回所属目录的顺序值');
ok(K.getItemsByList('G1').map(i=>i.id).join(',')==='i2,i1', 'getItemsByList 按分组 order 排序');
ok(K.groupRootOf('G1')==='G1', 'groupRootOf 顶层返回自身');
// 组内调序：把 i1 移到 i2 之前
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'G1',name:'分组1',parentId:null,updatedAt:1},
  {id:'G2',name:'分组2',parentId:null,updatedAt:1}
],items:[
  {id:'i1',url:'https://a.com',title:'旧',listIds:['G1'],createdAt:100,updatedAt:100},
  {id:'i2',url:'https://b.com',title:'新',listIds:['G1'],createdAt:200,updatedAt:200}
]});
let rr = K.reorderItem('i1','G1','G1','i2','before');
ok(rr.ok && K.getItemsByList('G1').map(i=>i.id).join(',')==='i1,i2', 'reorderItem 组内 before 排序生效');
ok(K.reorderItem('i1','G1','G1','i1','before').ok===false, 'reorderItem 拒绝拖到自己身上');
// 跨目录移动：i1 从 G1 移到 G2（移出源、加入目标）
rr = K.reorderItem('i1','G1','G2',null,'end');
const after = K.getData().items.find(i=>i.id==='i1');
ok(rr.ok && after.listIds.join(',')==='G2', 'reorderItem 跨目录移动：移出源归属、只留目标');
ok(after.orders.G1===undefined && typeof after.orders.G2==='number', '跨目录移动清理源 order、写入目标 order');
ok(K.getItemsByList('G1').map(i=>i.id).join(',')==='i2', '源分组剩余项正确');
ok(K.getItemsByList('G2').map(i=>i.id).join(',')==='i1', '目标分组追加了移入项');
const persistedMove = JSON.parse(store['keepsake-data']);
ok(persistedMove.items.find(i=>i.id==='i1').listIds.join(',')==='G2', '跨目录移动写入 localStorage');

// 删除确认文案由领域层生成，UI 层用页面内模态框展示（不再用原生 confirm）
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,updatedAt:1},
  {id:'TOP',name:'顶层',parentId:null,updatedAt:1},
  {id:'SUB',name:'子目录',parentId:'TOP',updatedAt:1},
  {id:'OTHER',name:'其他',parentId:null,updatedAt:1}
],items:[
  {id:'a',url:'https://a.example',title:'A',listIds:['SUB'],createdAt:1,updatedAt:1},
  {id:'b',url:'https://b.example',title:'B',listIds:['SUB','OTHER'],createdAt:2,updatedAt:2}
]});
const plan = K.describeListDeletion('TOP');
ok(!!plan && plan.childCount===1 && plan.itemCount===1, '删除确认统计：1 个子目录、1 条仅归属收藏');
ok(plan.msg.indexOf('顶层')>=0 && plan.msg.indexOf('1 个子列表')>=0 && plan.msg.indexOf('1 条')>=0, '删除确认文案含目录名与将删数量');
ok(K.describeListDeletion('__uncategorized__')!==null, '未分类也能生成文案（但不可删除）');
ok(K.describeListDeletion('不存在')===null, '不存在的目录无确认文案');

// 导入放置方式：flat 平铺 / nest 归拢（需求 2026-12-12）
const placeRaw = {
  version: 1,
  lists: [
    {id:'ROOT',name:'AI工具集',parentId:null,order:0,updatedAt:1},
    {id:'C1',name:'写作',parentId:'ROOT',order:0,updatedAt:1},
    {id:'C2',name:'图像',parentId:'ROOT',order:1,updatedAt:1}
  ],
  items: [
    {id:'i1',url:'https://a.com',title:'A',note:'',listIds:['C1'],orders:{ROOT:0,C1:0},createdAt:1,updatedAt:1},
    {id:'i2',url:'https://b.com',title:'B',note:'',listIds:['ROOT'],orders:{ROOT:5},createdAt:2,updatedAt:2}
  ]
};
// flat：丢弃包装根，把子目录提升为一级；挂在包装根上的收藏转未分类
const flat = K.applyPlacement(placeRaw, 'flat', '', 'aibot.json');
const flatIds = flat.lists.map(l=>l.id);
ok(flatIds.indexOf('ROOT')<0 && flatIds.indexOf('C1')>=0 && flatIds.indexOf('C2')>=0, 'flat 丢弃包装根、保留子目录');
ok(flat.lists.every(l=>l.parentId===null), 'flat 后所有目录均为一级');
ok(flat.items.find(i=>i.id==='i2').listIds.join()==='__uncategorized__', 'flat 后挂在包装根的收藏转未分类');
ok(flat.items.find(i=>i.id==='i1').listIds.join()==='C1' && flat.items.find(i=>i.id==='i1').orders.C1===0 && flat.items.find(i=>i.id==='i1').orders.ROOT===undefined, 'flat 后子目录收藏归属与 orders 保留、包装根 order 清理');
// nest：复用唯一包装根作顶层容器并改名，子目录不变
const nest = K.applyPlacement(placeRaw, 'nest', '我的AI', 'aibot.json');
const nestRoot = nest.lists.find(l=>l.id==='ROOT');
ok(!!nestRoot && nestRoot.name==='我的AI' && nestRoot.parentId===null, 'nest 复用包装根并改名为指定顶层目录');
ok(nest.lists.find(l=>l.id==='C1').parentId==='ROOT' && nest.lists.find(l=>l.id==='C2').parentId==='ROOT', 'nest 子目录仍挂在顶层容器下');
ok(nest.lists.every(l=>K.normalize({version:1,lists:nest.lists,items:[]}).lists.find(x=>x.id===l.id).parentId===l.parentId || l.id==='ROOT'), 'nest 层级不超过两层');
ok(nest.items.find(i=>i.id==='i2').listIds.join()==='ROOT', 'nest 挂在包装根的收藏保留归属');
// nest 扁平多根：新建一个顶层容器，所有一级目录挂进去
const flatRaw = {version:1,lists:[
  {id:'A',name:'A',parentId:null,order:0,updatedAt:1},
  {id:'B',name:'B',parentId:null,order:1,updatedAt:1}
],items:[]};
const nest2 = K.applyPlacement(flatRaw, 'nest', '导入集', 'x.json');
const top2 = nest2.lists.find(l=>l.name==='导入集');
ok(!!top2 && nest2.lists.find(l=>l.id==='A').parentId===top2.id && nest2.lists.find(l=>l.id==='B').parentId===top2.id, 'nest 扁平多根时新建顶层容器并归拢');
// flat 扁平多根：保持不变
const flat2 = K.applyPlacement(flatRaw, 'flat', '', 'x.json');
ok(flat2.lists.length===2 && flat2.lists.every(l=>l.parentId===null), 'flat 扁平多根保持原样');

// placement:keep —— 源数据已是目标两层结构，flat 保留层级不展开（带子分类的导航数据）
const keepRaw = {version:1, placement:'keep', lists:[
  {id:'L1',name:'一级A',parentId:null,order:0,updatedAt:1},
  {id:'L2',name:'一级B',parentId:null,order:1,updatedAt:1},
  {id:'S1',name:'子A',parentId:'L1',order:0,updatedAt:1},
  {id:'S2',name:'子B',parentId:'L2',order:0,updatedAt:1}
],items:[
  {id:'ki',url:'https://k.com',title:'K',note:'',listIds:['S1'],orders:{S1:0},createdAt:1,updatedAt:1}
]};
const keepFlat = K.applyPlacement(keepRaw, 'flat', '', 'x.json');
ok(keepFlat.lists.find(l=>l.id==='S1').parentId==='L1', 'placement:keep flat 保留二级层级，子目录不被提升');
ok(keepFlat.lists.filter(l=>l.parentId===null).length===2, 'placement:keep flat 一级目录数不变');
const keepClean = K.normalize(keepRaw, {});
ok(keepClean.placement==='keep', 'normalize 透传 placement 标记');
const keepNest = K.applyPlacement(keepClean, 'nest', '顶层', 'x.json');
ok(!!keepNest.lists.find(l=>l.name==='顶层' && l.parentId===null), 'placement:keep nest 仍可归拢到新建顶层');

// 清理孤儿收藏：仅删归属性质为纯未分类的条目，保留有有效归属的（含多归属）
K.setData({version:1,lists:[
  {id:'__uncategorized__',name:'未分类',parentId:null,order:0,updatedAt:1},
  {id:'L',name:'有效目录',parentId:null,order:1,updatedAt:1}
],items:[
  {id:'orphan1',url:'https://o1.com',title:'孤儿1',note:'',listIds:['__uncategorized__'],createdAt:1,updatedAt:1},
  {id:'orphan2',url:'https://o2.com',title:'孤儿2',note:'',listIds:[],createdAt:2,updatedAt:2},
  {id:'keep1',url:'https://k1.com',title:'保留1',note:'',listIds:['L'],createdAt:3,updatedAt:3},
  {id:'keep2',url:'https://k2.com',title:'保留2',note:'',listIds:['L','__uncategorized__'],createdAt:4,updatedAt:4}
]});
const orphans = K.findOrphans().map(it=>it.id).sort();
ok(orphans.join(',')==='orphan1,orphan2', 'findOrphans 仅识别纯未分类/空归属条目');
const purgeRes = K.purgeOrphans();
const afterPurge = K.getData().items.map(it=>it.id).sort();
ok(purgeRes.ok && purgeRes.purged===2 && afterPurge.join(',')==='keep1,keep2', 'purgeOrphans 删除2条孤儿、保留有效归属与多归属条目');
ok(K.findOrphans().length===0, 'purgeOrphans 后无残留孤儿');

console.log('\n========== 结果 ==========');
console.log('PASS:', pass, ' FAIL:', fail);
process.exit(fail === 0 ? 0 : 1);
