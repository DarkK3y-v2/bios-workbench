"use strict";

const $ = id => document.getElementById(id);
const send = message => window.chrome.webview.postMessage(message);
const hex = n => "0x" + n.toString(16).toUpperCase().padStart(4, "0");
const count = n => n.toLocaleString("en-US");
const text = (tag, content, cls = "") => {
  const node = document.createElement(tag);
  node.className = cls;
  if (content !== undefined) node.textContent = content;
  return node;
};
const symbols={
  gear:"M10 2h4l.6 2.3 1.6.7 2.1-1.2 2.9 2.9L20 8.8l.7 1.6L23 11v2l-2.3.6-.7 1.6 1.2 2.1-2.9 2.9-2.1-1.2-1.6.7L14 22h-4l-.6-2.3-1.6-.7-2.1 1.2-2.9-2.9L4 15.2l-.7-1.6L1 13v-2l2.3-.6L4 8.8 2.8 6.7l2.9-2.9L7.8 5l1.6-.7zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  plan:"M5 5h9M5 11h6M5 17h4M13 18l1-4 6-6 3 3-6 6z",
  favorites:"M12 3l2.8 5.8 6.4 1-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-1z",
  reading:"M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  compare:"M3 7h17l-4-4M21 17H4l4 4",
  folder:"M3 6h7l2 2h9v12H3zM3 11h18",
  guide:"M8 16h8M10 20h4M8 16c0-3-3-3-3-8a7 7 0 0 1 14 0c0 5-3 5-3 8",
  image:"M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M17 8h-1",
  arrow:"M9 5l7 7-7 7",
  search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  edit:"M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4",
  panel:"M3 4h18v16H3zM14 4v16",
  chip:"M5 5h14v14H5zM9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"
};
function icon(key) {
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("class","icon");svg.setAttribute("aria-hidden","true");svg.setAttribute("viewBox","0 0 24 24");
  const path=document.createElementNS(svg.namespaceURI,"path");
  path.setAttribute("d",symbols[key]);svg.append(path);
  return svg;
}
function button(label, fn, cls) {
  const node = text("button", label, cls);
  node.onclick = fn;
  return node;
}
function select(label, entries, value, fn) {
  const node = text("select");
  node.setAttribute("aria-label", label);
  node.title = label;
  for (const [key, name] of entries) node.add(new Option(name, key));
  node.value = value;
  node.onchange = () => fn(node.value);
  return node;
}
function group(parent, title, ...children) {
  const node = text("div", undefined, "group");
  node.append(text("small", title), ...children);
  parent.append(node);
  return node;
}
function pair(label, value, cls) {
  const node = text("div", undefined, "pair");
  node.append(text("span", label), text("b", value, cls));
  return node;
}
const note = str => text("p", str, "note");
const empty = str => text("div", str, "empty");
let db, device, automatic, message = "";
let expert=false;
let tab = "bios", version, before, profileName, previousName;
let moduleIndex = null, formId = null, filter = "", search = "";
let entries = [], current, visible = [], selected, scope = [];
const comparing = () => tab==="profiles" || tab==="diff";
const firmware = () => db.firmware.find(f => f.version === version);
const profile = name => db.profiles.find(p => p.name === name);
const formLabel = form => form?.name || "Without form title";
const label = q => q.name || "Question " + hex(q.id);
const variants = m => m.stores.find(s => /^(AmdSetup|AodSetup)/.test(s.name))?.name;
const moduleLabel = m => [m.name || "FormSet", variants(m)].filter(Boolean).join(" · ");
function shortLabel(m) {
  const store = variants(m);
  if (!store) return moduleLabel(m);
  return store.startsWith("Aod") ? "AMD OC · " + store.slice(8).toUpperCase() : "AMD CBS · " + store.slice(8);
}
function suppressed(q) {
  return q.conditions.some(c => {
    if (c === "SuppressIf  TRUE") return true;
    const literal = /^SuppressIf  (\d+) (\d+) (==|!=)$/.exec(c);
    return literal && ((literal[1] === literal[2]) === (literal[3] === "=="));
  });
}
function optionValue(q, value) {
  if (value == null) return "—";
  value=displayNumber(q,value);
  if (q.kind==="Checkbox" && ["0","1"].includes(value)) return value==="1"?"On · 1":"Off · 0";
  const names = [...new Set(q.options.filter(o => o.value === value && o.name).map(o => o.name))];
  return names.length === 1 ? names[0] + "  ·  " + value : value;
}
function standard(q) {
  const values = [...new Set(q.defaults.filter(([id]) => id === 0).map(([,v]) => v))];
  return values.map(v => optionValue(q, v)).join(" / ") || "—";
}
function flatten(fw) {
  if (!fw) return [];
  return fw.modules.flatMap((m, mi) => {
    const forms = new Map(m.forms.map(f => [f.id, f]));
    const stores = new Map(m.stores.map(s => [s.id, s]));
    return m.questions.map((q, qi) => {
      const form = forms.get(q.form), store = stores.get(q.store);
      const path = moduleLabel(m) + "  ›  " + formLabel(form);
      const key = JSON.stringify([m.guid, variants(m), form?.name, q.name, q.kind, store?.guid, store?.name]);
      const haystack = [q.name, q.help, path, hex(q.id), hex(q.offset), store?.name, ...q.options.map(o => o.name)].join(" ").toLowerCase();
      return {fw,m,mi,qi,q,form,store,path,key,haystack};
    });
  });
}
function uniqueIndex(list) {
  const index = new Map();
  for (const item of list) index.set(item.key, index.has(item.key) ? null : item);
  return index;
}
function difference(a,b) {
  const changed = [];
  for (const [key,name] of Object.entries({defaults:"Defaults",options:"Options",range:"Range",help:"Help text",
      signed:"Signedness",conditions:"Conditions",flags:"Flags",width:"Width",offset:"Offset",id:"Question ID",form:"Form ID",store:"Store ID"})) {
    if (JSON.stringify(a.q[key]) !== JSON.stringify(b.q[key])) changed.push(name);
  }
  return changed;
}
const onlyIds=changes=>changes.length>0 && changes.every(c=>c==="Question ID" || c==="Form ID");
function compare() {
  const left = flatten(db.firmware.find(f => f.version === before));
  const right = flatten(firmware());
  const old = uniqueIndex(left), fresh = uniqueIndex(right);
  for (const item of right) {
    const prev = old.get(item.key);
    if (!fresh.get(item.key) || prev === null || !item.q.name) item.state = "Ambiguous";
    else if (!prev) item.state = "Here only";
    else {
      item.prev = prev;
      item.changes = difference(prev,item);
      item.state = item.changes.length ? "Changed" : "Same";
    }
  }
  for (const item of left) {
    if (fresh.get(item.key) && old.get(item.key) && item.q.name) continue;
    item.state = fresh.has(item.key) || !old.get(item.key) || !item.q.name ? "Ambiguous" : "Previous only";
    item.mi = -1;
    right.push(item);
  }
  return right;
}
function profileRows() {
  const active = profile(profileName);
  if (!active) return [];
  const fw = db.firmware.find(f => f.version === active.version);
  const items = flatten(fw);
  const previous=profileIndex(profile(previousName),fw),present=profileIndex(active,fw);
  return items.filter(({q})=>present.has(q) || previous.has(q)).map(item=>{
    item.sample=present.get(item.q);
    item.other=previous.get(item.q);
    const a=item.other,b=item.sample;
    item.rawEqual=a?.value!=null && a.value===b?.value;
    item.issue=!!(a?.issue || b?.issue);
    item.comparable=a?.checked!=null && b?.checked!=null;
    item.state=previousName && (!a || !b)?"One-sided":item.issue?"Review":
      !previousName?"Single value":a.checked===b.checked?"Same":"Changed";
    return item;
  });
}
function reset() {
  search = ""; scope=[]; moduleIndex = formId = null;
  filter = tab === "diff" ? "Changes" : "";
  render();
}
function menuEntry(title, total, active, fn, sub = false) {
  const node = button("", fn, "node" + (sub ? " child" : "") + (active ? " current" : ""));
  node.append(text("b", title), text("em", total));
  node.title = title;
  $("tree").append(node);
}
function chooseModule(mi, id = null) {
  moduleIndex = mi; formId = id;
  tree(); refresh();
}
function locateQuestion(item) {
  const bio=indexedMenu(item.fw).byQuestion.get(item.q);
  item.bio=bio;
  item.parts=bio?.page.parts || ["No menu path",shortLabel(item.m),formLabel(item.form)];
  item.path=item.parts.join("  ›  ");
  item.haystack+=" "+item.path.toLowerCase();
}
function jumpToSetting(item) {
  version=item.fw.version;
  const {page}=item.bio;
  menu=indexedMenu(item.fw);
  if (tab==="profiles") rememberProfile(profileName);
  else restoreProfile();
  tab="bios";
  trail=pathTo(page);
  routeNotice="";
  showIfr=!page.normal.includes(item.bio);
  reset();
  refreshMenu(item.bio);
}
function comparisonTree(results) {
  const tree=$("tree"), tabs=$("boardtabs");
  tree.replaceChildren(text("small","Matches by BIOS menu"));
  tabs.replaceChildren();
  const pick=parts=>{scope=parts;refresh();tree.scrollTop=0;};
  const names=db.menus[tab==="profiles"?profile(profileName)?.version:version]?.tabs.map(([name])=>name) || [];
  const totals=new Map();
  for (const item of results) totals.set(item.parts[0],(totals.get(item.parts[0])||0)+1);
  for (const name of names) {
    const b=button(name,()=>pick([name]));
    b.setAttribute("aria-current",String(scope[0]===name));
    b.append(text("span",count(totals.get(name)||0),"tabCount"));
    b.title=name+" · "+count(totals.get(name)||0)+" Matches";
    tabs.append(b);
  }
  menuEntry("All menus",count(results.length),!scope.length,()=>pick([]));
  for (let i=0;i<scope.length;i++) {
    const prefix=scope.slice(0,i+1);
    const matches=results.filter(item=>prefix.every((name,n)=>item.parts[n]===name));
    menuEntry(scope[i],count(matches.length),i===scope.length-1,()=>pick(prefix),i>0);
  }
  const children=new Map();
  for (const item of visible) {
    const child=item.parts[scope.length];
    if (child) children.set(child,(children.get(child)||0)+1);
  }
  if (scope.length && children.size) tree.append(text("small","Submenus"));
  // Follow the target menu even if only descendants match the current filter.
  const order=new Set();
  if (!scope.length) {
    for (const name of names) order.add(name);
    order.add("No menu path");
  } else {
    const versions=tab==="profiles" ? [profile(profileName)?.version] : [version,before];
    for (const v of versions) {
      const fw=db.firmware.find(f=>f.version===v);
      if (!fw) continue;
      for (const {parts} of indexedMenu(fw).orderedPages) {
        if (parts.length===scope.length+1 && scope.every((name,n)=>name===parts[n])) order.add(parts.at(-1));
      }
    }
    for (const name of children.keys()) order.add(name);
  }
  for (const name of order) if (children.has(name))
    menuEntry(name,count(children.get(name)),false,()=>pick([...scope,name]),scope.length>0);
  tree.append(note("The numbers follow the search and filter. A possible menu path does not confirm visibility."));
}
function tree() {
  $("tree").replaceChildren();
  if (tab === "sources") {
    $("tree").append(text("small", "Local firmware"));
    for (const f of db.firmware) menuEntry("BIOS " + f.version, f.modules.length + " Modules", f.version === version, () => {
      version = f.version; render();
    });
    return;
  }
  $("tree").append(text("small","Menu structure"));
  menuEntry("All questions", count(entries.length), moduleIndex === null, () => chooseModule(null));
  const groups = new Map();
  firmware()?.modules.forEach((_,mi) => groups.set(mi,[]));
  for (const item of entries) {
    if (!groups.has(item.mi)) groups.set(item.mi, []);
    groups.get(item.mi).push(item);
  }
  for (const [mi, items] of groups) {
    const m = items[0]?.m || firmware().modules[mi];
    const name = shortLabel(m);
    menuEntry(name,count(items.length),moduleIndex === mi,() => chooseModule(mi));
    if (moduleIndex !== mi) continue;
    for (const form of m.forms) {
      const n = items.filter(e => e.q.form === form.id).length;
      const title = formLabel(form);
      const entry = title + (m.forms.some(f => f !== form && f.name === form.name) ? " · " + hex(form.id) : "");
      menuEntry(entry, count(n), formId === form.id, () => chooseModule(mi, form.id), true);
    }
  }
}
function controls() {
  const titles = {browse:"BIOS settings",diff:"Version comparison",profiles:"Profile comparison",sources:"Data Sources"};
  const first = text("div",undefined,"first");
  first.append(text("h1", titles[tab]));
  const bar = text("div",undefined,"toolbar");
  const versions = db.firmware.map(f => [f.version,"BIOS " + f.version]);
  if (tab === "browse") first.append(select("Firmware",versions,version,v => {version=v;reset();}));
  if (tab === "diff") {
    bar.append(select("Source Version",versions,before,v => {before=v;reset();}),
      button("⇄ Swap",()=>{[before,version]=[version,before];reset();},"action"),
      select("Target Version",versions,version,v => {version=v;reset();}));
    const from=db.firmware.find(f=>f.version===before);
    if(before!==version && db.plans[from?.archive] && db.plans[firmware().archive])
      bar.append(button("Migrate plan …",()=>migrationDialog(from,firmware()),"action"));
  }
  if (tab === "profiles" && profile(profileName)) {
    const active = profile(profileName);
    const list = db.profiles.filter(p => p.version === active.version && p !== active).map(p=>[p.name,profileLabel(p)]);
    bar.append(select("Comparison Profile",[["","No Comparison"],...list],previousName,v => {previousName=v;reset();}),
      text("span","→"),select("Active Profile",db.profiles.map(p=>[p.name,profileLabel(p)]),profileName,v => {
        const old = profileName;
        profileName = v;
        previousName = profile(old)?.version === profile(v)?.version ? old : "";
        reset();
      }));
    const badge = text("span","Experimental","warn meta");
    badge.title = "Field mapping derived from block size and IFR offset";
    first.append(badge);
  }
  if (tab==="profiles") first.append(button("Profile Library",profileLibrary,"action"));
  $("controls").replaceChildren(first);
  if (bar.childElementCount) $("controls").append(bar);
  $("filters").replaceChildren();
  $("columns").replaceChildren();
  if (tab === "sources") return;
  const input = text("input");
  input.type = "search"; input.id = "query"; input.placeholder = "Search …   Ctrl + F"; input.value = search;
  input.setAttribute("aria-label","Search question, help, option, or offset");
  input.oninput = () => {search = input.value;refresh();};
  const choices = tab === "browse" ? ["Statically Hidden","SuppressIf","GrayOutIf","DisableIf","With default","Without default"] :
    tab === "profiles" ? (previousName ? ["Comparable","Changed","Same","One-sided","Review","Same raw value"] : ["Review"]) : ["Changes","No Pure ID Swaps","ID Swaps Only","Changed","Defaults","Options","Conditions","Help text","Here only","Previous only","Ambiguous","Same"];
  $("filters").append(input);
  if (choices.length) $("filters").append(select("Filter",[["","All"],...choices.filter(c=>expert || c!=="Same raw value").map(c=>[c,tab==="profiles"?c+" · "+count(entries.filter(i=>profileMatch(i,c)).length):c])],filter,v=>{filter=v;refresh();}));
  if (tab==="profiles" && previousName) {
    const changed=entries.filter(item=>item.state==="Changed").length;
    const toggle=button(count(changed)+" changed",()=>{
      filter=filter==="Changed"?"":"Changed";
      scope=[];search="";controls();refresh();
    },"action");
    toggle.title="Show or hide changes in all menus";
    toggle.setAttribute("aria-pressed",String(filter==="Changed"));
    $("filters").append(toggle);
  }
  $("columns").append(text("span","Setting"));
  if (tab==="profiles") {
    for (const name of [previousName,profileName].filter(Boolean)) {
      const col=text("span",profileLabel(profile(name)));
      col.title=name;
      $("columns").append(col);
    }
  } else $("columns").append(text("span",tab==="browse"?"IFR Default":"Finding"));
}
function profileMatch(item,key) {
  if(key==="Comparable") return item.comparable;
  if(key==="Same raw value") return item.rawEqual;
  if(key==="Review") return item.issue;
  return key===item.state;
}
function matches(item) {
  if (moduleIndex !== null && item.mi !== moduleIndex) return false;
  if (formId !== null && item.q.form !== formId) return false;
  if (search && !item.haystack.includes(search.trim().toLowerCase())) return false;
  if (!filter) return true;
  if (tab==="profiles") return profileMatch(item,filter);
  if (tab === "browse") {
    if (filter === "Statically Hidden") return suppressed(item.q);
    if (filter.endsWith("Default")) return (standard(item.q) !== "—") === (filter === "With default");
    return item.q.conditions.some(c => c.startsWith(filter));
  }
  if (filter === "Changes" || filter === "No Pure ID Swaps" || filter === "ID Swaps Only") {
    const idsOnly=item.state==="Changed" && onlyIds(item.changes);
    if (filter==="ID Swaps Only") return idsOnly;
    if (filter==="No Pure ID Swaps" && idsOnly) return false;
    return ["Changed","Here only","Previous only"].includes(item.state);
  }
  if (item.changes?.includes(filter)) return true;
  return filter === item.state;
}

function comparisonEmpty(reason) {
  const box=empty(reason);
  const local=entries.filter(item=>scope.every((name,n)=>item.parts[n]===name));
  const place=scope.join(" › ");
  if (scope.length) {
    box.textContent=local.length ? "No results for the current search or filter." :
      tab==="profiles" ? "No values from the selected profiles are assigned to this menu." :
      "No comparable firmware questions are assigned to this menu.";
    box.prepend(text("h2",place));
  }
  const bar=text("div",undefined,"toolbar");
  if (local.length) bar.append(button("All "+count(local.length)+" show",()=>{
    search=filter="";controls();refresh();
  },"action"));
  if (scope.length) bar.append(button("All menus",()=>{scope=[];refresh();},"action"));
  if (tab==="profiles" && !profile(profileName)) bar.append(button("Import Files …",openSettings,"action"));
  if (scope.length===1) {
    const v=tab==="profiles"?profile(profileName)?.version:version;
    const fw=db.firmware.find(f=>f.version===v);
    const id=fw && db.menus[v].tabs.find(([name])=>name===scope[0])?.[1];
    if (id!=null) bar.append(button("Open in BIOS",()=>{
      version=v;menu=indexedMenu(fw);trail=rootRoute(id);showIfr=false;routeNotice="";
      if (tab==="profiles") rememberProfile(profileName);else restoreProfile();
      tab="bios";reset();
    },"action"));
  }
  box.append(bar);
  return box;
}

function refresh() {
  if (tab === "bios") return refreshMenu();
  $("settingPath").replaceChildren();
  const results=entries.filter(matches);
  visible = scope.length ? results.filter(item=>scope.every((name,n)=>item.parts[n]===name)) : results;
  if (comparing()) comparisonTree(results);
  $("counts").textContent = count(visible.length) + " of " + count(entries.length) + " Questions";
  const rows = $("rows");
  rows.replaceChildren();
  rows.scrollTop = 0;
  selected = undefined;
  current = undefined;
  if (formId !== null) {
    const fw = firmware();
    const m = fw?.modules[moduleIndex], pages = db.menus[fw?.version]?.pages || [];
    const forms = pages.filter(p=>p.module===moduleIndex && m.forms[p.form].id===formId);
    if (forms.length===1) for (const row of forms[0].rows) {
      if (row.link==null || row.target==null) continue;
      const {name,target} = m.forms[forms[0].form].links[row.link];
      const mi = pages[row.target].module;
      const suffix = mi===moduleIndex ? "" : " · " + shortLabel(fw.modules[mi]);
      rows.append(button("↳  " + (name || hex(target)) + suffix,()=>chooseModule(mi,target),"node"));
    }
  }
  if (!visible.length) {
    let reason = "No matching questions.";
    if (tab === "profiles" && !entries.length) reason="No matching profile. Check the sources.";
    else if (filter === "Changed" && tab === "profiles" && !search && !scope.length) {
      reason = entries.some(i=>i.issue) ? "No changes in comparable values. Unclear raw values are under ’Review’." :
        entries.some(i=>i.state==="One-sided") ? "No differences in values assigned on both sides. Check the ’One-Sided’ filter." :
        profile(profileName)?.digest === profile(previousName)?.digest ?
        "The files are byte-identical." : "The files differ outside the assigned fields.";
    }
    rows.append(comparing()?comparisonEmpty(reason):empty(reason));
    $("inspector").replaceChildren();
    if (tab === "profiles" && expert) profileInfo();
    return;
  }
  appendRows();
  activate(0);
}
function appendRows() {
  const rows = $("rows");
  const start = rows.querySelectorAll(".row").length;
  const fragment = document.createDocumentFragment();
  for (let i=start;i<Math.min(start+120,visible.length);i++) {
    const item = visible[i], q = item.q;
    if (tab === "bios") {
      fragment.append(menuRow(item,i));
      continue;
    }
    const row = button("",()=>activate(i),"row");
    row.dataset.index = i;
    const left = text("span");
    left.append(text("strong",label(q)));
    if (expert && q.conditions.length) {
      const marker=text("span",suppressed(q)?"◆":"◇","marker");
      marker.title=suppressed(q)?"Statically Hidden":"Conditional Display";
      left.append(marker);
    }
    left.append(text("span",item.path,"meta"));
    const values=tab==="profiles" ? (previousName?[item.other,item.sample]:[item.sample])
      .map(v=>sampleLabel(q,v)) : [tab==="browse"?standard(q):item.state];
    const cls = item.state === "Changed" || item.state === "Here only" ? "hi" :
      ["Ambiguous","One-sided","Review"].includes(item.state) ? "warn" : item.state === "Previous only" ? "removed" : "";
    row.append(left,...values.map(v=>text("span",v,cls)));
    row.title = [label(q),item.path,values.join(" → ")].join("\n");
    fragment.append(row);
  }
  rows.append(fragment);
}
$("rows").onscroll = e => {
  const r=e.currentTarget;
  if (tab !== "sources" && r.scrollTop + r.clientHeight > r.scrollHeight - 320) appendRows();
};
function showPath(item) {
  const box=$("settingPath");
  box.replaceChildren();
  if (tab==="bios" && !listing()) {
    for(const node of $("tree").querySelectorAll(".leaf")) {
      const current=Number(node.dataset.leaf)===item.index;
      node.setAttribute("aria-current",String(current));
      if(current && (item.index>0 || trail.length>1)) node.scrollIntoView({block:"nearest"});
    }
  }
  if(tab!=="bios" && !comparing()) return;
  const path=tab==="bios" && !listing() ? routeName(menu.pages,trail) : item.path;
  const name=tab==="bios"?item.name:item.bio?.name || label(item.q);
  box.append(text("span",path+"  ›  "),text("strong",name));
  box.title=path+" › "+name;
  box.scrollTop=box.scrollHeight;
}
function activate(index) {
  const item = visible[index];
  if (!item) return;
  current = index;
  showPath(item);
  selected?.setAttribute("aria-selected","false");
  selected = $("rows").querySelector('[data-index="'+index+'"]');
  selected?.setAttribute("aria-selected","true");
  const detail = $("inspector");
  detail.scrollTop = 0;
  if (tab === "bios") return menuDetail(item);
  detail.replaceChildren(text("small",expert || tab==="browse" ? item.q.kind+"  ·  "+hex(item.q.id) : item.state),text("h2",label(item.q)),note(item.path));
  if (item.bio) {
    detail.append(button("Open in BIOS "+item.fw.version+"  ›",()=>jumpToSetting(item),"node hi"));
    if (assumedEntry(item.bio.page.route,indexedMenu(item.fw)))
      detail.append(note("Entry via AMD Overclocking assumed."));
  }
  if (item.sample || item.other) {
    const vals=group(detail,"Profile · experimental");
    for (const [source,v] of [["Before",item.other],["Export",item.sample]]) {
      if(source==="Before" && !previousName) continue;
      vals.append(pair(source,sampleLabel(item.q,v,true),v?.issue?"warn":"hi"));
      if(v?.issue) vals.append(text("p",source+" · "+v.issue+" · no plan value","warn"));
      if(expert && v?.address!=null) vals.append(pair("File Offset",hex(v.address),"mono"));
      if(v?.checked!=null && item.bio && item.q.name && db.plans[item.fw.archive]) {
        vals.append(button("Use "+source.toLowerCase()+" value in Custom  ›",()=>{
          jumpToSetting(item);
          editValue(item.bio,false,v.checked);
        },"node hi"));
      }
    }
    if(expert && item.sample?.value!=null && item.other?.value!=null)
      vals.append(note((item.rawEqual?"Same raw value":"Raw Different")+" · "+(item.comparable?"comparable":"Not comparable")));
    if (item.state==="One-sided") vals.append(note("Assigned in only one export. Comparison is not possible."));
    const block=profile(profileName).blocks.find(b=>b.candidate===item.store?.name);
    if (expert && block?.scores.length > 1) {
      vals.append(note("Hypothesis · compatible selection fields per memory"));
      for (const s of block.scores) vals.append(pair(s.store,s.matched+" / "+s.checked));
    }
  }
  if (item.prev) {
    const changes=group(detail,before+" → "+version,note(item.changes.join(" · ") || "Compared fields identical"),
      pair("IFR Default",standard(item.prev.q)+" → "+standard(item.q)));
    if (item.prev.path!==item.path) changes.append(note("Before · "+item.prev.path));
    if (item.prev.bio) changes.append(button("Open in BIOS "+before+"  ›",()=>jumpToSetting(item.prev),"node"));
  }
  if (expert || tab==="browse") {
    detailFields(item);
    if (item.prev) detailFields(item.prev);
    if (tab === "profiles") profileInfo();
  } else if (item.bio) guidance(detail,item.bio);
}
function openExplorer(fw, q) {
  if(!expert) $("expert").click();
  version=fw.version;tab="browse";reset();
  const i=visible.findIndex(e=>e.q===q);
  if (i<0) return;
  while ($("rows").querySelectorAll(".row").length<=i) appendRows();
  activate(i);selected.scrollIntoView({block:"center"});
}
function conditionText(condition,m) {
  const parsed=/^(SuppressIf|GrayOutIf|DisableIf) +Q([0-9A-F]{4})(?:=(\d+)|∈\{(\d+)\})( NOT)?$/.exec(condition);
  if (!parsed) return;
  const [,kind,id,a,b,negate]=parsed;
  const qs=m.questions.filter(q=>q.id===parseInt(id,16));
  const q=qs.length===1 ? qs[0] : null;
  const name=q?.name || "Q"+id;
  const value=q ? optionValue(q,a||b) : a||b;
  const action={SuppressIf:"Hide",GrayOutIf:"Gray Out",DisableIf:"Disable"}[kind];
  return action+", if "+name+(negate?" ≠ ":" = ")+value;
}
function ruleList(parent,conditions,m,fw) {
  const ids=new Set();
  for (const condition of conditions) {
    const simple=conditionText(condition,m);
    if (simple) parent.append(note(simple));
    parent.append(text("code",condition));
    for (const match of condition.matchAll(/Q([0-9A-F]{4})/g)) ids.add(parseInt(match[1],16));
  }
  for (const id of ids) {
    const links=m.questions.filter(other=>other.id===id);
    if (links.length!==1) continue;
    const q=links[0];
    const title=q.name || m.stores.find(s=>s.id===q.store)?.name || "Unnamed Question";
    parent.append(button(hex(id)+"  "+title,()=>openExplorer(fw,q),"node"));
  }
}
function directConditions(panel,{m,fw},entry) {
  const rules=group(panel,"Direct Conditions · IFR",note(suppressed(entry) ?
    "At least one direct SuppressIf condition is constantly true." :
    "Postfix order. System state is unknown."));
  ruleList(rules,entry.conditions,m,fw);
}
function detailFields(item,panel=$("inspector")) {
  const {q,m,store,fw} = item;
  const basic=group(panel,"BIOS "+fw.version+" · Firmware");
  if (q.help && tab!=="bios") basic.append(text("p",q.help));
  basic.append(pair("Standard",standard(q),"hi"));
  for (const [id,value] of q.defaults) if (id!==0) basic.append(pair(id===1?"Manufacturing":"Class "+hex(id),optionValue(q,value)));
  if (q.kind==="Numeric" && q.range.length) basic.append(pair("Raw Range",q.range[0]+" – "+q.range[1]),pair("Step",q.range[2]));
  if (q.flags&4) basic.append(note("The firmware may invoke a callback at runtime."));
  if (q.options.length) {
    const opts=group(panel,"Selection Values");
    for (const o of q.options) {
      opts.append(pair(o.value,o.name || "—",o.flags&16 ? "hi" : ""));
      for (const c of o.conditions) opts.append(text("code",c));
    }
  }
  if (q.conditions.length) directConditions(panel,item,q);
  const origin=group(panel,"Location",pair("Form",hex(q.form)),pair("Memory",store?.name || hex(q.store)),
    pair("VarStore ID",hex(q.store)),pair(store?"Offset":"VarStoreInfo",hex(q.offset)),
    pair("ROM · LZMA",hex(m.section)),pair("IFR · Unpacked",hex(q.source)),pair("String Package",hex(m.strings)),
    note("FormSet GUID"),text("code",m.guid));
  if (store) origin.append(note("VarStore GUID"),text("code",store.guid));
  origin.append(note("Question Opcode"),text("code",q.raw));
}

const profileTitle=p=>p?.details.alias || p?.name;
function profileLabel(p) {
  const title=profileTitle(p);
  if (!p || !p.details.alias) return title;
  return db.profiles.some(other=>other!==p && profileTitle(other).toLowerCase()===title.toLowerCase())
    ? title+" · "+p.name : title;
}
function profileLibrary() {
  const {actions,open,error}=beginDialog("Profile Library","Personal · "+db.profiles.length+" Exports");
  const layout=text("div",undefined,"profileLibrary");
  const nav=text("div",undefined,"libraryNav"),list=text("div",undefined,"libraryList");
  const search=text("input");
  search.spellcheck=false;
  search.type="search";search.placeholder="Name, BIOS, or note …";
  search.setAttribute("aria-label","Browse profiles");
  nav.append(search,list);
  const panel=text("div",undefined,"libraryInfo");
  const alias=text("input"),notes=text("textarea");
  alias.id="profileAlias";alias.maxLength=60;
  notes.id="profileNotes";notes.maxLength=2000;notes.rows=4;
  notes.placeholder="Purpose, tests, notes …";
  const title=text("label","Display Name");title.htmlFor=alias.id;
  const caption=text("label","Personal Note");caption.htmlFor=notes.id;
  const origin=text("div",undefined,"libraryOrigin");
  const comparison=button("Compare",()=>{
    const old=profile(profileName);
    previousName=old && old!==active && old.version===active.version?old.name:
      db.profiles.find(p=>p.version===active.version && p.digest!==active.digest)?.name ||
      db.profiles.find(p=>p.version===active.version && p!==active)?.name || "";
    profileName=active.name;
    editor.close();tab="profiles";reset();
  },"action");
  const use=button("Open as Configured",()=>{
    editor.close();
    version=active.version;
    const next=indexedMenu(firmware());
    if (menu!==next || tab!=="bios") {
      menu=next;trail=rootRoute(menu.tabs.find(([,id])=>id!=null)?.[1]);
      showIfr=false;routeNotice="";tab="bios";
      rememberProfile(active.name);reset();
    } else selectProfile(active.name);
  },"action");
  const links=text("div",undefined,"toolbar");
  links.append(use,comparison);
  panel.append(origin,title,alias,caption,notes,links);
  layout.append(nav,panel);
  const hint=text("span","","meta");
  const cancel=button("Close",()=>{if(dirty()) choose(active);else editor.close();},"action");
  const save=button("Save",()=>{
    const details={alias:alias.value.trim(),note:notes.value};
    const {name,digest,imported}=active;
    busy=true;update();
    layout.onresult=msg=>{
      busy=false;
      if (msg.detailsError) {update();error.textContent=msg.detailsError;return;}
      active.details=details;
      if (tab==="bios") showBoard(visible[current]);else render();
      choose(active);
      hint.textContent="Saved locally";
    };
    send("details:"+JSON.stringify({name,digest,imported,details}));
  },"action primary");
  const add=button("Import …",()=>{editor.close();openSettings();},"action");
  actions.append(hint,add,cancel,save);
  editor.append(layout);
  let active,busy=false;
  const dirty=()=>!!active && (alias.value!==active.details.alias || notes.value!==active.details.note);
  function update() {
    const changed=dirty();
    error.textContent="";
    hint.textContent=changed?"Unsaved input":"";
    cancel.textContent=changed?"Discard":"Close";
    save.disabled=busy || !changed;
    cancel.disabled=alias.disabled=notes.disabled=busy;
    editor.querySelector(".close").disabled=busy || changed;
    nav.inert=add.disabled=use.disabled=comparison.disabled=busy || changed;
    nav.classList.toggle("locked",busy || changed);
    comparison.disabled ||= !db.profiles.some(p=>p!==active && p.version===active.version);
  }
  function showList() {
    list.replaceChildren();
    const matches=[];
    for(const f of db.firmware) {
      const group=db.profiles.filter(p=>p.version===f.version &&
        [p.name,p.details.alias,p.version,p.details.note].join(" ").toLowerCase().includes(search.value.trim().toLowerCase()));
      if(!group.length) continue;
      matches.push(...group);
      list.append(text("small","BIOS "+f.version+" · "+group.length));
      for(const p of group) {
        const b=button("",()=>choose(p),"libraryItem");
        b.setAttribute("aria-current",String(p===active));
        b.append(text("strong",profileTitle(p)),text("span",p.details.alias?p.name:
          (p.imported?"Import":"Original")+" · "+count(p.values.length)+" Mappings","meta"));
        list.append(b);
      }
    }
    if(!list.childElementCount) list.append(note("No matching profiles."));
    return matches;
  }
  function choose(p) {
    active=p;
    origin.replaceChildren(text("strong",p.name),text("span","BIOS "+p.version+" · "+(p.imported?"Import":"Original")+" · "+count(p.values.length)+" Mappings","meta"));
    const copies=db.profiles.filter(o=>o!==p && o.digest===p.digest);
    if(copies.length) {
      const same=text("span","Byte-identical to "+copies.length+(copies.length===1?" another profile":" other profiles"),"meta");
      same.title=copies.map(o=>o.name).join("\n");origin.append(same);
    }
    alias.value=p.details.alias;alias.placeholder=p.name;notes.value=p.details.note;
    if (!showList().includes(p)) {
      search.value="";
      showList();
    }
    panel.hidden=save.hidden=false;
    update();
    list.querySelector('[aria-current=true]')?.scrollIntoView({block:"nearest"});
  }
  layout.keepDraft=()=>busy || dirty();
  layout.rebind=()=>{
    const replacement=profile(active.name);
    if (!replacement || replacement.digest!==active.digest || replacement.imported!==active.imported ||
        replacement.details.alias!==active.details.alias || replacement.details.note!==active.details.note) {
      save.disabled=true;
      save.onclick=null;
      alias.readOnly=notes.readOnly=true;
      error.textContent="Profile changed. Please copy the draft before closing.";
      cancel.textContent="Close";
      cancel.onclick=()=>editor.close();
      editor.querySelector(".close").disabled=false;
      events.abort();
    } else active=replacement;
  };
  search.oninput=()=>{
    const matches=showList();
    panel.hidden=save.hidden=!matches.length;
    if (matches.length && !matches.includes(active)) choose(matches[0]);
  };
  alias.oninput=notes.oninput=update;
  const events=new AbortController();
  editor.addEventListener("close",()=>events.abort(),{once:true});
  editor.addEventListener("cancel",e=>{
    if (busy || dirty()) {e.preventDefault();if(!busy) choose(active);}
  },{signal:events.signal});
  if(db.profiles.length) choose((tab==="bios"?snapshot:profile(profileName)) || db.profiles.find(p=>p.version===version) || db.profiles[0]);
  else {
    layout.replaceChildren(note("Import an A25 export to manage it here."));
    save.hidden=true;
  }
  open(db.profiles.length?search:add);
}

function profileInfo(){
  const p=profile(profileName);
  if (!p) return;
  const panel=$("inspector");
  const part=group(panel,p.name,note("A25 · "+p.tag+" · Layout matching BIOS "+p.version),
    note("The mapping uses block length and IFR offset. Inactive variants may also contain raw values. The export is a snapshot."),
    text("code",p.digest));
  for (const b of p.blocks) {
    if (!b.size) continue;
    part.append(pair(hex(b.start),b.size+" B · "+(b.candidate || "unknown")));
    for (const s of b.scores) part.append(pair(s.store,s.matched+" / "+s.checked,s.store===b.candidate?"hi":"warn"));
  }
}
function sources(){
  const rows=$("rows"),panel=$("inspector"),fw=firmware();
  rows.replaceChildren();panel.replaceChildren();
  rows.scrollTop=panel.scrollTop=0;
  const action=button("Download verified archives",()=>{action.disabled=true;send("update");},"action");
  const box=text("input");box.type="checkbox";box.checked=automatic;
  box.onchange=()=>{box.disabled=true;send(box.checked?"auto-on":"auto-off");};
  const check=text("label",undefined,"check");check.append(box,"Check for new versions on startup");
  const controls=group(rows,"Local database",button("Import BIOS or profile …",openSettings,"action"),action,check,
    note("Fetching from ASRock over HTTPS. New stable versions are analyzed locally after SHA-256 verification. Profiles remain on this PC."));
  if (message) controls.append(text("p",message,/failed|unavailable|suspended|newer than/i.test(message)?"warn":"hi"));
  if (db.warnings.length) group(rows,"Notes",...db.warnings.map(w=>text("p",w,"warn")));
  if (fw) {
    group(rows,"BIOS "+fw.version,pair("FormSets",fw.modules.length),
      pair("Forms",count(fw.modules.reduce((n,m)=>n+m.forms.length,0))),
      pair("Questions",count(fw.modules.reduce((n,m)=>n+m.questions.length,0))),
      note("SHA-256 · ZIP"),text("code",fw.archive),note("SHA-256 · ROM"),text("code",fw.rom));
    const modules=group(rows,"FormSets · Locations in the extracted section");
    for(const m of fw.modules) modules.append(pair(hex(m.package),moduleLabel(m)));
  }
  panel.append(text("small","Windows · local"),text("h2",device.board || "Board unknown"),note(device.cpu || "CPU unknown"),pair("BIOS",device.version || "—"));
  group(panel,"Analysis",note("◇ marks conditional entries, ◆ a constant exclusion. Empty defaults appear as —. Runtime values and active CPU variant remain open."),
    note("The version comparison matches unique titles within the same form group, menu label, storage detection, and question type. Renames or moves may appear as one-sided matches."));
  const files=group(panel,"Profiles · "+db.profiles.length,note("The Workbench checks the profile folder every five seconds for changes. Identical checksums indicate identical content."));
  for (const p of db.profiles) files.append(text("p",p.name+(p.imported?" · Import":"")),text("code",p.digest));
  $("counts").textContent=db.firmware.length+" Versions";
}
function updateStatus(){
  $("status").textContent=db.warnings.length && expert ? db.warnings.length+" Notes · Open sources" : message || "Local database";
}
function render(){
  if(!db) return;
  closeQuick();
  syncSettings();
  for (const b of $("tabs").children) b.setAttribute("aria-current",String(b.dataset.tab===tab));
  $("device").textContent=device.board==="X870E Nova WiFi" && device.version ? "Windows reports BIOS "+device.version : "Firmware library";
  updateStatus();
  closePanels();
  $("workspace").classList.toggle("bios",tab==="bios" || comparing());
  $("workspace").classList.toggle("work",tab==="bios");
  $("workspace").classList.toggle("profiles",tab==="profiles");
  $("workspace").classList.toggle("paired",tab==="profiles" && !!previousName);
  $("settingPath").replaceChildren();
  $("find").replaceChildren();
  $("setup").replaceChildren();
  $("openRail").hidden=$("setup").hidden=tab!=="bios";
  $("boardtabs").hidden=tab!=="bios" && !comparing();
  if (tab==="bios") return showBoard();
  if(tab==="diff" && !db.firmware.some(f=>f.version===before)) before=db.firmware.find(f=>f.version!==version)?.version || version;
  entries=tab==="profiles"?profileRows():tab==="diff"?compare():tab==="browse"?flatten(firmware()):[];
  if (comparing()) for (const item of entries) {
    locateQuestion(item);
    if (item.prev) locateQuestion(item.prev);
  }
  if (tab==="profiles" && entries.length) {
    const pages=new Map(indexedMenu(entries[0].fw).orderedPages.map((p,i)=>[p,i]));
    const rank=i=>pages.get(i.bio?.page)??pages.size;
    entries.sort((a,b)=>rank(a)-rank(b) || (a.bio?.page===b.bio?.page ? (a.bio?.index??0)-(b.bio?.index??0) : 0));
  }
  controls();
  if (!comparing()) tree();
  if(tab==="sources") sources();else refresh();
}
function closePanels() {
  $("workspace").classList.remove("withDetails","withRail");
  $("shade").hidden=true;
}
function showPanel(side) {
  closePanels();
  $("workspace").classList.add(side);
  $("shade").hidden=false;
}
$("openRail").onclick=()=>showPanel("withRail");
$("shade").onclick=closePanels;
let importing=false,checking=false,backingUp=false,availability="";
function syncRelease(){
  const check=$("releaseCheck");
  if(!check) return;
  check.disabled=checking || importing || backingUp;
  check.textContent=checking?"Checking…":"Check for updates";
  $("releaseState").classList.toggle("warn",!checking && availability.startsWith("Live check unavailable"));
  $("releaseState").textContent=checking?"Contacting ASRock…":availability || "Check for a newer stable BIOS";
}
function checkRelease(){
  if(checking || importing || backingUp)return;
  checking=true;
  availability="Checking ASRock…";
  syncSettings();
  send("check");
}
function syncSettings(){
  $("settings").disabled=!db;
  document.body.classList.toggle("expertMode",expert);
  $("basic").setAttribute("aria-pressed",String(!expert));
  for(const name of ["sources","browse","diff"]) $("tabs").querySelector('[data-tab="'+name+'"]').hidden=!expert && (name!=="sources" || !!db?.firmware.length);
  $("expert").setAttribute("aria-pressed",String(expert));
  $("tabs").querySelector('[data-tab="browse"]').hidden=!expert;
  $("prefExpert").checked=expert;
  $("prefTheme").value=$("theme").value;
  $("prefAuto").checked=automatic;
  $("portable").disabled=$("prefAuto").disabled=$("checkNow").disabled=checking || importing || backingUp;
  $("planImport").disabled=$("biosImport").disabled=$("profileImport").disabled=$("catalog").disabled=importing || checking || backingUp;
  $("updateResult").textContent=availability || message;
  $("updateResult").classList.toggle("warn",availability.startsWith("Live check unavailable"));
  syncRelease();
}
let hardware={goal:"balanced",modules:"",ram:"",gpu:"",cooling:"",compact:false};
const systemFields=["goal","modules","ram","cooling","gpu"];
$("saveSystem").onclick=()=>{
  const data={...hardware};
  for(const key of systemFields) data[key]=$(key).value.trim();
  saveHardware(data,"systemResult");
};
$("compact").onchange=()=>saveHardware({...hardware,compact:$("compact").checked},"compactResult");
let savingSystem;
function saveHardware(data,id){
  savingSystem=id;
  $("compact").disabled=$("saveSystem").disabled=true;
  $(id).textContent="Saving …";
  send("hardware:"+JSON.stringify(data));
};
function openSettings(){
  $("compact").checked=hardware.compact;
  $("compactResult").textContent="";
  $("detected").textContent="Windows · "+[device.board,device.cpu,device.version].filter(Boolean).join(" · ");
  $("systemResult").textContent="";
  for(const key of systemFields) $(key).value=hardware[key];
  syncSettings();
  $("preferences").showModal();
}
function saveAppearance(){
  syncSettings();
  if (db) send("appearance:"+$("theme").value+":"+(expert?"expert":"standard"));
}
function startImport(command){
  importing=true;
  $("importResult").replaceChildren(text("span","Select file · Verification runs after selection …"));
  syncSettings();
  send(command);
}
function importResult(msg){
  importing=false;
  syncSettings();
  const result=$("importResult");
  result.replaceChildren();
  if(msg.importCancelled) return;
  if(msg.importError) {
    result.append(text("span",msg.importError,"warn"));
    return;
  }
  const {name,version:v,plan}=msg.imported;
  const fw=db.firmware.find(f=>f.version===v);
  const p=name && profile(name);
  if (!fw || (name && !p)) {
    result.append(text("span","File copied but not loaded. Please check the notes under Sources.","warn"));
    return;
  }
  result.append(text("strong",plan?plan+" · BIOS "+v+" activated as new Plan":(p?p.name+" · ":"")+"BIOS "+v+" importiert","hi"),
    button(plan?"Review plan":p?"Open as Configured":"Open BIOS",()=>{
      $("preferences").close();
      version=v;menu=indexedMenu(fw);
      if (p) rememberProfile(p.name);else restoreProfile();
      trail=rootRoute(menu.tabs.find(([,id])=>id!=null)?.[1]);
      showIfr=false;routeNotice="";tab="bios";reset();
      if(plan) reviewPlan();
    },"action"));
}
$("settings").append(icon("gear"));
$("settings").onclick=openSettings;
$("portable").onclick=()=>{
  backingUp=true;
  $("portableResult").textContent="Local backup in progress. Please keep open until confirmed.";
  syncSettings();send("portable");
};
$("prefClose").onclick=()=>$("preferences").close();
$("preferences").onclose=()=>{$("catalog").checked=false;};
$("planImport").prepend(icon("plan"));
$("planImport").onclick=()=>startImport("import-plan");
$("biosImport").prepend(icon("chip"));
$("profileImport").prepend(icon("folder"));
$("biosImport").onclick=()=>startImport($("catalog").checked?"import-online":"import-bios");
$("profileImport").onclick=()=>startImport("import-profile");
for (const option of $("theme").options) $("prefTheme").add(option.cloneNode(true));
$("prefTheme").onchange=()=>{$("theme").value=$("prefTheme").value;$("theme").onchange();};
$("prefExpert").onchange=()=>setMode($("prefExpert").checked);
$("prefAuto").onchange=()=>{$("prefAuto").disabled=true;send($("prefAuto").checked?"auto-on":"auto-off");};
$("checkNow").onclick=checkRelease;
$("basic").onclick=()=>{if(expert)setMode(false);};
$("expert").onclick=()=>setMode(true);
function setMode(mode){
  expert=mode;
  saveAppearance();
  if (!db) return;
  if(!expert && db.firmware.length){showIfr=false;variant="";tab="bios";trail=rootRoute(menu?.tabs.find(([,id])=>id!=null)?.[1]);routeNotice="";reset();return;}
  if (tab==="bios") {
    if (!expert && expertFilters.includes(filter)) filter="";
    if (!expert && !listing() && menuPage()?.normal.includes(visible[current])) showIfr=false;
    showBoard(visible[current]);
  } else render();
};
$("tabs").onclick=e=>{
  if (!e.target.dataset.tab || !db) return;
  if (tab==="bios" && e.target.dataset.tab==="profiles" && snapshot && snapshot.name!==profileName) {
    const candidates=db.profiles.filter(p=>p.version===snapshot.version && p.digest!==snapshot.digest);
    previousName=(candidates.find(p=>p.name===profileName) || candidates.at(-1))?.name || "";
    profileName=snapshot.name;
  }
  tab=e.target.dataset.tab;
  if (tab==="diff" && before===version) before=db.firmware.find(f=>f.version!==version)?.version;
  reset();
};
$("status").onclick=()=>{if(db){if(!expert)return openSettings();tab="sources";reset();}};
$("theme").onchange=()=>{document.documentElement.dataset.theme=$("theme").value;saveAppearance();};
document.onkeydown=e=>{
  if ($("viewer").open || editor.open || $("preferences").open) return;
  if(e.key==="F1"){
    e.preventDefault();
    const {actions,open}=beginDialog("Keyboard help","BIOS Workbench");
    for(const [keys,action] of [["Ctrl + F","Search"],["↑ / ↓","Switch row"],["Enter","Open marked BIOS row"],["F2","Edit Custom"],["Ctrl + Z / Y","Undo / redo change"],["Ctrl + Enter","Review plan"],["Esc","Cancel editing or go back"]])
      editor.append(pair(keys,action));
    editor.append(note("Plan commands apply in the BIOS view outside input fields."));
    const done=button("Close",()=>editor.close(),"action primary");
    actions.append(done);open(done);return;
  }
  if(tab==="bios" && e.ctrlKey && e.key==="Enter" && !quickEdit && !e.target.matches("input,select")){
    e.preventDefault();reviewPlan();return;
  }
  if(e.key==="Escape" && !$("shade").hidden) {closePanels();return;}
  if (e.ctrlKey && e.key.toLowerCase()==="f") {
    closeQuick();closePanels();e.preventDefault();$("query")?.focus();$("query")?.select();
  }
  if (tab==="bios" && menu && menuKey(e)) return;
  if (tab==="sources" || !visible.length || !["ArrowUp","ArrowDown"].includes(e.key) || e.target.matches("input,select")) return;
  e.preventDefault();
  const next=current+(e.key==="ArrowDown"?1:-1);
  if (next>=0 && next<visible.length) {
    if (!$("rows").querySelector('[data-index="'+next+'"]')) appendRows();
    activate(next);selected.focus({preventScroll:true});selected.scrollIntoView({block:"nearest"});
  }
};
window.chrome.webview.addEventListener("message",e=>{
  const msg=e.data;
  if(msg.portable || msg.portableError){
    backingUp=false;syncSettings();
    $("portableResult").textContent=msg.portableError || "Verified and saved · "+msg.portable;
    $("status").textContent=msg.portableError || "Backup created · "+msg.portable;
    return;
  }
  if(msg.hardwareSaved || msg.hardwareError){
    $("compact").disabled=$("saveSystem").disabled=false;
    $(savingSystem).textContent=msg.hardwareError || "Saved";
    if(msg.hardwareSaved){
      hardware=msg.hardwareSaved;
      document.body.classList.toggle("compact",hardware.compact);
      if(savingSystem==="systemResult") render();
    }
    $("compact").checked=hardware.compact;
    return;
  }
  if (msg.detailsSaved || msg.detailsError) {
    editor.querySelector(".profileLibrary")?.onresult?.(msg);
    return;
  }
  if (msg.preview) {
    const check=editor.querySelector(".exportCheck");
    if (editor.open && check?.dataset.request===msg.preview) check.onpreview(msg);
    return;
  }
  if (msg.saved || msg.exported || msg.planError) return editResult(msg);
  if (msg.picture!=null) return receivePicture(msg);
  if(msg.importCancelled || msg.importError) return importResult(msg);
  if(msg.automatic!==undefined) automatic=msg.automatic;
  if(msg.availability){
    checking=false;
    availability=message=msg.availability;
    syncSettings();updateStatus();
    return;
  }
  if(msg.checking) {
    checking=true;
    message="Checking ASRock …";
    syncSettings();
    $("status").textContent=message;
    return;
  }
  if(msg.error || msg.status) {checking=false;availability="";message=msg.error || msg.status;}
  if (msg.data) {
    availability="";
    const first=!db;
    if(first && msg.hardware){
      hardware=msg.hardware;
      document.body.classList.toggle("compact",hardware.compact);
    }
    if (first && msg.appearance) {
      const [theme,mode]=msg.appearance.split(":");
      document.documentElement.dataset.theme=$("theme").value=theme;
      expert=mode==="expert";
    }
    const library=editor.open && editor.querySelector(".profileLibrary");
    const preserve=library && library.keepDraft();
    if (editor.open && !preserve) {
      editor.close();
      message="Data reloaded · open draft discarded";
    }
    db=msg.data;device=msg.device;
    if (preserve) library.rebind();
    if(msg.imported) importResult(msg);
    if ($("viewer").open && !db.menus[version]?.files.length) $("viewer").close();
    if (!firmware()) {
      const local=device.board==="X870E Nova WiFi" && db.firmware.find(f=>f.version===device.version);
      version=local?.version || db.firmware[0]?.version;
    }
    if (!profile(profileName)) {
      const latest=db.profiles.filter(p=>p.version===version);
      const active=latest.at(-1) || db.profiles.at(-1);
      profileName=active?.name;
      previousName=latest.findLast(p=>p.digest!==active.digest)?.name || "";
    }
    if (!profile(previousName) || profile(previousName).version!==profile(profileName)?.version) previousName="";
    if (!db.firmware.length) tab="sources";else if(!expert && tab==="sources")tab="bios";
    $("loading").hidden=true;$("workspace").hidden=false;
    if (!first && tab==="profiles" && !previousName) filter="";
  }
  render();
});
