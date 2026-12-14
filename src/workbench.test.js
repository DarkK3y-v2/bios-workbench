"use strict";

const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {test}=require("node:test");
const vm=require("node:vm");
const script=name=>readFileSync(join(__dirname,name),"utf8");

test("saved export check follows renames and stops at separate plans",()=>{
  const plan=name=>({name,values:{field:"1"}});
  const edit=(action,old,target)=>({action,draft:plan(old),target});
  const check={...edit("Export checked","Old","Old"),verification:{matched:1,different:0,unverified:0}};
  const history=[check];
  const context=vm.createContext({
    db:{plans:{archive:{history}}},menu:{fw:{archive:"archive"}},
    $:()=>({addEventListener(){}}),document:{addEventListener(){}},count:String,
  });
  vm.runInContext(script("plan.js"),context);
  const last=name=>context.lastExportCheck(plan(name));
  assert.equal(last("Old")?.current,true);
  history.push(edit("Renamed","Old","Middle"),edit("Renamed","Middle","New"));
  assert.equal(last("New")?.entry,check);
  assert.equal(last("Old"),undefined);
  history.push(edit("Copy created","New","Copy"));
  assert.equal(last("Copy"),undefined);
  history.push(edit("Plan deleted","New","Copy"),edit("New plan","Copy","New"));
  assert.equal(last("New"),undefined);
  history.push({...edit("Export checked","New","New"),verification:check.verification});
  assert.equal(last("New")?.current,true);
  assert.equal(context.lastExportCheck({name:"New",values:{field:"2"}})?.current,false);
});

function viewScripts(withMenu=false) {
  const sent=[],events={},nodes=new Map();
  const node=()=>({textContent:"{}",options:[],append(){},prepend(){},setAttribute(){},addEventListener(name,fn){events[name]=fn;}});
  const context=vm.createContext({
    document:{
      getElementById(id){if(!nodes.has(id)) nodes.set(id,node());return nodes.get(id);},
      createElementNS:node,querySelectorAll:()=>[],addEventListener(){},
    },
    window:{chrome:{webview:{addEventListener(name,fn){events[name]=fn;},postMessage(msg){sent.push(msg);}}}},
  });
  vm.runInContext(script("view.js")+script("plan.js"),context);
  if (withMenu) {
    vm.runInContext(script("guide.js")+script("menu.js"),context);
    sent.length=0;
  }
  return {run:source=>vm.runInContext(source,context),sent,events};
}

test("profile reload waits for modal and inline edits, and requests fresh data",()=>{
  const {run,sent,events}=viewScripts();
  run("db={};editor.open=true;editor.draft='unsaved';");
  events.message({data:{profilesChanged:true}});
  events.message({data:{data:{stale:true}}});
  assert.equal(run("editor.draft"),"unsaved");
  assert.equal(run("db.stale"),undefined);
  assert.deepEqual(sent,[]);
  run("editor.open=false;quickEdit={};");
  events.close();
  assert.deepEqual(sent,[]);
  run("quickEdit=undefined;pendingEdit={};resumeReload();");
  assert.deepEqual(sent,[]);
  run("pendingEdit=undefined;resumeReload();resumeReload();");
  assert.deepEqual(sent,["load"]);
});

test("Basic keeps the selected BIOS setting and falls back from an Expert-only branch",()=>{
  const {run}=viewScripts(true);
  run(`
    const fw={version:"4.70"};
    const branch=[{id:0},{id:1,via:0}], hidden=[...branch,{id:2,via:0}];
    const q={page:{id:1,route:branch},normal:true};
    const board={fw,tabs:[["Main",4],["Advanced",0]],byQuestion:new Map(),
      pages:[{items:[{normal:true}]},{items:[{normal:false}]}]};
    db={firmware:[fw]};version=fw.version;menu=board;menuCache.set(fw,board);
    saveAppearance=()=>{};restoreProfile=()=>{};showBoard=item=>{globalThis.focusItem=item;};
    expert=true;tab="bios";trail=branch;visible=[q];current=0;search="fan";showIfr=true;
    setMode(false);
  `);
  assert.equal(run("trail===branch && search==='fan' && focusItem===q && !showIfr"),true);
  run("expert=true;trail=hidden;visible=[];search='';filter='all';setMode(false);");
  assert.equal(run("trail.length===2 && trail.at(-1).id===1 && !filter"),true);
});

test("the browser consumes canonical BIOS paths and labels from the Rust menu payload",()=>{
  const {run}=viewScripts(true);
  run(`
    const forms=[{id:1,name:"Advanced",links:[{id:2,name:"Advanced"}]},{id:2,name:"Advanced",links:[]}];
    const fw={modules:[{name:"Setup",forms,questions:[],stores:[]}]};
    const root={module:0,form:0,rows:[{link:0,target:1}],images:[],order:[],
      title:"Advanced",variant_suffix:"",category:false,parts:["Advanced"],
      route:[{id:0}],local_route:[]};
    const category={...root,form:1,rows:[],title:"Advanced · Setup category",category:true,
      parts:["Advanced","Advanced · Setup category"],route:[{id:0},{id:1,via:0}]};
    const built=buildMenu(fw,{tabs:[["Advanced",0]],files:[],ordered:[0,1],pages:[root,category]});
  `);
  assert.equal(run("built.pages[1].parts===category.parts && built.orderedPages[1]===built.pages[1]"),true);
  assert.equal(run("routeName(built.pages,built.pages[1].route)"),"Advanced  ›  Advanced · Setup category");
});
