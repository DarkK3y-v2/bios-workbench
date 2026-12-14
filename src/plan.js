"use strict";

const settingKey = item => item.m.section+"."+item.q.source;
const book = () => db.plans[menu.fw.archive];
const draft = () => book()?.drafts[book().active];
const ecoRow = item => item?.row.caption==="ECO Mode" && item.row.observations?.some(o=>o.image===110);
const overridden = (item,d=draft()) => item.q ? d?.values[settingKey(item)] : ecoRow(item)?d?.eco:undefined;
function basis(d) {
  if(!d?.base) return;
  const matches=p=>p.version===menu.fw.version && p.digest===d.base;
  return db.profiles.find(p=>p.name===d.origin && matches(p)) || db.profiles.find(matches);
}
const profileIndexes=new WeakMap();
function profileIndex(p,fw=menu.fw) {
  if (!p) return new Map();
  if (!profileIndexes.has(p)) {
    const index=new Map();
    for (const v of p.values) {
      const q=fw.modules[v.module].questions[v.question];
      // A matching block does not validate every question sharing its bytes.
      const value=displayNumber(q,v.value),valid=validValue(q,value);
      index.set(q,index.has(q)?{issue:"Multiple assignments"}:
        {...v,checked:valid?value:undefined,issue:valid?"":"Outside the definition"});
    }
    profileIndexes.set(p,index);
  }
  return profileIndexes.get(p);
}
function inherited(item,d=draft()) {
  const p=item.q?.name && basis(d);
  return p ? checkedSample(item,profileIndex(p)) : undefined;
}
const planned = (item,d=draft()) => overridden(item,d) ?? inherited(item,d);
const changes = d => Object.keys(d?.values || {}).length + Number(!!d?.eco);
let compareName;
function otherDraft() {
  const b=book();
  if (!b || b.drafts.length<2) return;
  return b.drafts.find((d,i)=>i!==b.active && d.name===compareName) || b.drafts[b.active===0?1:0];
}
function draftDifference(item) {
  return planned(item)!==planned(item,otherDraft());
}
const reading = item => item.q ? book()?.readings[settingKey(item)] : undefined;
const starred = item => item.q && book()?.favorites.includes(settingKey(item));
const readTime = r => new Date(r.time*1000).toLocaleString("en-US");
const editor = $("editor");
editor.addEventListener("close",()=>resumeReload());
const windowsMatches = fw => device.board==="X870E Nova WiFi" && device.version===fw.version;
let pendingEdit;

function displayNumber(q,value) {
  return q.signed && /^\d+$/.test(value) ? BigInt.asIntN(8*q.width,BigInt(value)).toString() : value;
}
function profileValue(item) {
  return checkedSample(item,samples);
}
function checkedSample(item,index) {
  return index.get(item.q)?.checked;
}
function sampleLabel(q,sample,details=false) {
  if(!sample) return "—";
  if(sample.issue) return sample.value==null?"Ambiguous":"Raw "+sample.value+" · verify";
  return details?optionValue(q,sample.checked):displayValue(q,sample.checked);
}
function pictureValue(item) {
  const images=item.row.observations, raw=images?.[0]?.raw;
  if (item.q && raw!=null && images.every(o=>o.raw===raw) && validValue(item.q,raw)) return raw;
}
function plannedDifference(item) {
  const plan=planned(item);
  if (plan==null) return false;
  const value=profileValue(item);
  return value!=null && plan!==value;
}
function pictureDifference(item) {
  const captured=pictureValue(item);
  if (captured==null) return false;
  const value=profileValue(item);
  return value!=null && captured!==value;
}
function validValue(q,value) {
  if (!/^(0|-?[1-9]\d*)$/.test(value)) return false;
  if (q.kind==="OneOf") return q.options.some(o=>o.value===value);
  if (q.kind==="Checkbox") return value==="0" || value==="1";
  if (q.kind!=="Numeric" || q.range.length!==3) return false;
  const [min,max,step]=q.range.map(BigInt),n=BigInt(value);
  return n>=min && n<=max && (!step || (n-min)%step===0n);
}
function displayValue(q,value) {
  if (value==null) return "—";
  if (expert) return optionValue(q,value);
  if (q.kind==="Checkbox") return value==="1"?"Enabled":"Disabled";
  const labels=[...new Set(q.options.filter(o=>o.value===value && o.name).map(o=>o.name))];
  if (labels.length!==1) return value;
  const name=labels[0];
  return dynamicOptionLabel(name,value) ??
    (q.options.some(o=>o.name===name && o.value!==value)?name+" · "+value:name);
}
function defaultsOf(q) {
  return [...new Set(q.defaults.filter(([id])=>id===0).map(([,v])=>displayNumber(q,v)))];
}
const defaultLabel = q => defaultsOf(q).map(v=>displayValue(q,v)).join(" / ") || "—";
const choices = q => q.kind==="Checkbox" ? ["0","1"] : [...new Set(q.options.map(o=>o.value).filter(v=>validValue(q,v)))];
const editable = q => book() && q?.name && (q.kind==="Numeric" && q.range.length===3 ||
  ["Checkbox","OneOf"].includes(q.kind) && choices(q).length>0);

function beginDialog(title,context) {
  const close=button("×",()=>editor.close(),"close");
  close.setAttribute("aria-label","Close");
  const heading=text("h2",title);heading.id="editTitle";
  editor.replaceChildren(close,text("small",context),heading);
  const error=text("p",undefined,"warn");
  error.id="error";error.setAttribute("role","alert");
  const actions=text("div",undefined,"toolbar actions");
  function open(focus) {
    editor.append(error,actions);
    editor.showModal();
    editor.scrollTop=0;
    focus?.focus();
  }
  return {actions,open,error};
}
editor.oncancel=e=>{if(pendingEdit)e.preventDefault();};
// Keep only acknowledged changes for the active plan. A reload creates new firmware objects.
const histories=new WeakMap();
function historyButtons(setup) {
  const h=histories.get(menu.fw);
  if (!h || !(h.undo.length || h.redo.length)) return;
  const actions=text("div",undefined,"history");
  for (const [direction,label,key] of [["undo","Undo","Z"],["redo","Redo","Y"]]) {
    const change=h[direction].at(-1);
    const b=button(label,()=>replay(direction));
    b.disabled=!change;
    b.title=label+" · Ctrl+"+key+(change?" · "+change.item.name:"");
    actions.append(b);
  }
  setup.append(actions);
}
function replay(direction) {
  const change=histories.get(menu.fw)?.[direction].at(-1);
  if (!change || pendingEdit || editor.open) return;
  const {item,action,from,to}=change, undo=direction==="undo";
  if ((overridden(item)??"")!==(undo?to:from)) return;
  submitEdit(action,undo?from:to,item,"",direction);
}
function rememberEdit(edit) {
  const {fw,action,direction,item,from,to}=edit;
  if (["reading","favorite","reference","checkpoint","verify"].includes(action)) return;
  if (action!=="plan" && action!=="eco") {histories.delete(fw);return;}
  if (from===to) return;
  const h=histories.get(fw) || {undo:[],redo:[]};
  if (direction) {
    const change=h[direction].pop();
    h[direction==="undo"?"redo":"undo"].push(change);
  } else {
    h.undo.push({action,item,from,to});
    if (h.undo.length>50) h.undo.shift();
    h.redo.length=0;
  }
  histories.set(fw,h);
}
function submitEdit(action,value,item,base="",direction,batch) {
  const fw=action==="migrate"?firmware():menu.fw, plans=db.plans[fw.archive];
  if (pendingEdit || !plans) return;
  pendingEdit={item,action,fw,direction,from:item?overridden(item)??"":"",to:value};
  const form=editor.open?editor:quickEdit?.row;
  if (form) {
    pendingEdit.error=editor.open?$("error"):quickEdit.error;
    pendingEdit.error.textContent="";
    pendingEdit.fields=form.querySelectorAll("button:enabled,input:enabled,select:enabled");
    for (const field of pendingEdit.fields) field.disabled=true;
  }
  const info={archive:fw.archive,draft:plans.drafts[plans.active].name};
  if(action==="export") send("export:"+JSON.stringify({...info,format:value}));
  else send("plan:"+JSON.stringify({...info,action,value,batch,origin:action==="import"?snapshot.name:undefined,key:item?.q?settingKey(item):base}));
}
// Report each explicit override once, even if a form occurs in multiple menu paths.
function planEntries(active) {
  const keys=new Set(Object.keys(active.values));
  const result=[];
  let eco=active.eco;
  const order=new Map(menu.tabs.map(([name],i)=>[name,i]));
  for (const page of new Set([...menu.orderedPages,...menu.pages])) {
    for (const item of new Set([...page.normal,...page.items])) {
      if (item.q && keys.delete(settingKey(item))) result.push(item);
      else if (eco && ecoRow(item)) {result.push(item);eco=undefined;}
    }
  }
  const rank=i=>order.get(i.page.parts[0])??order.size;
  return result.sort((a,b)=>rank(a)-rank(b));
}

function samePlanValues(a,b) {
  return a.base===b.base && a.eco===b.eco &&
    Object.keys(a.values).length===Object.keys(b.values).length &&
    Object.entries(a.values).every(([key,value])=>b.values[key]===value);
}
function verificationLabel(v) {
  return "Matches "+count(v.matched)+" · Differs "+count(v.different)+" · Unverified "+count(v.unverified);
}
function lastExportCheck(active) {
  if (!active) return;
  const history=book()?.history || [];
  let name=active.name,entry;
  for (let i=history.length-1;i>=0;i--) {
    const revision=history[i];
    if (revision.action==="Plan deleted") {
      if (revision.draft.name===name) break;
      continue;
    }
    if (revision.action==="Renamed" && revision.draft.name===name && revision.target!==name) break;
    if (revision.target!==name) continue;
    if (revision.action==="Renamed") name=revision.draft.name;
    // A different source and target otherwise marks the creation of a separate plan.
    else if (revision.draft.name!==name) break;
    else if (revision.verification) {entry=revision;break;}
  }
  if (!entry) return;
  const current=samePlanValues(entry.draft,active);
  const keys=new Set([...Object.keys(entry.draft.values),...Object.keys(active.values)]);
  const changed=[...keys].filter(key=>entry.draft.values[key]!==active.values[key]).length+
    Number(entry.draft.eco!==active.eco);
  const changesSince=[changed?count(changed)+" edits changed":"",entry.draft.base!==active.base?"Base changed":""].filter(Boolean).join(" · ");
  return {entry,current,status:current?verificationLabel(entry.verification):changesSince};
}
function reviewPlan({verifyExport=false,exportName="",exportDigest="",view}={}) {
  if (pendingEdit || !draft()) return;
  const active=draft(),base=basis(active),items=planEntries(active);
  const {actions,open,error}=beginDialog(verifyExport?"Verify against export":"Review plan",active.name+" · BIOS "+version);
  const review=text("div",undefined,"review");
  const controls=text("div",undefined,"toolbar");
  const sources=[];
  if (!verifyExport) {
    if (active.base) sources.push(["base","Base · "+(profileLabel(base) || "missing")]);
    if (snapshot && snapshot.digest!==active.base) sources.push(["profile","Configured · "+profileLabel(snapshot)]);
    sources.push(["default","Default"]);
  }
  const imports=db.profiles.filter(p=>p.version===version && (verifyExport || (p!==snapshot && p!==base)));
  if (verifyExport) sources.push(["","Select a BIOS export …"]);
  for(const [index,p] of imports.entries()) sources.push(["import"+index,(verifyExport?"":"Export · ")+profileLabel(p)]);
  const chosen=imports.findIndex(p=>p.name===exportName && (!exportDigest || p.digest===exportDigest));
  const source=select(verifyExport?"BIOS export":"Compare with",sources,
    view && sources.some(([key])=>key===view.source)?view.source:chosen>=0?"import"+chosen:sources[0][0],
    ()=>{category="all";renderList();});
  const summary=text("div",undefined,"reviewFilters");
  const list=text("div",undefined,"reviewList");
  const checks=new Map(items.filter(i=>i.q).map(i=>[i,planRules(i,pathTo(i.page))]));
  const record=button("Save check to history",()=>{
    const p=selectedExport();
    if (p) submitEdit("verify",p.name,undefined,p.digest);
  },"action primary");
  function selectedExport() {
    return source.value.startsWith("import")?imports[Number(source.value.slice(6))]:undefined;
  }
  let category=view?.category ?? "all";
  function restorePosition() {
    if (!view) return;
    list.querySelectorAll("button")[view.index]?.focus({preventScroll:true});
    list.scrollTop=view.top;
    editor.scrollTop=view.dialogTop;
  }
  function reference(item,index) {
    if (!item.q) return;
    if(index) return checkedSample(item,index);
    const defaults=defaultsOf(item.q);
    if (defaults.length===1 && validValue(item.q,defaults[0])) return defaults[0];
  }
  function renderList() {
    const selectedProfile=source.value==="base"?base:source.value==="profile"?snapshot:
      selectedExport();
    const index=source.value==="default"?null:profileIndex(selectedProfile);
    resultSource.textContent=selectedProfile?"Export · "+selectedProfile.name+(selectedProfile.digest===active.base?" · identical to Base":" · verify time and origin yourself"):"";
    if (verifyExport && !selectedProfile) {
      record.disabled=true;
      summary.replaceChildren();
      list.replaceChildren(note("Select or import a BIOS export for this firmware."));
      return;
    }
    record.disabled=!selectedProfile || !changes(active);
    const rows=items.map(item=>{
      const before=reference(item,index),after=overridden(item,active);
      const sample=index?.get(item.q);
      return {item,before,after,sample,blocked:checks.get(item)?.blocked,state:before==null?"unknown":before===after?"same":"different"};
    });
    summary.replaceChildren();
    const filters=verifyExport?[["all","All"],["different","Differs"],["same","Matches"],["unknown","Unverified"]]:
      [["all","All"],["different","Different"],["same","Same"],["unknown","Unknown"],["blocked","Locked"]];
    for (const [key,label] of filters) {
      const n=key==="all"?rows.length:rows.filter(r=>key==="blocked"?r.blocked:r.state===key).length;
      const b=button(label+" "+count(n),()=>{category=key;renderList();});
      b.setAttribute("aria-pressed",String(key===category));
      b.disabled=!n;
      summary.append(b);
    }
    list.replaceChildren();
    const head=text("div",undefined,"reviewLine");
    head.append(text("span","Setting"),text("span",verifyExport?"Export":source.selectedOptions[0].text.split(" · ")[0]),text("span","Custom"));
    list.append(head);
    let path;
    for (const {item,before,after,state,sample} of rows) {
      if (category==="blocked" ? !checks.get(item)?.blocked : category!=="all" && category!==state) continue;
      if (item.path!==path) {
        path=item.path;
        list.append(text("div",path,"reviewPath"));
      }
      const row=button("",()=>{
        const previous={source:source.value,category,top:list.scrollTop,dialogTop:editor.scrollTop,
          index:[...list.querySelectorAll("button")].indexOf(row),
          format:review.querySelector(".exportCheck select")?.value};
        editor.close();
        openPage(pathTo(item.page),item,()=>reviewPlan({verifyExport,exportName,exportDigest,view:previous}));
      },"reviewLine");
      const label=text("span",item.name);
      if(checks.get(item)?.blocked) label.append(text("span","Lock condition met","meta warn"));
      if (!item.q) label.append(text("span",verifyExport?"Image-only goal · no profile field":"Plan target only · Image 110","meta"));
      else if (sample?.issue) label.append(text("span",sample.issue,"meta warn"));
      else if (verifyExport && state==="unknown") label.append(text("span","No mapped value in this export","meta warn"));
      if (verifyExport && state!=="unknown") label.append(text("span",state==="same"?"Matches plan":"Differs from plan","meta"));
      row.append(label,text("span",sample?.issue?sampleLabel(item.q,sample):before==null?"Unknown":displayValue(item.q,before),state==="unknown"?"warn":""),
        text("strong",item.q?displayValue(item.q,after):after,state==="different"?"hi":""));
      row.title="To setting · "+item.name;
      list.append(row);
    }
    if (!rows.length) list.append(note(active.base?"No own changes. The Plan uses the profile base.":"The Plan contains no values yet."));
    list.scrollTop=0;
  }
  controls.append(text("span",verifyExport?"BIOS export":"Compare with"),source);
  if(verifyExport) controls.append(button("Import BIOS export …",()=>{
    const target={archive:menu.fw.archive,draft:active.name};
    editor.close();
    openSettings();
    startImport("import-profile",target);
  },"action"));
  else controls.append(button("Check dependencies …",()=>{editor.close();conditionReport();},"action"));
  const missing=changes(active)-items.length;
  const blocked=[...checks.values()].filter(c=>c.blocked).length,unknown=[...checks.values()].filter(c=>c.unknown).length;
  const resultSource=note("");
  const last=lastExportCheck(active);
  if (last) review.append(text("p","Last saved check · "+readTime(last.entry)+
    " · "+last.entry.verification.profile.name+" · "+last.status,last.current?"note":"note warn"));
  review.append(controls,resultSource,summary,list);
  if (blocked || unknown) {
    review.append(text("p",blocked+" entries with a lock condition · "+unknown+" with open rules.","note warn"));
    if (!verifyExport && unknown) review.append(button("Find unresolved causes",()=>{
      editor.close();conditionReport(undefined,"unknown");
    },"action"));
  }
  if (missing) review.append(text("p",count(missing)+" Entries without a clear line in the preview.","warn"));
  if (verifyExport) {
    review.append(note("This checks explicit plan changes against the selected file. Check when the export was created. Image-only targets have no profile value."));
    editor.append(review);
    actions.append(button("Back to review",()=>reviewPlan(),"action"),button("Close",()=>editor.close(),"action"),record);
    renderList();
    open(source);restorePosition();
    return;
  }
  review.append(note("Only your edits are shown. Unknown means there is no verified comparison value. Your plan base stays unchanged."));
  const check=text("div",undefined,"exportCheck");
  const mode=select("File format",[["json","Workbench JSON"],["html","Checklist · HTML"],...(expert?[["a25","A25 · experimental"]]:[])],
    view?.format || "json",verify);
  const result=text("span");
  result.setAttribute("role","status");
  const warning=note("");
  const save=button("Export",()=>submitEdit("export",mode.value),"action primary");
  function verify() {
    error.textContent="";
    save.disabled=true;
    result.textContent="Export is checked locally …";
    result.className="";
    const native=mode.value==="a25";
    warning.className=native?"note warn":"note";
    warning.textContent=native?"Contains private original data. Only Green, Speed and Brightness on verified 4.70 templates. BIOS import unchecked. Do not apply.":
      mode.value==="html"?"All custom entries with Base value. Check off offline in the browser or print as PDF. Checkmarks are not saved.":
      "Local copy in Database/ · "+(active.base?"With profile base "+(profileLabel(base) || "(missing)"):"Without profile base")+" · No BIOS import.";
    const request=JSON.stringify({archive:menu.fw.archive,draft:active.name,format:mode.value});
    check.dataset.request=request;
    check.onpreview=msg=>{
      result.textContent=msg.failure || msg.summary;
      result.className=msg.failure?"warn":"hi";
      save.disabled=!!msg.failure;
    };
    send("preview:"+request);
  }
  check.append(mode,result);
  review.append(check,warning);
  editor.append(review);
  actions.append(button("Verify against export",()=>reviewPlan({verifyExport:true}),"action"),
    button("Manage plans",managePlans,"action"),button("Close",()=>editor.close(),"action"),save);
  renderList();
  open(source);
  restorePosition();
  verify();
}

function sharedBytes(item){
  const q=item.q;
  return !q.width || item.m.questions.some(other=>other!==q && other.store===q.store && other.width &&
    other.offset<q.offset+q.width && q.offset<other.offset+other.width);
}
function migrationRows(from,to,d,base){
  const left=flatten(from),old=uniqueIndex(left),fresh=uniqueIndex(flatten(to));
  const values=new Map(),rows=[];
  for(const [q,sample] of profileIndex(base,from)){
    if(sample.module==null) continue;
    const m=from.modules[sample.module],key=settingKey({m,q});
    values.set(key,values.has(key)?null:sample.checked);
  }
  for(const [key,value] of Object.entries(d.values)) values.set(key,value);
  for(const item of left){
    const key=settingKey(item);
    if(!values.has(key)) continue;
    const value=values.get(key),target=fresh.get(item.key);
    values.delete(key);
    let reason="",manual="";
    if(!item.form?.name || !item.store?.guid || !item.store.name || !item.q.name || !old.get(item.key) || target===null) reason="Not clear";
    else if(!target) reason="No target";
    else if(!validValue(item.q,value) || !validValue(target.q,value)) reason="Value unresolved";
    else if(item.store.size!==target.store.size) reason="Memory size changed";
    else {
      const differences=difference(item,target);
      if(onlyIds(differences)){
        if(sharedBytes(item) || sharedBytes(target)) reason="ID change · memory range not clear";
        else manual="Form "+hex(item.q.form)+" → "+hex(target.q.form)+" · Question "+hex(item.q.id)+" → "+hex(target.q.id);
      } else reason=differences.join(", ");
    }
    rows.push({label:item.q.name || "Untitled",path:item.path,q:item.q,own:Object.hasOwn(d.values,key),value,target,reason,manual});
  }
  if(d.eco) rows.push({label:"ECO Mode",own:true,value:d.eco,reason:"Image evidence without field"});
  return rows;
}
function migrationDialog(from,to){
  const source=db.plans[from.archive];
  const {actions,open}=beginDialog("Transfer Plan","BIOS "+from.version+" → "+to.version);
  const plans=select("Source Plan",source.drafts.map((d,i)=>[String(i),d.name]),String(source.active),build);
  const summary=note(""),rows=text("div",undefined,"batchRows"),name=text("input");
  name.maxLength=40;name.setAttribute("aria-label","New target Plan");
  const search=text("input");
  search.type="search";search.placeholder="Search setting, path or reason";search.setAttribute("aria-label",search.placeholder);
  const scope=select("Show",[["own","Own entries"],["base","Base values"],["ready","Match"],["manual","Verify ID change"],["all","All"],["skip","Skipped"]],"own",filterRows);
  const controls=text("div",undefined,"toolbar");
  const mark=button("Mark matches",()=>{
    for(const entry of shown) if(entry.box && !entry.manual) entry.box.checked=mark.dataset.check==="yes";
    update();
  },"action");
  controls.classList.add("migration");controls.append(search,scope,mark);
  let entries=[],shown=[];
  const save=button("Create target Plan",()=>{
    const batch=Object.fromEntries(entries.filter(e=>e.box?.checked).map(e=>[settingKey(e.target),e.value]));
    submitEdit("migrate",name.value.trim(),undefined,"",undefined,batch);
  },"action primary");
  function update(){
    const total=entries.filter(e=>e.box?.checked).length;
    save.disabled=!total;
    mark.disabled=!shown.some(e=>e.box && !e.manual);
    const add=shown.some(e=>e.box && !e.manual && !e.box.checked);
    mark.dataset.check=add?"yes":"no";
    mark.textContent=mark.disabled?"No bulk selection":add?"Mark matches":"Deselect matches";
    const eligible=shown.filter(e=>e.box).length;
    summary.textContent=count(eligible)+" of "+count(shown.length)+" Transferable matches · "+count(total)+" selected · of which "+count(entries.filter(e=>e.manual && e.box.checked).length)+" ID change";
    if(!eligible && scope.value==="own" && !search.value && entries.some(e=>!e.own && e.box))
      summary.textContent+=" · select Base values separately";
  }
  function filterRows(){
    const term=search.value.toLowerCase().trim();
    shown=entries.filter(e=>(scope.value==="all" || (scope.value==="skip"?e.reason:scope.value==="manual"?e.manual:scope.value==="ready"?e.box && !e.manual:scope.value==="own"?e.own:!e.own)) && e.keywords.includes(term));
    rows.replaceChildren(...shown.map(e=>e.line));if(!shown.length) rows.append(note("No matches. Change search or filter."));rows.scrollTop=0;update();
  }
  search.oninput=filterRows;
  function build(){
    const d=source.drafts[Number(plans.value)];
    const base=d.base && db.profiles.find(p=>p.version===from.version && p.digest===d.base);
    const proposed=Array.from(from.version+" · "+d.name).slice(0,40).join("").trimEnd();
    const targetPlans=db.plans[to.archive].drafts;
    name.value=targetPlans.some(p=>p.name.toLowerCase()===proposed.toLowerCase())?copyName(proposed,targetPlans):proposed;
    search.value="";scope.value=changes(d)?"own":"ready";entries=[];
    search.disabled=scope.disabled=!!d.base && !base;
    if(search.disabled){filterRows();summary.textContent="Profile Base missing. Please import first.";return;}
    const board=indexedMenu(from);
    entries=migrationRows(from,to,d,base);
    entries.sort((a,b)=>Number(b.own)-Number(a.own) || Number(!!a.reason)-Number(!!b.reason));
    for(const r of entries){
      const path=board.byQuestion.get(r.q)?.path || r.path || "Image";
      const line=r.line=text(r.reason?"div":"label",undefined,r.reason?"":"check");
      if(!r.reason){
        const box=r.box=text("input");box.type="checkbox";box.checked=r.own && !r.manual;box.onchange=update;
        line.append(box);
      }
      const title=text("span",r.label+" · "+(r.q && validValue(r.q,r.value)?displayValue(r.q,r.value):(r.value??"—")));
      title.append(text("span",(r.own?"Own":"Base")+" · "+(r.reason?"Skipped · "+r.reason+" · ":"")+path,r.reason?"warn":"meta"));
      if(r.manual){
        const dest=indexedMenu(to).byQuestion.get(r.target.q);
        title.append(text("span","Verify individually · "+r.manual,"meta warn"),
          text("span","Target · "+(dest?.path || r.target.path),"meta"));
      }
      line.append(title);
      r.keywords=title.textContent.toLowerCase();
    }
    filterRows();
  }
  editor.append(plans,note("Only matching own values are preselected. Always verify and mark ID changes individually. Same field characteristics do not guarantee same effect. Filters keep the selection."),controls,summary,rows,text("small","New target Plan without profile binding"),name);
  actions.append(button("Cancel",()=>editor.close(),"action"),save);
  build();open(plans);
}

function resetEntries(page){
  const found=new Map();
  for(const item of [...page.normal,...page.items]){
    const value=overridden(item);
    if(value==null) continue;
    const key=item.q?settingKey(item):"eco";
    if(!found.has(key)) found.set(key,{item,key,value});
  }
  return [...found.values()];
}
function copyName(original,drafts=book().drafts){
  const used=new Set(drafts.map(d=>d.name.toLowerCase()));
  const stem=original.replace(/ Copy(?: \d+)?$/i,"");
  for(let n=1;;n++){
    const suffix=n===1?" Copy":" Copy "+n;
    const name=Array.from(stem).slice(0,40-suffix.length).join("").trimEnd()+suffix;
    if(!used.has(name.toLowerCase())) return name;
  }
}
function resetDialog(page){
  if(pendingEdit || listing() || page!==menuPage() || !draft()) return;
  const entries=resetEntries(page);
  if(!entries.length) return;
  const {actions,open}=beginDialog("Reset menu",routeName(menu.pages,trail));
  const rows=text("div",undefined,"batchRows"),summary=note(""),name=text("input");
  name.maxLength=40;name.value=copyName(draft().name);name.setAttribute("aria-label","Name of the new copy");
  const save=button("Create copy",()=>submitEdit("reset",name.value.trim(),undefined,String(page.id),undefined,
    Object.fromEntries(entries.filter(e=>e.box.checked).map(e=>[e.key,e.value]))),"action primary");
  const all=button("Select all",()=>{
    const check=entries.some(e=>!e.box.checked);
    for(const e of entries) e.box.checked=check;
    update();
  },"action");
  function update(){
    const n=entries.filter(e=>e.box.checked).length;
    save.disabled=!n;
    summary.textContent=n+" of "+entries.length+" Reset changes";
    all.textContent=n===entries.length?"Clear selection":"Select all";
  }
  for(const e of entries){
    const {item,value}=e,base=inherited(item);
    const line=text("label",undefined,"check"),title=text("span",item.name);
    const box=e.box=text("input");box.type="checkbox";box.checked=visible.includes(item);box.onchange=update;
    const source=base!=null?"Base profile":item.q?"No Base value":"Plan target · Image 110";
    title.append(text("span",source+(visible.includes(item)?"":" · outside the display"),"meta"));
    line.append(box,title,text("strong",(item.q?displayValue(item.q,value):value)+" → "+(base==null?"Unknown":displayValue(item.q,base))));
    rows.append(line);
  }
  editor.append(note("Remove only marked own values in this form. Submenus and the source Plan remain. Without a Base value, Custom stays open."),summary,rows,text("small","Copy name"),name);
  actions.append(all,button("Cancel",()=>editor.close(),"action"),save);
  update();open(all);
}

function batchDialog() {
  const {actions,open}=beginDialog("Apply values",draft().name+" · BIOS "+version);
  const items=[...new Map(visible.filter(i=>editable(i.q)).map(i=>[settingKey(i),i])).values()];
  const rows=text("div",undefined,"batchRows"),summary=note("");
  const options=[["default","Default · Firmware"]];
  if(snapshot) options.unshift(["profile","Configured · "+profileLabel(snapshot)]);
  const source=select("Value source",options,options[0][0],build);
  const name=text("input");
  name.maxLength=40;name.value=copyName(draft().name);name.setAttribute("aria-label","Name of the new copy");
  let candidates=[];
  const save=button("Create copy",()=>submitEdit("batch",name.value.trim(),undefined,"",undefined,
    Object.fromEntries(candidates.filter(r=>r.box.checked).map(r=>[r.key,r.value]))),"action primary");
  function update(){
    const n=candidates.filter(r=>r.box.checked).length;
    save.disabled=!n;
    all.textContent=n && n===candidates.length?"Clear selection":"Select all";
    summary.textContent=n+" selected · "+(items.length-candidates.length)+" unchanged or no definite value";
  }
  const all=button("Select all",()=>{
    const check=candidates.some(r=>!r.box.checked);
    for(const r of candidates) r.box.checked=check;
    update();
  },"action");
  function build(){
    candidates=[];rows.replaceChildren();
    for(const i of items){
      const values=source.value==="profile"?[profileValue(i)]:defaultsOf(i.q);
      const value=values[0];
      if(values.length!==1 || !validValue(i.q,value) || value===planned(i)) continue;
      const box=text("input");box.type="checkbox";box.onchange=update;
      const line=text("label",undefined,"check"),title=text("span",i.name);
      title.append(text("span",i.path,"meta"));
      line.append(box,title,text("strong",displayValue(i.q,planned(i))+" → "+displayValue(i.q,value)));
      rows.append(line);
      candidates.push({box,key:settingKey(i),value});
    }
    all.disabled=!candidates.length;update();
  }
  editor.append(note("Current form or all filtered matches. Only marked values change in a new plan copy. Hardware compatibility and visibility are unchecked."),source,summary,rows,text("small","Copy name"),name);
  actions.append(all,button("Cancel",()=>editor.close(),"action"),save);
  build();open(source);
}

function planDifferences(source,target){
  const seen=new Set(),result=[];
  for(const page of new Set([...menu.orderedPages,...menu.pages])){
    for(const i of new Set([...page.normal,...page.items])){
      if(!editable(i.q) && !ecoRow(i)) continue;
      const key=i.q?settingKey(i):"eco";
      if(seen.has(key)) continue;
      seen.add(key);
      const old=planned(i,target),value=planned(i,source);
      if(old===value) continue;
      const format=v=>i.q?displayValue(i.q,v):v??"—";
      result.push({key,value,own:overridden(i,source)!=null,label:i.name,path:i.path,delta:format(old)+" → "+format(value)});
    }
  }
  return result;
}
function mergePlans(){
  const target=draft(),others=book().drafts.filter(d=>d!==target);
  if(!others.length)return;
  const {actions,open}=beginDialog("Apply differences","Copy of "+target.name+" · BIOS "+version);
  const source=select("Values from plan",others.map(d=>[d.name,d.name]),otherDraft().name,build);
  const name=text("input");name.maxLength=40;name.value=copyName(target.name);name.setAttribute("aria-label","Name of the new copy");
  const rows=text("div",undefined,"batchRows"),summary=note(""),query=text("input");
  query.type="search";query.placeholder="Search settings or menu";query.setAttribute("aria-label",query.placeholder);
  const controls=text("div",undefined,"toolbar migration");
  const scope=select("Value source",[["own","Own values"],["base","Base values"],["all","All values"]],"own",filterRows);
  let choices=[],shown=[];
  const save=button("Create copy",()=>submitEdit("merge",name.value.trim(),undefined,source.value,undefined,
    Object.fromEntries(choices.filter(r=>r.box.checked).map(r=>[r.key,r.value]))),"action primary");
  const mark=button("Mark matches",()=>{
    const check=shown.some(r=>!r.box.checked);
    for(const r of shown)r.box.checked=check;
    update();
  },"action");
  function update(){
    const n=choices.filter(r=>r.box.checked).length;
    save.disabled=!n;mark.disabled=!shown.length;
    mark.textContent=shown.some(r=>!r.box.checked)?"Mark matches":"Deselect matches";
    summary.textContent=count(shown.length)+" Matches · "+count(n)+" selected in total";
  }
  function filterRows(){
    const term=query.value.trim().toLowerCase();
    shown=choices.filter(r=>(scope.value==="all" || (scope.value==="own")===r.own) && r.search.includes(term));
    rows.replaceChildren(...shown.map(r=>r.line));rows.scrollTop=0;
    if(!shown.length)rows.append(note("No matching differences with a known source value."));
    update();
  }
  function build(){
    const d=others.find(o=>o.name===source.value);
    choices=[];shown=[];query.value="";scope.value="own";
    if([d,target].some(o=>o.base && !basis(o))){
      update();save.disabled=mark.disabled=query.disabled=scope.disabled=true;
      rows.replaceChildren(note("Profile Base missing. Please import first."));return;
    }
    query.disabled=scope.disabled=false;
    for(const r of planDifferences(d,target)){
      if(r.value==null) continue;
      const line=r.line=text("label",undefined,"check"),box=r.box=text("input");
      box.type="checkbox";box.onchange=update;
      const title=text("span",r.label);title.append(text("span",(r.own?"Own":"Base")+" · "+r.path,"meta"));
      line.append(box,title,text("strong",r.delta));
      r.search=(r.label+" "+r.path).toLowerCase();choices.push(r);
    }
    if(!choices.some(r=>r.own))scope.value="base";
    filterRows();
  }
  query.oninput=filterRows;
  controls.append(query,scope,mark);
  editor.append(text("small","Apply values from"),source,note("Active → Copy. Only marked values change. Filters keep the selection, a different source plan clears it."),controls,summary,rows,text("small","New plan"),name);
  actions.append(button("Back",managePlans,"action"),save);
  build();open(source);
}
function revisionDialog(){
  const history=book().history||[],active=draft();
  const {actions,open}=beginDialog("History","BIOS "+version+" · "+active.name);
  const list=text("div",undefined,"revisionList");
  const observation=text("input");
  observation.maxLength=240;
  observation.placeholder="Stability note (optional) · e.g. 3 cold boots without errors";
  observation.setAttribute("aria-label","Stability note for current state");
  const checkpoint=button("Save now",()=>submitEdit("checkpoint",observation.value.trim()),"action primary");
  observation.oninput=()=>{checkpoint.textContent=observation.value.trim()?"Save with note":"Save now";};
  for(let n=history.length-1;n>=0;n--){
    const r=history[n],d=r.draft;
    const line=text("details"),title=text("summary");
    title.append(text("strong",d.name),text("span",new Date(r.time*1000).toLocaleString("en-US")+" · "+r.action,"meta"));
    if(r.observation) title.append(text("span","Own note · "+r.observation,"meta"));
    if(r.verification) title.append(text("span",verificationLabel(r.verification),"meta"));
    line.append(title);
    if(r.verification) line.append(note("Export · "+r.verification.profile.name),text("code",r.verification.profile.digest));
    if(r.target!==d.name)line.append(note("Then active · "+r.target));
    const missing=d.base && !basis(d);
    line.append(note("State · "+changes(d)+(changes(d)===1?" own entry · ":" custom entries · ")+(missing?"Base missing":d.base?profileLabel(basis(d)):"Without profile base")));
    const recover=button("Restore as copy",()=>submitEdit("recover","",undefined,String(n)),"action");
    recover.disabled=!!missing;
    line.append(recover);
    line.ontoggle=()=>{
      if(!line.open || line.dataset.ready)return;
      line.dataset.ready="1";
      if(missing || (active.base && !basis(active))){
        line.append(note("Re-import the missing base profile."));return;
      }
      const diffs=planDifferences(d,active);
      line.append(note(count(diffs.length)+" Value differences · active plan → saved state"));
      for(const row of diffs){
        const field=pair(row.label,row.delta);
        field.title=row.path;line.append(field);
      }
    };
    list.append(line);
  }
  if(!history.length)list.append(note("No saved state yet."));
  editor.append(note("The active plan is saved before changes. The last 30 states per BIOS are kept until the file limit. Notes stay with the saved state and expire with it. Restore creates a copy."),observation,list);
  actions.append(button("Back",managePlans,"action"),checkpoint);
  open(checkpoint);
}
function managePlans(create=false) {
  const active=draft();
  const {actions,open}=beginDialog("Manage plans","BIOS "+version+" · Local");
  editor.append(note("Readings and favorites apply to all plans of this firmware. Imported profiles remain unchanged."));
  const list=text("div",undefined,"draftList");
  for (const d of book().drafts) {
    const row=button("",()=>submitEdit("select",d.name),"node"+(d===active?" current":""));
    const size=changes(d);
    row.append(text("b",d.name+(d.base?" · "+(profileLabel(basis(d)) || "Base missing"):"")),text("span",d===active?"✓":"›"));
    row.disabled=d===active;
    list.append(row);
    if (!size) {
      list.append(text("p","No changes","meta draftChanges"));
      continue;
    }
    const details=text("details",undefined,"draftChanges");
    const summary=text("summary",count(size)+(size===1?" change":" changes"));
    summary.setAttribute("aria-label",summary.textContent+" · "+d.name);
    details.append(summary);
    details.ontoggle=()=>{
      if (!details.open || details.dataset.ready) return;
      details.dataset.ready="1";
      details.append(note("Plan base → Custom"));
      if (d!==active) details.append(note("Settings open in the active plan · "+active.name));
      const entries=planEntries(d);
      for (const item of entries) {
        const row=button("",()=>{
          editor.close();
          openPage(pathTo(item.page),item);
        },"draftChange");
        row.title="Open setting · "+item.name;
        const base=item.q?displayValue(item.q,inherited(item,d)):"—";
        const value=item.q?displayValue(item.q,overridden(item,d)):overridden(item,d);
        row.append(text("small",item.path),pair(item.name,base+" → "+value));
        details.append(row);
      }
      if (entries.length<size) details.append(note(count(size-entries.length)+" stored changes have no menu match."));
    };
    list.append(details);
  }
  editor.append(list,text("small","Active · "+active.name));
  const buttons=text("div",undefined,"toolbar");
  for (const [action,label] of [["new","New"],["copy","Copy"],["rename","Rename"],["delete","Delete"]]) {
    const b=button(label,()=>change(action),"action"+(action==="delete"?" removed":""));
    if(action==="delete") b.disabled=book().drafts.length===1;
    buttons.append(b);
  }
  editor.append(buttons);
  const tools=text("div",undefined,"toolbar transfers");
  const merge=button("Merge …",mergePlans,"action");
  merge.disabled=book().drafts.length<2;
  tools.append(button("History · "+(book().history?.length||0),revisionDialog,"action"),merge);
  editor.append(tools);
  const from=button("Create from profile",()=>change("import"),"action");
  from.disabled=!snapshot?.values.length;
  const transfers=text("div",undefined,"toolbar transfers");
  transfers.append(from,button("Export …",reviewPlan,"action"));
  editor.append(transfers,note(snapshot?"Base for new plan · "+profileLabel(snapshot):"Select a profile in the BIOS for a complete draft."));
  const profiles=db.profiles.filter(p=>p.version===version);
  if(profiles.length || book().reference){
    const ref=referenceProfile();
    const choose=select("Personal reference profile",[["","No reference"],...profiles.map(p=>[p.name,profileLabel(p)])],ref?.name||"",()=>{});
    const apply=button("Apply",()=>{
      const selected=profiles.find(p=>p.name===choose.value);
      submitEdit("reference",selected?.name||"",undefined,selected?.digest||"");
    },"action");
    const box=text("div",undefined,"toolbar referencePicker");box.append(choose,apply);
    editor.append(text("small","Reference for Configured"),box,note(book().reference&&!ref?"Reference missing or replaced.":"Selected at startup for this BIOS. Plan base remains unchanged."));
  }
  actions.append(button("Done",()=>editor.close(),"action primary"));
  if(create===true && snapshot) change("import"); else open();
  function change(action) {
    const remove=action==="delete";
    const {actions,open}=beginDialog(({new:"Empty plan",import:"Create from profile",copy:"Create copy",rename:"Rename plan",delete:"Delete plan?"})[action],"BIOS "+version+" · "+active.name);
    const field=text("input");
    field.maxLength=40;field.placeholder="Plan name";field.setAttribute("aria-label",field.placeholder);
    if(action==="import") editor.append(note(snapshot.name+" · "+count(snapshot.values.length)+" experimental mappings. The base stays bound to the checksum of this export."));
    field.value=action==="import"?"Custom "+profileLabel(snapshot).slice(0,32):action==="new"?"":action==="copy"?copyName(active.name):active.name;
    const save=()=>submitEdit(action,field.value.trim(),undefined,action==="import"?snapshot.digest:"");
    field.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing)save();};
    if (remove) editor.append(note("The plan ’"+active.name+"’ will be removed. A state remains temporarily in history. Readings and favorites are kept."));
    else editor.append(field);
    const cancel=button("Back",managePlans,"action");
    actions.append(cancel,button(remove?"Delete plan":"Save",save,"action "+(remove?"removed":"primary")));
    open(remove?cancel:field);
    if (!remove) field.select();
  }
}

function editEco(item) {
  if(!ecoRow(item) || !draft()) return;
  const {actions,open}=beginDialog("ECO Mode","Plan target · Image 110");
  const field=select("Plan target",[["","No target"],["Auto","Auto · image value"],["65 W","65 W · help text"],["105 W","105 W · help text"]],draft().eco || "",()=>{});
  editor.append(note("Auto is visible in the image. 65 W and 105 W appear in BIOS help. The actual selection list and profile encoding are unknown. Save as target in plan only."),field);
  actions.append(button("Cancel",()=>editor.close(),"action"),button("Save",()=>submitEdit("eco",field.value,item),"action primary"));
  open(field);
}
function rangeHint(q) {
  // A unit in a title is evidence for the label, not a conversion factor.
  const unit=q.name.match(/(?:\(|\[)(mV|V|MHz|GHz|kHz|Hz|W|mW|ms|µs|ns|°C|RPM|%)(?:\)|\])\s*$/)?.[1];
  return "Raw value "+q.range[0]+" to "+q.range[1]+(q.range[2]!=="0"?" · step "+q.range[2]:"")+(unit?" · BIOS value "+unit:"");
}
function valueField(q,label,saved) {
  const numeric=q.kind==="Numeric";
  const field=numeric ? text("input") : select(label,[["","Please select"],...choices(q).map(v=>[v,displayValue(q,v)])],saved ?? "",()=>{});
  field.setAttribute("aria-label",label);
  if (numeric) {
    field.value=saved ?? "";
    field.placeholder="Integer · raw value";field.maxLength=21;
  }
  return field;
}

const draftStatus="Draft · Save first applies the value";
let quickEdit;
function closeQuick(focus=false) {
  if (!quickEdit) return;
  const {row,cell,field,bar}=quickEdit;
  quickEdit=undefined;
  if ($("status").textContent===draftStatus) updateStatus();
  row.classList.remove("editing");
  field.replaceWith(cell);
  bar.remove();
  if (focus) cell.focus({preventScroll:true});
  queueMicrotask(resumeReload);
}
document.addEventListener("click",e=>{
  if (quickEdit && !quickEdit.bar.contains(e.target) && !quickEdit.field.contains(e.target)) closeQuick();
},true);

function editInRow(item,index,cell) {
  if (pendingEdit || !editable(item.q)) return;
  closeQuick();
  activate(index);
  const {q}=item, numeric=q.kind==="Numeric";
  const row=cell.parentElement;
  const field=valueField(q,"Custom · "+item.name,planned(item));
  field.className="quickField";
  const bar=text("div",undefined,"quickBar");
  const hint=text("span",numeric?rangeHint(q):"Custom · "+draft().name,"meta");
  hint.id="quickHint";
  field.setAttribute("aria-describedby","quickHint quickError");
  const error=text("span",undefined,"warn");
  error.id="quickError";
  error.setAttribute("role","alert");
  let removing=false;
  const rules=planRules(item,routeFor(item.page));
  if(rules.blocked || rules.unknown){
    hint.textContent+=rules.blocked?" · Locked in saved plan":" · Condition open";
    hint.classList.add("conditional");
  }
  const originalHint=hint.textContent;
  const save=()=>{
    if(removing) return submitEdit("plan","",item);
    const v=field.value.trim();
    if (validValue(q,v)) return submitEdit("plan",v,item);
    error.textContent=numeric?"Please enter an integer between "+q.range[0]+" and "+q.range[1]+" eingeben."+
      (BigInt(q.range[2])>1n?" Step size "+q.range[2]+" beachten.":""):"Please select a value.";
    field.setAttribute("aria-invalid","true");
    field.focus();
    error.scrollIntoView({block:"nearest"});
  };
  const clearError=()=>{
    removing=false;
    more.disabled=false;
    hint.textContent=originalHint;
    error.textContent="";
    field.removeAttribute("aria-invalid");
    $("status").textContent=draftStatus;
  };
  field.oninput=clearError;
  if (numeric) {
    field.placeholder="Raw value";
    field.onkeydown=e=>{
      if(e.key==="Enter" && !e.isComposing) {e.preventDefault();save();}
    };
  }
  function fill(label,value) {
    if (!validValue(q,value)) return;
    const b=button(label,()=>{
      field.value=value;
      clearError();
      field.focus();
    },"action");
    b.title=label+" insert · "+displayValue(q,value);
    bar.append(b);
  }
  bar.append(hint,error);
  if(overridden(item)!=null){
    const base=inherited(item);
    const reset=button(base==null?"Remove":"Base value",()=>{
      clearError();
      removing=true;
      more.disabled=true;
      field.value=base??"";
      hint.textContent=base==null?"After save · Custom open":"After save · Base "+displayValue(q,base);
      field.focus();
    },"action restoreValue");
    reset.title=base==null?"Remove own change · Custom stays open":"Return to profile base · "+displayValue(q,base);
    bar.append(reset);
  }
  fill("Profile",profileValue(item));
  const defaults=defaultsOf(q);
  if (defaults.length===1) fill("Default",defaults[0]);
  const more=button("More …",()=>{
    const value=field.value.trim();
    closeQuick(true);
    editValue(item,false,value || undefined);
  },"action");
  more.title="Remove additional sources and value";
  bar.append(more,button("Cancel",()=>closeQuick(true),"action"),button("Save",save,"action primary"));
  quickEdit={row,cell,field,bar,error};
  $("status").textContent=draftStatus;
  row.classList.add("editing");
  cell.replaceWith(field);
  row.append(bar);
  row.scrollIntoView({block:"nearest"});
  field.focus({preventScroll:true});
  if (numeric) field.select();
  else if (field.showPicker) {
    try {field.showPicker();} catch { /* The focused select remains usable. */ }
  }
}

function editValue(item,manual=false,initial) {
  const {q}=item;
  if (!editable(q)) return;
  const saved=manual?reading(item)?.value:initial ?? planned(item);
  const {actions,open,error}=beginDialog(item.name,manual?"Reading · BIOS "+version:"Custom · "+draft().name);
  const label=manual?"Read in BIOS":"Planned value";
  const numeric=q.kind==="Numeric";
  const field=valueField(q,label,saved);
  if(numeric) editor.append(note(rangeHint(q)));
  if(!manual){
    const rules=planRules(item,routeFor(item.page));
    if(rules.blocked || rules.unknown) editor.append(note(rules.blocked?"A lock condition applies in the saved Plan. Actual visibility is open.":"Not all menu conditions are known."));
  }
  editor.append(field);
  if (!manual && inherited(item)!=null) editor.append(note("Base · "+profileLabel(basis(draft()))+" · "+displayValue(q,inherited(item))));
  if (!manual) {
    const preview=note("");
    preview.setAttribute("role","status");
    field.oninput=()=>{preview.textContent="";};
    const check=button("Check impact",()=>{
      const value=field.value.trim();
      preview.textContent=validValue(q,value)?draftImpact(item,value):"Please select a valid value first.";
    },"action");
    editor.append(check,preview);
    const sources=text("div",undefined,"fills");
    const defaults=defaultsOf(q);
    const fill=(label,value)=>{
      if (!validValue(q,value)) return;
      const b=button("",()=>{field.value=value;field.oninput();field.focus();error.textContent="";},"fill");
      b.append(text("span",label),text("strong",displayValue(q,value)));
      sources.append(b);
    };
    if (filter==="comparePlans") fill(otherDraft().name,planned(item,otherDraft()));
    fill("Profile",profileValue(item));
    if (defaults.length===1) fill("Default",defaults[0]);
    fill("Reading",reading(item)?.value);
    fill("Capture",pictureValue(item));
    if (sources.childElementCount) editor.append(text("small","Apply value"),sources);
  }
  editor.append(note(manual?"Enter only your own reading. The time of entry is saved.":"Saved to your local plan only. Hardware compatibility is not verified."));
  const submit=v=>submitEdit(manual?"reading":"plan",v,item);
  const save=()=>{
    const v=field.value.trim();
    if (validValue(q,v)) return submit(v);
    error.textContent=numeric?"Please note the range and step size of the integer.":"Please select a valid value.";
    field.focus();
  };
  if (manual?saved!=null:overridden(item)!=null) actions.append(button(!manual && inherited(item)!=null?"Base value":"Remove",()=>submit(""),"action removed"));
  actions.append(button("Cancel",()=>editor.close(),"action"),button("Save",save,"action primary"));
  if (numeric) field.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing)save();};
  open(field);
  if(numeric)field.select();
}

function valuePanel(panel,item) {
  const {q,store}=item, sample=samples.get(q), r=reading(item);
  if (!expert) {
    const box=text("div",undefined,"settingValues");
    const defaults=defaultsOf(q), value=planned(item);
    const canEdit=editable(q);
    const action=text("div",undefined,"settingCustom");
    const custom=text("div",undefined,"settingCustomValue");
    const source=overridden(item)!=null?"Own change":value!=null?"From plan base":"No plan value";
    custom.append(text("small","Custom"),text("strong",displayValue(q,value)),text("span",source,"meta"));
    action.append(custom);
    if (canEdit) action.append(button(value!=null?"Edit plan":"Plan value",()=>editValue(item),"action primary"));
    const grid=text("div",undefined,"settingValuesGrid");
    for (const [label,shown,origin] of [
      ["Configured",sampleLabel(q,sample),snapshot?"Saved profile":"No profile"],
      ["Default",defaultLabel(q),"Firmware"]
    ]) {
      const cell=text("div");
      cell.append(text("small",label),text("strong",shown),text("span",origin,"meta"));
      grid.append(cell);
    }
    box.append(action,grid);
    if(value!=null && defaults.length===1 && validValue(q,defaults[0]))
      box.append(note(value===defaults[0]?"Custom matches the firmware default.":"Custom differs from the firmware default."));
    if(defaults.length===1 && defaultLabel(q)==="Auto")
      box.append(note("Auto lets the firmware decide. The resulting value is unknown."));
    if(sample?.issue) box.append(note(sample.issue+" · cannot use this profile value."));
    panel.append(box);
    if (!canEdit) {
      panel.append(note(!book()?"Plan not readable. See sources.":q.kind==="Password"?"Passwords are not recorded.":"No verifiable value range."));
    }
    if (r || canEdit) {
      const read=text("div",undefined,"readingSummary");
      if (r) {
        const recorded=text("div");
        recorded.append(text("span","Own reading","meta"),text("strong",optionValue(q,r.value)),
          text("span","Recorded on "+readTime(r)+" · no live query","meta"));
        read.append(recorded);
      }
      if (canEdit) read.append(button(r?"Change reading":"Record reading",()=>editValue(item,true),"libraryLink"));
      panel.append(read);
    }
    return;
  }
  if (editable(q)) {
    const actions=text("div",undefined,"toolbar quick");
    actions.append(button(planned(item)!=null?"Edit plan":"Plan value",()=>editValue(item),"action primary"),
      button(r?"Change reading":"Record reading",()=>editValue(item,true),"action"));
    panel.append(actions);
  } else panel.append(note(!book()?"Plan not readable. See sources.":q.kind==="Password"?"Passwords are not recorded.":"No verifiable value range."));
  const box=text("div",undefined,"values");
  if (r) box.append(pair("Own reading",optionValue(q,r.value)),note("Recorded on "+readTime(r)+" · no live query"));
  const groups=new Map();
  for (const o of item.row.observations || []) {
    if (!groups.has(o.text)) groups.set(o.text,[]);
    groups.get(o.text).push(o.image);
  }
  for(const [value,images] of groups) {
    const line=pair("",value);
    line.firstChild.append("Capture ");
    for (const n of images) {
      const link=button(String(n),()=>openPicture(n),"imageButton");
      link.title="Screenshots/"+menu.files[n-1];
      link.setAttribute("aria-label","Original image "+n+" view");
      if (n!==images[0]) line.firstChild.append(", ");
      line.firstChild.append(link);
    }
    box.append(line);
  }
  if (groups.size && pictureValue(item)==null) box.append(note("No unambiguous raw value in the image. No automatic comparison."));
  box.append(pair("Profile",snapshot ? sample ? sampleLabel(q,sample,true) : "Unassigned" : "Not selected"),
    pair("IFR Default",standard(q)),pair("Planned",optionValue(q,planned(item)),"hi"));
  if (draft()?.base) box.append(note("Custom · "+(overridden(item)!=null?"Own change":inherited(item)!=null?"From "+profileLabel(basis(draft())):"No Base value")));
  if (snapshot) {
    if (pictureDifference(item)) box.append(text("p","Profile and capture differ.","note warn"));
    box.append(note(snapshot.name+" · experimental"+(sample?.address!=null && expert?" · "+store?.name+" at "+hex(sample.address):"")));
    if (sample?.issue) box.append(text("p",sample.issue+" · not usable as Plan value.","warn"));
  }
  panel.append(box);
}

function editResult(msg) {
  const edit=pendingEdit;
  pendingEdit=undefined;
  if (msg.planError) {
    if (edit?.action==="reference" && !editor.open && tab==="bios") showBoard(visible[current]);
    $("status").textContent=editor.open?"Operation cancelled":"Not saved · "+msg.planError;
    if (edit?.error?.isConnected) {
      edit.error.textContent=msg.planError;
      for (const field of edit.fields) field.disabled=false;
      edit.error.scrollIntoView({block:"nearest"});
    }
    return;
  }
  if (msg.exported) {
    $("status").textContent="Local export saved";
    const {actions,open}=beginDialog("Copy saved","Local export");
    editor.append(text("code",msg.exported),note("The BIOS and the original file remain unchanged."));
    actions.append(button("Done",()=>editor.close(),"action primary"));open();return;
  }
  if (editor.open) editor.close();
  const inline=!!quickEdit;
  closeQuick();
  if (edit) rememberEdit(edit);
  db.plans[msg.saved]=msg.values;
  if(edit?.action==="reference") {
    chosenProfiles.delete(msg.saved);
    if(menu?.fw.archive===msg.saved) restoreProfile();
  }
  if(edit?.action==="migrate" && firmware()?.archive===msg.saved){
    tab="bios";menu=indexedMenu(firmware());trail=rootRoute(menu.tabs.find(([,id])=>id!=null)?.[1]);showIfr=false;routeNotice="";restoreProfile();reset();reviewPlan();return;
  }
  $("status").textContent=edit?.direction?(edit.direction==="undo"?"Undo":"Repeated")+" · "+edit.item.name:"Saved locally · BIOS unchanged";
  if (tab==="bios" && menu.fw.archive===msg.saved) {
    const item=visible[current];
    if (edit?.item && ["planned","pending","reading","favorites","conflicts","comparePlans","resolved"].includes(filter)) {
      const choice=menuFilters.find(f=>f[0]===filter);
      if (!menuResults(search.trim().toLowerCase(),choice).length) {
        if(item && edit?.item===item) return openPage(routeFor(item.page),item);
        return openPage(trail);
      }
    }
    const scroll=$("rows").scrollTop;
    showBoard(item);
    if(edit?.action==="checkpoint" || edit?.action==="verify") revisionDialog();
    if ((inline || edit?.direction) && item && visible[current]===item) {
      $("rows").scrollTop=scroll;
      selected.scrollIntoView({block:"nearest"});
      selected.focus({preventScroll:true});
    }
  }
}
