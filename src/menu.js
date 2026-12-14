"use strict";

// Each step stores its page and the exact row used on the previous page.
const rootRoute = id => id==null ? [] : [{id}];
const extendRoute = (route,item) => [...route,{id:item.row.target,via:item.index}];
const routeLinks = (route,board=menu) => route.slice(1).map((step,n)=>board.pages[route[n].id].items[step.via]);
function routeParts(pages,route) {
  return route.map(({id},n)=>{
    const {m,title,variantSuffix}=pages[id];
    return title+((!n || pages[route[n-1].id].m!==m)?variantSuffix:"");
  });
}
const routeName = (pages,route) => routeParts(pages,route).join("  ›  ");
const pathTo = page => page.route || page.localRoute || rootRoute(page.id);
const menuCache = new WeakMap();
function indexedMenu(fw) {
  if (!menuCache.has(fw)) menuCache.set(fw,buildMenu(fw,db.menus[fw.version]));
  return menuCache.get(fw);
}
function buildMenu(fw, board) {
  const pages = board.pages.map((p,id) => {
    const m = fw.modules[p.module], form = m.forms[p.form];
    const page = {id,m,form,images:p.images,title:p.title,variantSuffix:p.variant_suffix,category:p.category,
      route:p.route.length?p.route:undefined,localRoute:p.local_route.length?p.local_route:undefined,parts:p.parts};
    page.items = p.rows.map((row,index) => {
      const q = m.questions[row.question], link = form.links[row.link];
      const store = q && m.stores.find(s=>s.id===q.store);
      const alternatives = (row.candidates || []).flatMap(id=>[
        ...m.questions.filter(other=>other.form===form.id && other.id===id),
        ...form.links.filter(other=>other.id===id)
      ]);
      const names = [...new Set(alternatives.map(a=>a.name).filter(Boolean))];
      const title = row.caption || names.join(" / ") || q?.name || link?.name ||
        (q ? "Question "+hex(q.id) : link ? "Reference "+hex(link.id) : "Unclear mapping");
      const name = withoutRuntimeReading(title);
      const self = link && !link.guid && link.target===form.id;
      const unclear = !!(row.caption || row.candidates || (link?.target!=null && !self && row.target==null));
      return {fw,m,form,store,page,row,index,q,link,name,alternatives,self,unclear};
    });
    page.ifr = page.items.filter(i=>i.q || i.link);
    page.normal = p.images.length ? p.order.map(n=>page.items[n]) : page.ifr;
    for (const item of page.normal) item.normal = true;
    return page;
  });
  const items = [], byQuestion=new Map();
  for (const page of pages) {
    const path=page.parts.join("  ›  ");
    for (const item of page.items) {
      const {name,m,form,q,link,row,store,alternatives} = item;
      item.searchTitle = name.toLowerCase();
      item.path = path;
      if (q) byQuestion.set(q,byQuestion.has(q)?null:item);
      const target=pages[row.target];
      item.haystack = [name,path,path+"  ›  "+name,moduleLabel(m),hex(form.id),store?.name,
        target && hex(target.form.id),target && moduleLabel(target.m),
        ...(row.images || []).map(n=>board.files[n-1]),
        ...[q,link,...alternatives].filter(Boolean).flatMap(a=>[
          hex(a.id),a.help,a.offset==null?"":hex(a.offset),...(a.options || []).map(o=>o.name)
        ])].join(" ").toLowerCase();
      items.push(item);
    }
  }
  return {fw,pages,items,byQuestion,orderedPages:board.ordered.map(id=>pages[id]),tabs:board.tabs,files:board.files};
}

let menu, trail = [], showIfr = false, variant = "", routeNotice = "";
let snapshot, samples = new Map();
const menuPage = () => menu.pages[trail.at(-1)?.id];
const standaloneRoot = () => trail.length===1 && menuPage()?.localRoute?.length===1;
const listing = () => !!(search.trim() || filter);
const assumedEntry = (route,board=menu) => route && routeLinks(route,board).some(i=>i.row.caption);
const routeFor = page => listing() ? pathTo(page) : trail;
const isReturn = item => routeFor(item.page).some(step=>step.id===item.row.target);
const expertFilters=["all","image","only","detached","dim","hidden","variant","unclear"];
const expertFilter=key=>expertFilters.includes(key) || ["pictured","mismatch","deviations","conflicts"].includes(key);
function basicRoute(board,route) {
  if (!board.tabs.some(([,id])=>id===route[0]?.id)) return [];
  const hidden=routeLinks(route,board).findIndex(item=>!item.normal);
  return hidden<0 ? route : route.slice(0,hidden+1);
}
const menuFilters = [
  ["personal","My settings",i=>starred(i) || overridden(i)!=null || reading(i)],
  ["favorites","Favorites",starred],
  ["planned","My changes",i=>overridden(i)!=null],
  ["conflicts","Blocked changes",i=>i.q && overridden(i)!=null && planRules(i,pathTo(i.page)).blocked],
  ["resolved","All planned values",i=>planned(i)!=null],
  ["comparePlans","Compare plans",draftDifference],
  ["pending","Plan ≠ Profile",plannedDifference],
  ["reading","My readings",reading],
  ["advice","Recommendations",guideFor],
  ["deviations","Profile ≠ Default",i=>{
    const v=profileValue(i);
    if(v==null) return false;
    const d=defaultsOf(i.q);
    return d.length===1 && validValue(i.q,d[0]) && d[0]!==v;
  }],
  ["pictured","Image values",i=>i.row.observations],
  ["mismatch","Profile ≠ Image",pictureDifference],
  ["all","All entries",()=>true],
  ["image","With image evidence",i=>i.row.images],
  ["only","Firmware only",i=>!i.row.images],
  ["detached","No menu path",i=>i.q && !i.page.route],
  ["dim","Grayed out",i=>i.row.dimmed],
  ["hidden","Constantly hidden",i=>i.q ? suppressed(i.q) : i.link && suppressed(i.link)],
  ["variant","AMD variants",i=>variants(i.m)],
  ["unclear","Unclear",i=>i.unclear]
];
function openPage(route, item, reopen) {
  if (reopen || listing() || route!==trail || item!==visible[current]) rememberNavigation(reopen);
  trail = route;
  routeNotice = "";
  showIfr = !!(item && !item.page.normal.includes(item));
  search = filter = "";
  showBoard(item);
}
function follow(item) {
  const route = routeFor(item.page);
  const id = item.row.target;
  if (id==null) return;
  const loop = route.findIndex(step=>step.id===id);
  openPage(loop<0 ? extendRoute(route,item) : route.slice(0,loop+1));
}
function goBack() {
  if (listing()) return openPage(trail);
  if (trail.length>1) {
    openPage(trail.slice(0,-1),routeLinks(trail).at(-1));
  } else if (showIfr) openPage(trail);
  else if (standaloneRoot()) openPage(rootRoute(menu.tabs.find(([,id])=>id!=null)?.[1]));
}
function menuKey(e) {
  if (quickEdit) {
    if (e.key==="Escape") {e.preventDefault();closeQuick(true);return true;}
    if (quickEdit.row.contains(e.target)) return true;
  }
  if (e.ctrlKey && !e.altKey && !e.target.matches("input,select") && ["z","y"].includes(e.key.toLowerCase())) {
    e.preventDefault();
    if (!quickEdit) replay(e.key.toLowerCase()==="y" || e.shiftKey?"redo":"undo");
    return true;
  }
  if (e.key==="Escape" && (listing() || showIfr || trail.length>1 || standaloneRoot())) {
    e.preventDefault();
    goBack();
    return true;
  }
  if (e.target.id==="query" && visible.length && (e.key==="ArrowDown" || e.key==="Enter")) {
    e.preventDefault();
    if (e.key==="Enter" && visible[0].row.target!=null) follow(visible[0]);
    else selected.focus();
    return true;
  }
  if (e.target.matches("input,select")) return false;
  if (e.key==="Enter" && e.target===selected && visible[current]) {
    e.preventDefault();selected.querySelector(".entry").click();return true;
  }
  if ((e.key==="ContextMenu" || (e.shiftKey && e.key==="F10")) && editable(visible[current]?.q)){
    e.preventDefault();
    if(!pendingEdit) editValue(visible[current]);
    return true;
  }
  if (e.key==="F2" && ecoRow(visible[current])) {e.preventDefault();editEco(visible[current]);return true;}
  if (e.key==="F2" && editable(visible[current]?.q)) {
    e.preventDefault();selected?.querySelector(".custom")?.click();return true;
  }
  if (e.key==="ArrowLeft") goBack();
  else if (e.key==="ArrowRight" && visible[current]?.row.target!=null) follow(visible[current]);
  else return false;
  e.preventDefault();
  return true;
}
// Re-resolve every step from the new archive. Never copy indices, captions or observations.
function migrateRoute(next) {
  const root = menu?.tabs.find(([,id])=>id===trail[0]?.id)?.[0];
  const id = next.tabs.find(([name])=>name===root)?.[1] ?? next.tabs.find(([,id])=>id!=null)?.[1];
  let route = rootRoute(id);
  if (!menu || !root || id==null || !next.tabs.some(([name,n])=>name===root && n===id)) return route;
  for (const prior of routeLinks(trail)) {
    if (!prior.link?.name) break;
    const old = menu.pages[prior.row.target];
    const matches = next.pages[route.at(-1).id].ifr.filter(item=>{
      const dest = next.pages[item.row.target];
      return dest && item.link?.name===prior.link.name && dest.form.name && dest.form.name===old.form.name &&
        dest.m.guid===old.m.guid && variants(dest.m)===variants(old.m);
    });
    if (matches.length!==1 || route.some(step=>step.id===matches[0].row.target)) break;
    route = extendRoute(route,matches[0]);
  }
  return route;
}

function chooseSnapshot(value) {
  snapshot = db.profiles.find(p=>p.name===value && p.version===version);
  samples=profileIndex(snapshot);
}
const chosenProfiles=new Map();
function rememberProfile(name) {
  chooseSnapshot(name);
  if(snapshot) chosenProfiles.set(menu.fw.archive,[snapshot.name,snapshot.digest]);
  else chosenProfiles.set(menu.fw.archive,[]);
}
function referenceProfile(){
  const ref=book()?.reference;
  return ref && db.profiles.find(p=>p.version===menu.fw.version && p.name===ref.name && p.digest===ref.digest);
}
function restoreProfile() {
  const saved=chosenProfiles.get(menu.fw.archive);
  chooseSnapshot(saved ? db.profiles.find(p=>p.name===saved[0] && p.digest===saved[1])?.name : referenceProfile()?.name);
}
function selectProfile(name) {
  const selected=db.profiles.find(p=>p.name===name && p.version===version);
  if (!book() || (!book().reference && !selected) || (selected && selected===referenceProfile())) {
    rememberProfile(selected?.name);
  } else {
    submitEdit("reference",selected?.name||"",undefined,selected?.digest||"");
  }
  showBoard(visible[current]);
}
function openList(key) {
  filter=key;
  search="";
  showBoard();
}
function menuTree(rail) {
  const page=menuPage();
  if (!page) return;
  const root=menu.pages[trail[0].id];
  const links=routeLinks(trail);
  const title=button("",()=>openPage(rootRoute(root.id)),"node sectionRoot");
  title.append(icon("folder"),text("b",formLabel(root.form)));
  if (!listing() && !links.length) title.classList.add("current");
  title.id="rootPage";
  rail.append(title);
  function children(depth) {
    const route=trail.slice(0,depth+1);
    const parent=menu.pages[trail[depth].id];
    const fields=expert && showIfr && parent===page?parent.ifr:parent.normal;
    for(const entry of fields.includes(links[depth]) || !links[depth] ? fields : parent.ifr) {
      const dest=menu.pages[entry.row.target];
      if (!dest && parent===page && (entry.q || entry.row.observations)) {
        const leaf=button("",()=>openPage(route,entry),"node leaf");
        leaf.dataset.leaf=entry.index;
        leaf.style.setProperty("--depth",Math.min(depth,3));
        leaf.append(text("b",entry.name));
        leaf.title=routeName(menu.pages,route)+" › "+entry.name;
        rail.append(leaf);
      }
      if (!dest || route.some(step=>step.id===dest.id)) continue;
      const branch=links[depth]===entry;
      const label=entry.name+(dest.m!==parent.m && variants(dest.m) && !entry.row.images?" · "+variants(dest.m).slice(8).toUpperCase():"");
      const b=button("",()=>openPage(extendRoute(route,entry)),"node branch");
      b.style.setProperty("--depth",Math.min(depth,3));
      b.append(icon("arrow"),text("b",label));
      if(branch) b.classList.add("expanded");
      if(branch && depth===links.length-1 && !listing()) b.classList.add("current");
      b.title=label+(entry.row.dimmed?" · grayed out in image":"");
      rail.append(b);
      if (branch) children(depth+1);
    }
  }
  children(0);
}
function showBoard(focusItem) {
  closePanels();
  const fw = firmware();
  if (!fw) {tab="sources";reset();return;}
  if (menu?.fw!==fw) {
    const next = indexedMenu(fw);
    const keep = menu?.fw.archive===fw.archive;
    if (!keep) {
      const route = migrateRoute(next);
      routeNotice = trail.length>route.length ? "Mapping to the previous version is open from here." :
        route.length>1 ? "Path reconstructed via unique firmware titles and FormSets." : "";
      trail = route;
      showIfr = false;
    }
    menu = next;
    restoreProfile();
  }
  if(filter==="advice" && !menu.items.some(guideFor)) filter="personal";
  if(filter==="comparePlans" && !otherDraft() || filter==="resolved" && !draft()?.base) filter="planned";
  const tabs = $("boardtabs");
  if (filter==="pending" && !snapshot) filter="planned";
  if (filter==="deviations" && !snapshot) filter="";
  if (filter==="mismatch" && !snapshot) filter="pictured";
  tabs.replaceChildren();
  for (const [name,id] of menu.tabs) {
    const b = button(name,()=>openPage(rootRoute(id)));
    b.disabled = id==null;
    if (b.disabled) b.title = "No unique tab target in this firmware";
    tabs.append(b);
  }
  const rail = $("tree");
  const side=$("rail"), offset=side.scrollTop;
  rail.replaceChildren();
  const setup=$("setup");
  const profiles=db.profiles.filter(p=>p.version===version);
  const picker=select("Configured profile",[["","No profile"],...profiles.map(p=>[p.name,profileLabel(p)])],
    snapshot?.name || "",selectProfile);
  picker.disabled=!profiles.length || pendingEdit?.action==="reference";
  picker.title=snapshot?.name || "Select a reference for this BIOS";
  setup.replaceChildren(select("Firmware",db.firmware.map(f=>[f.version,"BIOS "+f.version]),version,v=>{
    version=v;reset();
  }),text("small",snapshot?(snapshot===referenceProfile()?"Configured · Reference":"* Import · experimental"):"Configured · Import"),picker);
  setup.append(button("Profile library  ›",profileLibrary,"libraryLink"));
  if (book()?.reference && !referenceProfile()) setup.append(note("Saved reference missing or replaced."));
  if (book()) {
    const picker=button("",managePlans,"manage");
    picker.append(icon("plan"),text("strong",draft().name),text("span","•••"));
    picker.title="Manage Plans · "+draft().name;
    picker.setAttribute("aria-label",picker.title);
    setup.append(text("small","Custom · Plans"),picker);
    historyButtons(setup);
    if (changes(draft()) || draft().base) {
      const review=button("Review plan",reviewPlan,"planReview");
      review.append(text("span",count(changes(draft()))));
      review.title="Compare custom entries and review export";
      setup.append(review);
      if(expert)setup.append(button("Dependencies  ›",()=>conditionReport(),"libraryLink"));
    }
    if (draft().base) setup.append(text("span","Base · "+(profileLabel(basis(draft())) || "File missing"),basis(draft())?"meta":"meta warn"));
  } else setup.append(note("Plan unreadable · see sources"));
  const switcher=text("div",undefined,"switcher");
  const personal=!!filter;
  const section=(name,active,fn)=>{
    const b=button(name,fn);
    b.setAttribute("aria-pressed",String(active));
    switcher.append(b);
  };
  section("BIOS menu",!personal,()=>openPage(trail));
  section("Personal",personal,()=>{if(!personal)openList("personal");});
  const top=button("↑",()=>{side.scrollTop=0;picker.disabled?setup.firstChild.focus():picker.focus();});
  top.title="To profile and plan";
  top.setAttribute("aria-label",top.title);
  top.style.flex="0 0 28px";
  switcher.append(top);
  rail.append(switcher);
  if (!personal) menuTree(rail);
  else personalMenu(rail);
  if (expert && !personal) rail.append(button("Expert filter  ›",()=>openList("all"),"node hi"));
  side.scrollTop=focusItem?offset:0;
  if (!focusItem) scrollRowIntoView(side,rail.querySelector(".current"));
  const input = text("input");
  input.type="search";input.id="query";input.placeholder="Search BIOS …";input.value=search;
  input.setAttribute("aria-label","Search all menus, questions and firmware entries");
  input.oninput=()=>{ search=input.value;refreshMenu(); };
  $("find").replaceChildren(icon("search"),input,text("kbd","Ctrl F"));
  $("filters").replaceChildren();
  if (filter==="comparePlans") {
    const choices=book().drafts.filter(d=>d!==draft()).map(d=>[d.name,d.name]);
    $("filters").append(text("span","Compare with","meta"),select("Comparison plan",choices,otherDraft().name,name=>{
      compareName=name;showBoard();
    }));
  }
  if (filter==="variant") {
    const choices=fw.modules.filter(variants).map(m=>[variants(m),shortLabel(m)]);
    $("filters").append(select("AMD variant",[["","All variants"],...choices],variant,v=>{
      variant=v;refreshMenu();
    }));
  } else variant="";
  refreshMenu(focusItem);
}
function personalMenu(rail) {
  const icons={personal:"panel",comparePlans:"compare",planned:"plan",favorites:"favorites",reading:"reading",advice:"guide",pending:"compare",mismatch:"compare",pictured:"image",deviations:"compare"};
  for (const [key,name,test] of menuFilters) {
    if (key==="comparePlans" && !otherDraft()) continue;
    if (key==="resolved" && !draft()?.base) continue;
    if (!expert && expertFilter(key)) continue;
    if (["pending","mismatch","deviations"].includes(key) && !snapshot) continue;
    if (["pictured","mismatch"].includes(key) && !menu.files.length) continue;
    if (key==="all") rail.append(text("small","Expert filter"));
    const total = menu.items.filter(test).length;
    if(key==="advice" && !total) continue;
    menuEntry(name,count(total),filter===key,()=>openList(key));
    if(icons[key]) rail.lastChild.prepend(icon(icons[key]));
  }
  if (expert && menu.files.length) {
    menuEntry("Original images",menu.files.length,false,()=>openPicture(1));
    rail.lastChild.prepend(icon("image"));
  }
}

function menuResults(query,choice) {
  query=query.replace(/\s*[›>→\\]\s*/g,"  ›  ");
  const found=menu.items.filter(i=>(!query || i.haystack.includes(query) && (expert || (i.page.route && i.normal))) &&
    (!variant || variants(i.m)===variant) && (!choice || choice[2](i)));
  if (query) {
    // Exact titles before partial titles and indirect matches. Prefer pictured rows on ties.
    const ranks=[[],[],[],[],[],[]];
    for (const item of found) {
      const name=item.searchTitle;
      const rank=(name===query ? 0 : name.includes(query) ? 2 : 4) + (item.row.images ? 0 : 1);
      ranks[rank].push(item);
    }
    return ranks.flat();
  } else if (choice?.[0]==="advice" && hardware.goal!=="balanced") {
    found.sort((a,b)=>recommendationPriority(b,hardware.goal)-recommendationPriority(a,hardware.goal));
  }
  return found;
}

function refreshMenu(focusItem) {
  closeQuick();
  $("settingPath").replaceChildren();
  const page = menuPage(), list = listing();
  const choice = menuFilters.find(([key])=>key===filter);
  const title = list ? choice?.[1] || "Search results" : page ? formLabel(page.form) : "BIOS menu";
  const controls = $("controls"), first = text("div",undefined,"first");
  const crumbs = text("div",undefined,"crumbs");
  if (list) {
    crumbs.append(button("‹  Back to menu",()=>openPage(trail)));
  } else if (page) {
    if (standaloneRoot()) crumbs.append(button("‹  Back to overview",goBack));
    const parts=routeParts(menu.pages,trail);
    for (let i=0;i<trail.length-1;i++) {
      crumbs.append(button(parts[i],()=>openPage(trail.slice(0,i+1),routeLinks(trail)[i])));
    }
  }
  controls.replaceChildren();
  if (crumbs.childElementCount) controls.append(crumbs);
  first.append(text("h1",title));
  if (expert && !list && page?.images.length && page.ifr.some(i=>!i.row.images)) {
    first.append(button(showIfr?"Image sequence":"All IFR entries",()=>{showIfr=!showIfr;showBoard(visible[current]);},"action"));
  }

  controls.append(first);
  if(filter==="comparePlans") controls.append(note("Only differences · "+otherDraft().name+" → "+draft().name+" (Custom). — means not planned."));
  if(draft()?.base && !basis(draft())) controls.append(text("p","Profile base missing. Only custom changes are available.","note warn"));
  if(filter==="conflicts") controls.append(note("Custom values with a fulfilled lock condition on the reconstructed path. Unknown rules remain open."));
  if(filter==="personal") controls.append(note("Favorites, custom readings and values of the active plan."));
  if(filter==="resolved") controls.append(note("Verified individual values of the profile base and custom changes. Multiple BIOS rows may affect the same field."));
  if(filter==="favorites") controls.append(note("The star next to a setting saves it for this BIOS."));
  if(filter==="deviations") controls.append(note("Export deviations from unique firmware requirements. Mapping is experimental."));
  if(filter==="advice") controls.append(note(hardware.goal!=="balanced" && !search.trim()?
    "Settings relevant to your goal appear first. Select a setting to review its trade-offs.":
    "Select a setting to see its purpose, benefits and trade-offs."));
  if (filter==="pictured" || filter==="mismatch") {
    let hint="Historical captures · Image number on the right opens the source.";
    if (snapshot) {
      const pictured=menu.items.filter(i=>i.row.observations);
      const comparable=pictured.filter(i=>pictureValue(i)!=null && profileValue(i)!=null);
      hint="Historical captures · "+count(comparable.length)+" of "+count(pictured.length)+" Image values comparable with profile.";
    }
    controls.append(text("div",hint,"meta provenance"));
  }
  if (filter==="detached") controls.append(text("div","Questions without a link to a board tab. Internal submenus may still be covered.","meta provenance"));
  if (page && !list) {
    const source = page.images.length && !showIfr ? "" : "Firmware reconstruction";
    const via = routeLinks(trail).at(-1);
    const hints = expert?[source,shortLabel(page.m),hex(page.form.id)]:[source];
    if (page.category) hints.push("Generic setup category");
    if (via?.row.dimmed) hints.push("Access grayed out in image");
    if (routeLinks(trail).some(i=>!i.page.normal.includes(i))) hints.push("Access only in firmware");
    if (assumedEntry(trail)) hints.push("AMD entry hypothetical");
    if (variants(page.m) && page.images.length) hints.push(shortLabel(page.m)+" · Variant assumed");
    if (!menu.tabs.some(([,id])=>id===trail[0].id)) hints.push("Without a documented board tab");
    const provenance=text("div",undefined,"meta provenance");
    if (expert && page.images.length) provenance.append(pictureButton(page.images),"  ·  ");
    provenance.append(hints.filter(Boolean).join("  ·  "));
    if (provenance.textContent) controls.append(provenance);
    if (routeNotice) controls.append(text("div",routeNotice,"meta provenance"));
  }
  menu.tabs.forEach(([,id],n)=>$("boardtabs").children[n].setAttribute("aria-current",String(!list && id===trail[0]?.id)));
  $("rootPage")?.classList.toggle("current",!list && trail.length===1);
  $("workspace").classList.remove("withDetails");
  $("shade").hidden=true;
  const query = search.trim().toLowerCase();
  visible = list ? menuResults(query,choice) :
    !page ? [] : showIfr ? page.ifr : page.normal;
  const rows = $("rows"), panel=$("inspector");
  rows.replaceChildren();panel.replaceChildren();$("columns").replaceChildren();
  rows.scrollTop=panel.scrollTop=0;
  current=selected=undefined;
  $("counts").textContent=count(visible.length)+(visible.length===1?" entry":" entries")+" · BIOS "+version;
  const home=!list && page && !visible.length && page.id===menu.tabs[0][1] && !expert;
  $("workspace").classList.toggle("home",!!home);
  if (!visible.length) {
    if(home) return homePage(page);
    if (list) {
      const hints={personal:"Select a setting in the BIOS and mark it with the star, record a reading or plan a value with +.",
        conflicts:"No fulfilled lock condition for custom values detected. Unverified rules remain possible.",
        comparePlans:"Both plans contain the same values.",
        planned:"Click + in the Custom column of a setting to plan your first value.",
        favorites:"Mark a setting with the star next to its name.",
        reading:"Select a setting and use ’Read’ to save your observation.",
        mismatch:"No differences in comparable image and profile values.",
        pending:"No differences in comparable plan and profile values.",
        deviations:"No differences in comparable profile and default values."};
      rows.append(empty(!query && hints[filter] || "No results for this selection."));
    }
    else if (!page) rows.append(empty("No unique tab target. Firmware data is available via search and explorer."));
    else pageOverview(page);
    return;
  }
  const headings=[
    ["Setting","Setting in BIOS order"],
    ["Configured",snapshot?profileLabel(snapshot)+" · experimental mapping":"Select an imported profile on the left"],
    ["Default","Static firmware requirement"],
    ["Custom",draft()?.name || "Plan not available"]
  ];
  for (const [label,hint] of headings) {
    const title=text("span",label);
    title.title=hint;
    $("columns").append(title);
  }
  if (snapshot) $("columns").children[1].className="configured";
  if(!list && page && draft()){
    const n=resetEntries(page).length;
    if(n){
      const reset=button("Reset menu …",()=>resetDialog(page),"action");
      reset.title=(n===1?"One custom change":n+" custom changes")+" review in this form";
      first.append(reset);
    }
  }
  if (visible.some(i=>editable(i.q))) {
    const bulk=button("Apply values …",batchDialog,"action");
    bulk.title="Apply selected values to a plan copy";
    first.append(bulk);
  }
  appendRows();
  const index = Math.max(0,visible.indexOf(focusItem));
  while (rows.childElementCount<=index) appendRows();
  activate(index);
  if (focusItem && selected) {
    scrollRowIntoView(rows,selected);
    if(!editor.open && document.activeElement!==$("query")) selected.focus({preventScroll:true});
  }
}

function imageLabel(images) {
  return (images.length>1 ? "Images " : "Image ")+images.join(", ");
}
function imageSource(images) {
  const node = text("span",imageLabel(images),"meta");
  node.title = images.map(n=>"Screenshots/"+menu.files[n-1]).join("\n");
  return node;
}
function pictureButton(images) {
  const b=button(imageLabel(images)+" view",()=>openPicture(images[0]),"imageButton");
  b.title=images.map(n=>"Screenshots/"+menu.files[n-1]).join("\n");
  return b;
}

let pictureNumber=0, pendingPicture=0;
function openPicture(number) {
  const viewer=$("viewer"), img=$("picture");
  const file=menu.files[number-1];
  if (!file) return;
  const page=menu.pages.find(p=>p.images.includes(number));
  const title=page ? formLabel(page.form) : number===1 ? "Easy Mode" : "Fan-tastic";
  pictureNumber=number;
  $("pictureTitle").textContent=number+" / "+menu.files.length+"  ·  "+title;
  $("pictureInfo").textContent="Screenshots/"+file+"  ·  BIOS "+version+"  ·  Original capture, no live values";
  $("prevImage").disabled=number===1;
  $("nextImage").disabled=number===menu.files.length;
  $("locate").hidden=!page;
  $("locate").onclick=()=>{
    viewer.close();
    const selectedRow=visible[current];
    const focus=selectedRow?.page===page && selectedRow.row.images?.includes(number) ? selectedRow :
      page.normal.find(i=>i.row.images?.includes(number));
    openPage(!listing() && page===menuPage() ? trail : pathTo(page),focus,()=>openPicture(number));
  };
  $("pictureStatus").textContent="Capture is being verified …";
  const help=$("pictureHelp");
  const notes=isReference470(menu.fw)?historicalHelp470[number] || []:[];
  help.hidden=!notes.length;
  help.open=false;
  help.replaceChildren(text("summary","Historical BIOS help"));
  for (const entry of notes) {
    help.append(note(entry.label+" · "+(entry.firmwareMatch?"Text matches firmware help":"Reference transcription · verify in the image")),
      text("p",entry.text,"original"));
  }
  $("zoom").disabled=true;
  img.hidden=true;
  img.removeAttribute("src");
  $("canvas").scrollTop=$("canvas").scrollLeft=0;
  if (!viewer.open) viewer.showModal();
  if (!pendingPicture) {
    pendingPicture=number;
    send("picture:"+number);
  }
}
function receivePicture(msg) {
  pendingPicture=0;
  if (!$("viewer").open) return;
  if (msg.picture!==pictureNumber) return openPicture(pictureNumber);
  const img=$("picture");
  if (msg.failure) {
    $("pictureStatus").textContent="Capture not available · "+msg.failure;
    return;
  }
  img.onload=()=>{
    if (msg.picture!==pictureNumber) return;
    $("pictureStatus").textContent="";
    $("zoom").disabled=false;
    img.hidden=false;
  };
  img.onerror=()=>{ $("pictureStatus").textContent="Capture unreadable."; };
  img.src="data:image/bmp;base64,"+msg.bmp;
}
$("prevImage").onclick=()=>openPicture(pictureNumber-1);
$("nextImage").onclick=()=>openPicture(pictureNumber+1);
$("zoom").onclick=()=>{
  const full=$("picture").classList.toggle("actual");
  $("zoom").textContent=full?"Fit":"1 : 1";
};
$("picture").onclick=$("zoom").onclick;
$("closeImage").onclick=()=>$("viewer").close();
$("viewer").onclose=()=>{
  pictureNumber=0;
  $("picture").removeAttribute("src");
  $("picture").classList.remove("actual");
  $("zoom").textContent="1 : 1";
};
$("viewer").onkeydown=e=>{
  if (e.key==="ArrowLeft" || e.key==="ArrowRight") {
    e.preventDefault();
    openPicture(pictureNumber+(e.key==="ArrowLeft"?-1:1));
  }
};
function candidateLabels(item) {
  const candidates=item.alternatives;
  if (!candidates.length || !candidates.every(q=>q.kind && q.store===candidates[0].store &&
    q.offset===candidates[0].offset && q.width===candidates[0].width)) return ["—","—"];
  const agree=values=>values.includes("—")?"—":new Set(values).size===1?values[0]:"Ambiguous";
  return [agree(candidates.map(q=>displayValue(q,profileValue({q})))),agree(candidates.map(defaultLabel))];
}
function menuRow(item,index) {
  const {q,link,row,name,unclear}=item;
  const target=menu.pages[row.target];
  const b=text("div",undefined,"row menurow"+(row.dimmed?" dimmed":""));
  b.dataset.index=index;b.tabIndex=-1;
  const inspect=()=>{
    activate(index);
    if(matchMedia("(max-width:1120px)").matches) showPanel("withDetails");
  };
  const main=button("",target?()=>follow(item):inspect,"entry");
  const caption=text("span");
  caption.append(text("strong",name));
  const field=q || link;
  if (expert && field?.conditions.length) {
    const marker=text("span",suppressed(field)?"◆":"◇","marker");
    marker.title=suppressed(field)?"Constantly hidden":"Conditional Display";
    caption.append(marker);
  }
  const meta=[];
  if(listing()) meta.push(item.path);
  if(q && planned(item)!=null){
    const rules=planRules(item,routeFor(item.page));
    if(rules.blocked) meta.push("Locked in Plan");
    else if(rules.unknown && overridden(item)!=null) meta.push("Condition open");
  }
  if(row.dimmed) meta.push("Grayed out in image");
  if (unclear) meta.push(row.candidates?"Ambiguous":row.caption?target?"Target guessed":"Image text":"Target unclear");
  if (expert || (menu.files.length && !row.images && (listing() || showIfr))) meta.push(row.images?imageLabel(row.images):"Firmware only");
  if (target && target.m!==item.m && !row.images) meta.push(shortLabel(target.m));
  if (meta.length) caption.append(text("span",meta.join(" · "),"meta"));
  if(!q && row.observations) {
    caption.append(text("span",imageLabel(row.images)+" · "+row.observations[0].text,"capture"));
    if(filter==="comparePlans") caption.append(text("span",(planned(item,otherDraft())||"—")+" → "+(planned(item)||"—"),"capture"));
    main.append(caption);
    const [configured,standard]=candidateLabels(item);
    const custom=ecoRow(item) && draft()?button(planned(item)||"+ Target",()=>{activate(index);editEco(item);},"cell custom"):button("—",inspect,"cell unknown");
    b.append(main,button(configured,inspect,"cell configured"),button(standard,inspect,"cell"),custom);
    return b;
  }
  if(!q) {
    b.classList.add("navigationRow");
    main.append(icon(target?"folder":"panel"),caption,text("span",target?isReturn(item)?"Back":"Submenu":unclear?"Open":"Info only","kind"));
    if(target) main.append(icon("arrow"));
    b.append(main);
    return b;
  }
  const left=text("div",undefined,"setting");
  if(q.kind!=="Password" && book()) {
    const star=button("",()=>submitEdit("favorite",starred(item)?"0":"1",item),"star");
    star.append(icon("favorites"));
    star.title=starred(item)?"Remove from Favorites":"Save as Favorite";
    star.setAttribute("aria-label",star.title+" · "+name);
    star.setAttribute("aria-pressed",String(starred(item)));
    left.append(star);
  }
  main.append(caption);
  if(guideFor(item)) main.append(icon("guide"));
  if (filter==="comparePlans") {
    const other=planned(item,otherDraft());
    caption.append(text("span",displayValue(q,other)+" → "+displayValue(q,planned(item)),"capture"));
  }
  if (row.observations && (filter==="pictured" || filter==="mismatch")) {
    caption.append(text("span","Image "+row.observations.map(o=>o.image).join(", ")+" · "+[...new Set(row.observations.map(o=>o.text))].join(" / "),"capture"));
  }
  left.append(main);
  const cell=(value,label,hint,cls="")=>{
    const n=button(value,inspect,"cell "+cls+(value==="—"?" unknown":""));
    n.title=hint;
    n.setAttribute("aria-label",name+" · "+label+" · "+(value==="—"?hint:value));
    return n;
  };
  const r=reading(item),v=profileValue(item),custom=planned(item);
  if(r) caption.append(text("span","Read · "+displayValue(q,r.value)+" · "+new Date(r.time*1000).toLocaleDateString("en-US"),"meta"));
  const sample=samples.get(q);
  const configured=cell(sampleLabel(q,sample),"Configured",sample?.issue || (snapshot?profileLabel(snapshot)+(v==null?" · no certain mapping":" · experimental"):"No profile selected"),"configured"+(sample?.issue?" warn":""));
  const standard=cell(defaultLabel(q),"Default","Firmware default");
  const customCell=cell(displayValue(q,custom),"Custom",draft()?.name || "Not available","custom");
  if (editable(q)) {
    b.oncontextmenu=e=>{
      if(e.target.closest("input,select,.quickBar")) return;
      e.preventDefault();
      if(pendingEdit) return;
      closeQuick();activate(index);editValue(item);
    };
    customCell.onclick=()=>editInRow(item,index,customCell);
    customCell.className="cell custom"+(custom!=null?" filled":"");
    customCell.title=custom==null?"Plan value":"Edit Plan";
    customCell.setAttribute("aria-label",customCell.title+" · "+name);
    if(custom==null) customCell.replaceChildren(text("span","+"));
    else if(overridden(item)==null) {
      customCell.className="cell custom inherited";
      customCell.title="From profile base · "+profileLabel(basis(draft()));
    } else customCell.append(icon("edit"));
    customCell.title+=" · right-click for sources and actions";
  }
  if (plannedDifference(item)) customCell.classList.add("different");
  b.append(left,configured,standard,customCell);
  return b;
}

function homePage(page) {
  const rows=$("rows"),panel=$("inspector");
  const wrap=text("div",undefined,"homeBody"), hero=text("div",undefined,"hero");
  const head=text("div");
  head.append(text("small","ASRock   /   BIOS "+version),text("h1","X870E Nova WiFi"),
    text("p","Local firmware archive"));
  const active=windowsMatches(menu.fw);
  head.append(text("span",active?"Windows reports this BIOS version":"Archive view · Windows reports "+(device.version || "no version"),"machine"+(active?" hi":"")));
  if (expert && page.images.length) head.append(pictureButton(page.images));
  hero.append(head,$("silicon").content.cloneNode(true));
  const release=text("div",undefined,"release");
  const status=text("span");status.id="releaseState";status.setAttribute("role","status");
  const fallback=text("div");
  fallback.id="releaseFallback";
  fallback.hidden=true;
  const linkStatus=text("p",undefined,"note");
  linkStatus.id="releaseLinkStatus";
  linkStatus.setAttribute("role","status");
  fallback.append(sourceLink("Open ASRock BIOS page","https://pg.asrock.com/mb/amd/X870E%20Nova%20WiFi/bios.html"),linkStatus);
  const releaseInfo=text("div",undefined,"releaseInfo");
  releaseInfo.append(status,fallback);
  const check=button("",checkRelease,"action");check.id="releaseCheck";
  release.append(icon("chip"),releaseInfo,check);
  wrap.append(hero,release,systemInventoryCard());
  const list=text("div",undefined,"launches");
  function launch(title,sub,glyph,fn) {
    const b=button("",fn,"launch");
    const words=text("span");
    words.append(text("strong",title),text("span",sub,"meta"));
    b.append(icon(glyph),words,icon("arrow"));
    list.append(b);
  }
  const countPlan=changes(draft());
  if(draft()?.base) launch(draft().name,count(menu.items.filter(i=>planned(i)!=null).length)+" values · "+countPlan+(countPlan===1?" Change":" Changes"),"plan",()=>openList("resolved"));
  else if (book()) launch(draft().name,countPlan?countPlan+(countPlan===1?" view planned value":" view planned values"):"Create or copy plans","plan",()=>countPlan?openList("planned"):managePlans());
  if(countPlan) {
    const own=planEntries(draft()).filter(i=>i.q).map(i=>planRules(i,pathTo(i.page)));
    const blocked=own.filter(r=>r.blocked).length,open=own.filter(r=>r.unknown).length;
    launch("Review plan",blocked+" blocked · "+open+" with unresolved rules","compare",reviewPlan);
  }
  const last=lastExportCheck(draft());
  if (last) {
    const source=last.entry.verification.profile;
    launch("Last export check",last.entry.verification.profile.name+" · "+readTime(last.entry)+" · "+last.status,"reading",
      ()=>reviewPlan({verifyExport:true,exportName:source.name,exportDigest:source.digest}));
  } else if (countPlan) {
    launch("Verify against a BIOS export","No saved check for this plan","reading",()=>reviewPlan({verifyExport:true}));
  }
  if(snapshot && book()) launch("Create plan from profile",profileLabel(snapshot)+" · "+count(snapshot.values.length)+" Mappings","plan",()=>managePlans(true));
  const rec=menu.items.filter(guideFor).length;
  if (rec) launch("Recommendations",rec+" settings with guidance","guide",()=>openList("advice"));
  if(otherDraft()) launch("Compare Plans",otherDraft().name+" → "+draft().name,"compare",()=>openList("comparePlans"));
  if(expert && snapshot && menu.files.length) launch("Compare profile with screenshots",count(menu.items.filter(pictureDifference).length)+" Deviations · only comparable values","compare",()=>openList("mismatch"));
  else if (db.profiles.some(p=>p.version===version)) launch("Compare profiles","Differences by BIOS menu","compare",()=>$("tabs").querySelector('[data-tab="profiles"]').click());
  wrap.append(text("h2","My configuration"),list,firmwareCoverage(menu));
  rows.append(wrap);
  syncRelease();
  panel.append(text("small","Compare values"),text("h2","Profile, default and plan"));
  if (isReference470(menu.fw)) {
    panel.append(note("The BIOS Main tab summarizes the system. The Hardware details section here shows what Windows reported at startup. BIOS screenshot 2 records the earlier firmware view."),
      pictureButton([2]));
  }
  for (const [title,help] of [["Configured",snapshot?profileLabel(snapshot)+" · experimental mapping.":"Select an export on the left. The mapping is experimental."],
    ["Default","The static default from the firmware."],
    ["Custom","Click + to save a value for your plan."]]) {
    const entry=text("div",undefined,"key");
    entry.append(text("strong",title),note(help));
    panel.append(entry);
  }
  panel.append(note(menu.files.length?"Images show earlier settings and can be viewed separately.":"The menus for this version are reconstructed from the firmware."));
  $("counts").textContent="BIOS "+version+" · "+count(menu.tabs.filter(t=>t[1]!=null).length)+" Tab";
}

function coverageRows(board) {
  const detached={label:"No board tab path",forms:0,withImages:0,inferred:0,unresolved:0};
  const tabs=board.tabs.map(([label,id])=>({label,id,forms:0,withImages:0,inferred:0,unresolved:0}));
  const roots=new Map(tabs.filter(row=>row.id!=null).map(row=>[row.id,row]));
  for (const page of board.pages) {
    const row=roots.get(page.route?.[0].id) ?? detached;
    row.forms++;
    if (page.images.length) row.withImages++;
    if (page.route && assumedEntry(page.route,board)) row.inferred++;
    row.unresolved+=page.items.filter(item=>item.unclear && item.row.target==null).length;
  }
  return [...tabs,detached];
}

function firmwareCoverage(board) {
  const report=text("details",undefined,"access firmwareCoverage");
  const rows=coverageRows(board);
  const tabs=rows.slice(0,-1);
  report.append(text("summary","Firmware coverage · "+tabs.filter(t=>t.id!=null).length+"/"+tabs.length+" board tabs"));
  const table=text("table");
  const header=table.createTHead().insertRow();
  for (const label of ["BIOS menu","Forms","With images","Inferred paths","Unresolved rows"]) {
    const th=text("th",label);th.scope="col";header.append(th);
  }
  const body=table.createTBody();
  for (const row of rows) {
    const tr=body.insertRow(),th=text("th",row.label);th.scope="row";tr.append(th);
    for (const value of [row.forms,row.withImages,row.inferred,row.unresolved]) {
      tr.insertCell().textContent=row.id===null?"—":count(value);
    }
  }
  const scroll=text("div",undefined,"coverageTable");scroll.tabIndex=0;
  scroll.setAttribute("role","region");scroll.setAttribute("aria-label","Coverage by BIOS menu");
  scroll.append(table);
  report.append(scroll,note("Images are historical cross-checks. Inferred paths join a tab through a reconstructed link. Unresolved rows have ambiguous or missing field or link mappings. Device visibility remains open."));
  return report;
}

function variantEvidence(panel) {
  const box=text("details",undefined,"access");
  box.append(text("summary","Compare AMD variants"),
    note("A matching export block does not confirm an active variant. Access rules may require additional runtime values."));
  const signature=i=>JSON.stringify([i.form.name,i.q.name,i.q.kind]);
  const observed=menu.items.filter(i=>i.q && i.row.images && variants(i.m));
  if (observed.length) box.append(note("Image rows with same form, question title and type. Selecting reference rows is already based on the RPL hypothesis."));
  if (snapshot) box.append(note("Export · compatible selection fields per offset and width, including rejected candidates."));
  for (const m of menu.fw.modules.filter(variants)) {
    const store=variants(m);
    const scores=snapshot?.blocks.flatMap(b=>b.scores).find(s=>s.store===store);
    const groupRows=observed.filter(i=>variants(i.m).slice(0,8)===store.slice(0,8));
    const available=menu.items.filter(i=>i.q && i.m===m);
    const names=new Set(available.map(signature));
    const matches=groupRows.filter(i=>names.has(signature(i)));
    const info=group(box,shortLabel(m),pair("IFR questions",count(available.length)));
    if (groupRows.length) info.append(pair("Image rows",matches.length+" / "+groupRows.length));
    if (scores) info.append(pair("Export",scores.matched+" / "+scores.checked));
    const root=menu.pages.find(p=>p.m===m && p.localRoute?.length===1);
    if (root) info.append(note("Internal IFR references · board tab connection unknown."),
      button("Open form tree  ›",()=>openPage(root.localRoute),"node hi"));
    info.append(button("View entries  ›",()=>{variant=store;filter="variant";showBoard();},"node hi"));
  }
  panel.append(box);
}
function pageOverview(page) {
  const rows=$("rows"),panel=$("inspector");
  const isMain=page.id===menu.tabs.find(([name])=>name==="Main")?.[1];
  if (isMain) {
    rows.append(systemInventoryCard());
    const linked=menu.items.filter(i=>i.q && i.page.route);
    const inferred=linked.filter(i=>assumedEntry(i.page.route));
    const archive=group(rows,"Local archive · BIOS "+version,pair("FormSets",menu.fw.modules.length),
      pair("Forms",count(menu.pages.length)),pair("IFR questions",count(menu.fw.modules.reduce((n,m)=>n+m.questions.length,0))),
      pair("Questions with tab path",count(linked.length)));
    if (inferred.length) archive.append(pair("Of which with guessed AMD entry",count(inferred.length)));
    archive.append(note("A path does not confirm visibility."),note("SHA-256 · ZIP"),text("code",menu.fw.archive));
    if (snapshot) {
      const observed=menu.items.filter(i=>i.q && i.row.images);
      const info=group(rows,"Profile · experimental",pair("Export",snapshot.name),
        pair("Mapped questions",count(snapshot.values.length)),note("The export is a snapshot. Missing mappings appear as —."));
      if (observed.length) info.append(pair("Of which with image",observed.filter(i=>samples.get(i.q)).length+" / "+observed.length));
    }
    $("counts").textContent=count(menu.pages.length)+" Forms · BIOS "+version;
    panel.append(text("small","ASRock X870E Nova WiFi"),text("h2","BIOS "+version),
      note("Select a tab above or search all entries in this firmware. The version on the left determines the analyzed archive."));
    if (menu.files.length) group(panel,"Image match",
      pair("Forms with image",menu.pages.filter(p=>p.images.length).length),
      pair("Mapped rows",count(menu.items.filter(i=>i.row.images).length)),
      pair("Questions with image value",count(menu.items.filter(i=>i.row.observations).length)),
      note("Images confirm visible labels. Mapping to IFR IDs is a hypothesis. The active AMD variant is unknown."));
    else group(panel,"Firmware reconstruction",note("No mapped images available for this archive. Order and targets come from IFR references."));
    const profileHint=db.profiles.some(p=>p.version===version) ? "You can select a profile on the left." : "No profile available for this version.";
    group(panel,"Personal values",note(profileHint+" For each setting you can compare sources, plan values locally or record readings."));
    if (menu.fw.modules.some(variants)) variantEvidence(panel);
    group(panel,"Usage",pair("Search","Ctrl + F"),pair("Options","↑  ↓"),pair("Submenu","→"),pair("Back","Esc  /  ←"));
  } else {
    rows.append(empty(page.images.length ? "No menu row is mapped to this capture." :
      "No questions or references recorded for this form."));
    panel.append(text("small",shortLabel(page.m)),text("h2",formLabel(page.form)),pair("Form",hex(page.form.id)));
    accessDetails(panel,trail);
  }
  const info=group(rows,"Form · "+hex(page.form.id));
  if (page.images.length) info.append(pictureButton(page.images));
  info.append(note("Devices, status rows and measurements are only partially recorded. No live values are read from the BIOS."));
}

function accessDetails(panel,route) {
  const links=routeLinks(route);
  const detached=!menu.tabs.some(([,id])=>id===route[0]?.id);
  const gates=links.filter(i=>i.link?.conditions.length);
  const inferred=assumedEntry(route);
  if (!links.length && !detached) return;
  const uncertainty=detached || inferred || listing();
  const hidden=gates.some(i=>suppressed(i.link));
  const countRules=gates.reduce((n,i)=>n+i.link.conditions.length,0);
  const state=hidden ? "Constantly hidden" : countRules ? countRules+" Condition"+(countRules===1?"":"en") :
    uncertainty ? "Incomplete proof" : "No recognized conditions";
  const box=text("details",undefined,"access");
  box.append(text("summary","Menu path · "+state,hidden?"warn":""));
  if (listing()) box.append(note("Search shows a possible path. Other routes may differ."));
  if (detached) box.append(note("No clear entry via a board tab. The shown path is incomplete."));
  if (inferred) box.append(note("Entry via AMD Overclocking is inferred. Access conditions are missing."));
  box.append(note("Actual visibility and operability remain open."));
  links.forEach((item,n)=>{
    const info=item.link ? hex(item.link.id)+" · "+shortLabel(item.m) : "Image text · Target inferred";
    const step=button(item.name+"  ·  "+info,()=>openPage(route.slice(0,n+1),item),"node");
    step.title="Reference in "+formLabel(item.form);
    box.append(step);
    if (item.row.dimmed) box.append(note("Access grayed out in image."));
    if (!item.page.normal.includes(item)) box.append(note("Reference only in firmware, no clear image evidence."));
    if (item.link?.conditions.length) ruleList(box,item.link.conditions,item.m,item.fw);
  });
  panel.append(box);
}

// Conservative postfix subset. Unknown operands, signed encodings and ambiguous
// question IDs never imply visibility. Values come exclusively from the plan.
function evaluateRule(rule,read) {
  const [kind,...tokens]=rule.trim().split(/\s+/);
  if (!["SuppressIf","GrayOutIf","DisableIf"].includes(kind)) return;
  const stack=[];
  for(const token of tokens) {
    const ref=/^Q([0-9A-F]{4})(?:=(Q[0-9A-F]{4}|\d+)|∈\{(\d+(?:,\d+)*)\})?$/.exec(token);
    if(ref) {
      const value=read(parseInt(ref[1],16));
      if(typeof value!=="string" || !/^\d+$/.test(value)) return;
      if(ref[3]) stack.push(ref[3].split(",").includes(value));
      else if(ref[2]) {
        const other=ref[2][0]==="Q"?read(parseInt(ref[2].slice(1),16)):ref[2];
        if(typeof other!=="string" || !/^\d+$/.test(other)) return;
        stack.push(value===other);
      } else stack.push(value);
    } else if (/^\d+$/.test(token)) stack.push(token);
    else if (token==="TRUE" || token==="FALSE") stack.push(token==="TRUE");
    else if(token==="NOT") {
      if(typeof stack.at(-1)!=="boolean") return;
      stack.push(!stack.pop());
    } else {
      const b=stack.pop(),a=stack.pop();
      if(a===undefined || typeof a!==typeof b) return;
      if (token==="==" || token==="!=") stack.push(token==="=="?a===b:a!==b);
      else if(typeof a==="string" && [">",">=","<","<="].includes(token)){
        const x=BigInt(a),y=BigInt(b);
        stack.push(token===">"?x>y:token===">="?x>=y:token==="<"?x<y:x<=y);
      }
      else if (typeof a==="boolean" && (token==="AND" || token==="OR")) stack.push(token==="AND"?a&&b:a||b);
      else return;
    }
  }
  if(stack.length===1 && typeof stack[0]==="boolean") return stack[0];
}
const ruleIndexes=new WeakMap();
function ruleSource(m,id) {
  if(!id) return;
  if(!ruleIndexes.has(m)){
    const map=new Map();
    for(const q of m.questions) map.set(q.id,map.has(q.id)?null:q);
    ruleIndexes.set(m,map);
  }
  const q=ruleIndexes.get(m).get(id);
  return q && menu.byQuestion.get(q);
}
function planRules(item,route,read=planned) {
  const findings=[],dependencies=new Set();
  const inspect=(i,conditions,prefix,scope)=>{
    for(const rule of conditions || []) {
      const source=id=>ruleSource(i.m,id);
      const reasons=new Set(),inputs=new Set(),causes=new Set();
      for(const m of rule.matchAll(/Q([0-9A-F]{4})/g)){
        const target=source(parseInt(m[1],16));
        const reason=!target?"Question missing or ambiguous":target.q.signed || !editable(target.q)?"not reliably evaluable":read(target)==null?"no Plan value":"";
        if(reason){
          const id="Q"+m[1];
          reasons.add((target?.name || id)+" "+reason);
          causes.add(shortLabel(i.m)+" · "+id+" · "+(target?.name || reason));
        }
        if(target && target.q.kind!=="Password"){
          inputs.add(target);
          if(target!==item) dependencies.add(target);
        }
      }
      const result=evaluateRule(rule,id=>{
        const target=source(id);
        if(!target || target.q.signed || !editable(target.q)) return;
        return read(target);
      });
      const type=rule.split(" ")[0];
      const effect={SuppressIf:"hidden",GrayOutIf:"grayed out",DisableIf:"disabled"}[type];
      if(result==null && !reasons.size) reasons.add("Expression not fully supported");
      findings.push({result,label:prefix+" · "+effect,rule,scope,inputs,causes,reason:[...reasons].join(" · ")});
    }
  };
  if(route) for(const via of routeLinks(route)) inspect(via,via.link?.conditions,"Menu "+via.name,"path");
  inspect(item,(item.q||item.link)?.conditions,item.q?"Setting":"Menu","field");
  const value=read(item);
  if(item.q && value!=null) {
    const options=item.q.options.filter(o=>o.value===value);
    if(options.length===1) inspect(item,options[0].conditions,"Options","option");
    else if(options.some(o=>o.conditions.length)) findings.push({label:"Selection ambiguous",scope:"option"});
  }
  return {findings,dependencies,blocked:findings.some(f=>f.result===true),unknown:findings.some(f=>f.result==null)};
}
function* planFields(read) {
  const seen=new Set();
  for(const page of new Set([...menu.orderedPages,...menu.pages])){
    for(const i of new Set([...page.normal,...page.items])){
      if(!i.q || read(i)==null || seen.has(settingKey(i))) continue;
      seen.add(settingKey(i));
      yield i;
    }
  }
}
function draftImpact(item,value){
  if(planned(item)===value) return "The draft already matches the Plan.";
  const read=i=>i.q===item.q?value:planned(i);
  const added=[],removed=[];
  let open=0;
  for(const i of planFields(read)){
    const path=pathTo(i.page),next=planRules(i,path,read);
    if(i.q!==item.q && ![...next.dependencies].some(d=>d.q===item.q)) continue;
    const prior=planRules(i,path);
    if(next.unknown || prior.unknown) open++;
    if(i.q===item.q && planned(i)==null) continue;
    if(next.blocked && !prior.blocked && !prior.unknown) added.push(i.name);
    if(prior.blocked && !next.blocked && !next.unknown) removed.push(i.name);
  }
  const names=a=>count(a.length)+(a.length?" ("+a.slice(0,3).join(", ")+(a.length>3?" …":"")+")":"");
  const own=planRules(item,routeFor(item.page),read);
  return "Simulation vs. saved Plan · Newly locked "+names(added)+" · Lock removed "+names(removed)+
    " · Open cases "+count(open)+(own.blocked?" · Lock condition met for the draft.":"");
}
// Count fields once on their canonical route. Detail views still use the path the user followed.
function conditionReport(trigger,initialMode,restore){
  if(!draft() || pendingEdit)return;
  const active=draft(),missing=active.base && !basis(active);
  const {actions,open}=beginDialog(trigger?"Affected Plan values":"Check dependencies",
    (trigger?trigger.name+" · ":"")+active.name+" · BIOS "+version);
  const records=[];
  let evaluated=0,unconditional=0;
  for(const i of planFields(planned)){
    const page=i.page;
    const {findings}=planRules(i,pathTo(page));
    const relevant=trigger?findings.filter(f=>f.inputs?.has(trigger)):findings;
    if(trigger && !relevant.length)continue;
    evaluated++;
    if(!relevant.length){unconditional++;continue;}
    const own=overridden(i)!=null;
    const path=i.path+" › "+i.name;
    const caution=!page.route?"No complete menu path":assumedEntry(page.route)?"Entry inferred":variants(i.m)?"AMD variant open":"";
    // Only a fully evaluated, previously unblocked field can become newly blocked.
    if(active.base && !missing && inherited(i)!=null && relevant.some(f=>f.result===true)){
      const prior=planRules(i,pathTo(page),inherited);
      if(!prior.blocked && !prior.unknown) for(const f of relevant) if(f.result===true) f.added=true;
    }
    records.push({i,own,path,caution,findings:relevant});
  }
  const panel=text("div",undefined,"audit");
  const controls=text("div",undefined,"toolbar");
  const list=text("div",undefined,"reviewList"),summary=note(""),tabs=text("div",undefined,"reviewFilters");
  const causeActions=text("div",undefined,"causeActions");
  const search=text("input");search.type="search";search.placeholder="Search for setting, path, or trigger";search.setAttribute("aria-label",search.placeholder);
  const origin=select("Plan values",[["focus","Own + newly locked"],["all","All Plan values"],["own","Own values"],["base","Base profile"]],
    !trigger && records.some(r=>r.own)?"focus":"all",refresh);
  const scope=select("Rule for",[["all","All rules"],["path","Menu path"],["field","Setting"],["option","Options"]],"all",refresh);
  const cause=select("Open triggers",[],"",refresh);
  cause.style.maxWidth="100%";
  controls.append(origin,scope,cause);
  let mode=initialMode ?? (trigger?"all":records.some(r=>r.own && r.findings.some(f=>f.result===true))?"blocked":"all");
  let rowLimit=restore?.limit ?? 60;
  function refresh(){
    const term=search.value.trim().toLowerCase();
    const filtered=[];
    for(const r of records){
      if(origin.value==="own" && !r.own || origin.value==="base" && r.own) continue;
      const rules=r.findings.filter(f=>scope.value==="all" || f.scope===scope.value);
      const added=rules.some(f=>f.added);
      if(!rules.length || origin.value==="focus" && !r.own && !added)continue;
      if(term && !r.path.toLowerCase().includes(term) && !rules.some(f=>[f.label,f.reason,...Array.from(f.inputs||[],x=>x.name)].join(" ").toLowerCase().includes(term)))continue;
      const blocked=rules.some(f=>f.result===true),unknown=rules.some(f=>f.result==null);
      filtered.push({r,rules,blocked,unknown,added,rank:added?-1:(r.own?0:3)+(blocked?0:unknown?1:2)});
    }
    filtered.sort((a,b)=>a.rank-b.rank);
    const matches=(e,key)=>key==="all" || e[key];
    tabs.replaceChildren();
    const modes=[["all","Conditional"],["blocked","Blocked"],["unknown","Unresolved"]];
    if(active.base && !missing)modes.push(["added","Newly blocked"]);
    for(const [key,title] of modes){
      const n=filtered.filter(e=>matches(e,key)).length;
      const b=button(title+" "+count(n),()=>{mode=key;refresh();});
      b.setAttribute("aria-pressed",String(mode===key));tabs.append(b);
    }
    let shown=filtered.filter(e=>matches(e,mode));
    cause.hidden=mode!=="unknown";
    causeActions.replaceChildren();
    if(!cause.hidden){
      const counts=new Map(),selected=restore?.cause ?? cause.value;
      for(const entry of shown){
        entry.causes=new Set();
        for(const f of entry.rules) if(f.result==null){
          for(const reason of f.causes?.size?f.causes:[f.reason || f.label]) entry.causes.add(reason);
        }
        for(const reason of entry.causes) counts.set(reason,(counts.get(reason)||0)+1);
      }
      cause.replaceChildren(new Option("All open triggers",""));
      const ranked=[...counts].sort((a,b)=>b[1]-a[1]);
      for(const [reason,n] of ranked) cause.add(new Option(count(n)+" · "+reason,reason));
      if(counts.has(selected)){
        cause.value=selected;
        shown=shown.filter(e=>e.causes.has(selected));
      }
      if (ranked.length) {
        causeActions.append(text("small","Most common unresolved causes"));
        for (const [reason,n] of ranked.slice(0,3)) {
          const b=button(count(n)+" · "+reason,()=>{
            cause.value=cause.value===reason?"":reason;
            refresh();
            cause.focus();
          },"node");
          b.setAttribute("aria-pressed",String(cause.value===reason));
          causeActions.append(b);
        }
      }
    }
    const own=shown.filter(e=>e.r.own).length;
    summary.textContent=count(own)+" own · "+count(shown.length-own)+" from Base · "+(mode==="added"?"No lock rule was active or open in the Base profile.":"Locks and open rules may overlap.");
    list.replaceChildren();list.scrollTop=0;
    if(!shown.length)list.append(note(trigger && !records.length?"No clear references found in planned fields.":"No matches in this selection. Change filter or search term."));
    let cursor=0;
    function append(){
      const end=Math.min(rowLimit,shown.length);
      for(;cursor<end;cursor++){
        const {r,rules,blocked,unknown,added}=shown[cursor],i=r.i;
        const f=rules.find(x=>mode==="unknown"?x.result==null && (!cause.value || x.causes?.has(cause.value) || (x.reason || x.label)===cause.value):x.result===true) || rules.find(x=>x.result==null) || rules[0];
        const row=button("",()=>{
          const previous={search:search.value,origin:origin.value,scope:scope.value,cause:cause.value,
            top:list.scrollTop,dialogTop:editor.scrollTop,limit:rowLimit,focus:cursorIndex};
          editor.close();
          openPage(pathTo(i.page),i,()=>conditionReport(trigger,mode,previous));
          if(matchMedia("(max-width:1120px)").matches)showPanel("withDetails");
        },"auditRow");
        const cursorIndex=cursor;
        const label=text("strong",i.name+" · "+displayValue(i.q,planned(i)));
        const status=text("span",(r.own?"Own":"Base")+" · "+(added?"Newly blocked":blocked?"Blocked":unknown?"Open":"No lock")+(blocked && unknown?" + open":""),blocked?"warn":"meta");
        const drivers=Array.from(f.inputs||[],x=>x.name+" = "+displayValue(x.q,planned(x))).join(" · ");
        const detail=[f.label,f.result==null?f.reason||"unknown":f.result?"matches":"does not match",drivers].filter(Boolean).join(" · ");
        row.append(label,status,text("span",i.path+(r.caution?" · "+r.caution:""),"meta"),text("span",detail,"explainRule"));
        list.append(row);
      }
      if(cursor<shown.length){
        const more=button("Show more",()=>{more.remove();rowLimit+=60;append();},"action");list.append(more);
      }
    }
    append();
  }
  search.oninput=refresh;
  panel.append(note(trigger?"Only rules with a clear reference to this setting. Other conditions may also apply.":"Simulation · "+count(evaluated)+" Plan values, of which "+count(unconditional)+" no recognized rule. One reconstructed path per field. Visibility on device open."),search,controls,tabs,causeActions,summary,list);
  if(missing)panel.prepend(text("p","Base profile missing. Only own entries are available.","note warn"));
  if(active.eco && !trigger)panel.append(note("Check ECO Plan target from image 110 separately without a clear field."));
  editor.append(panel);
  actions.append(button("Close",()=>editor.close(),"action"));
  if(restore) {
    search.value=restore.search;origin.value=restore.origin;scope.value=restore.scope;
  }
  refresh();
  const previous=restore;restore=undefined;
  open(previous?list.querySelectorAll(".auditRow")[previous.focus]:search);
  if(previous){list.scrollTop=previous.top;editor.scrollTop=previous.dialogTop;}
}

function planDependencies(panel,item) {
  const {findings,dependencies,blocked,unknown}=planRules(item,routeFor(item.page));
  if(!findings.length) return;
  const box=text("details",undefined,"access");
  box.open=blocked;
  box.append(text("summary",blocked?"Check Plan · Condition met":unknown?"Dependencies · partially open":"Dependencies · no lock detected",blocked?"warn":""));
  box.append(note("Simulation with Custom including Base profile. Visibility on device remains unverified."));
  for(const f of findings) {
    const row=note(f.label+" · "+(f.result==null?"unknown":f.result?"matches":"does not match"));
    if(f.rule) row.title=f.rule;
    if(f.reason) row.append(text("span",f.reason,"ruleReason"));
    if(f.result===true && f.inputs?.size) row.append(text("span",[...f.inputs].map(i=>i.name+" = "+displayValue(i.q,planned(i))).join(" · "),"ruleReason"));
    if(expert && f.rule) row.append(text("code",f.rule,"ruleReason"));
    box.append(row);
  }
  for(const dep of dependencies) {
    const origin=overridden(dep)!=null?"Own":inherited(dep)!=null?"Base":"Open";
    const b=button(dep.name+" · "+displayValue(dep.q,planned(dep))+" · "+origin+"  ›",()=>openPage(pathTo(dep.page),dep),"node hi");
    b.title=dep.path;box.append(b);
  }
  panel.append(box);
}

function menuDetail(item) {
  const panel=$("inspector"), {name,fw,q,m,form,link,row,page,alternatives} = item;
  const dest=menu.pages[row.target];
  const type = q ? q.kind+" · "+hex(q.id) : link ? (dest?"Reference":"Link / action")+" · "+hex(link.id) :
    row.caption ? "Image text" : "Multiple candidates";
  const path = listing() ? item.path : routeName(menu.pages,trail);
  const dismiss=button("×",closePanels,"close dismiss");
  dismiss.setAttribute("aria-label","Close details");
  const heading=text("div",undefined,"detailHeading");
  heading.append(text("small",expert?type:q?"Setting":dest?"Submenu":"Information"),text("h2",name),note(path));
  panel.replaceChildren(dismiss,heading);
  appendHistoricalHelp(panel,item);
  panel.append(button("Copy setting report …",()=>settingReport(item),"libraryLink"));
  if (expert && (q || link)) planDependencies(panel,item);
  if (listing()) panel.append(button("Open menu  ›",()=>openPage(routeFor(page),item),"node hi"));
  if(expert) panel.append(note(shortLabel(m)+"  ·  Form "+hex(form.id)));
  if (listing() && assumedEntry(page.route)) panel.append(note("AMD Overclocking path inferred from screenshots."));
  if (!q) appendSetupNote470(panel,item);
  if (!q && row.observations) {
    panel.append(pictureButton(row.images),pair("Capture",row.observations[0].text));
    if (ecoRow(item)) {
      panel.append(text("p","ECO Mode limits CPU power consumption. The image help mentions 65 W and 105 W. The capture shows Auto.","explain"),
        note("Static selection is missing for this form. Profile value and default are unknown. The identically named CBS setting is separate."));
      if(draft()) panel.append(button(draft().eco?"Change target · "+draft().eco:"Plan target",()=>editEco(item),"action primary"));
      const cbs=menu.items.find(i=>i.q?.name==="ECO Mode" && i.row.images?.includes(68));
      if(cbs) panel.append(button("View ECO Mode in AMD CBS  ›",()=>openPage(pathTo(cbs.page),cbs),"node hi"));
    } else if(row.candidates) {
      panel.append(note("Multiple firmware questions match the image row. Only matching labels at the same location are shown. Edit via the respective firmware question."));
    } else panel.append(note("Only the image value is known. No clear firmware question."));
    if(!expert) return;
  }
  if (q) {
    if(expert && draft() && ruleSource(m,q.id)===item && editable(q)) panel.append(button("Affected Plan values  ›",()=>conditionReport(item),"libraryLink"));
    valuePanel(panel,item);
    if (expert) {
      if(filter==="advice" || setupNote470(item))guidance(panel,item);
      accessDetails(panel,routeFor(page));
      if (q.help) panel.append(text("p",q.help));
    } else {
      guidance(panel,item,false);
      if (row.dimmed) panel.append(note("This row is grayed out in the capture."));
      if (!row.images) panel.append(note("Only confirmed in firmware. Visibility unknown."));
      if (variants(m)) panel.append(note("Active AMD variant unknown."));
      if (q.conditions.length || routeLinks(routeFor(page)).some(i=>i.link?.conditions.length))
        panel.append(note("Availability is conditional. Details are in expert mode."));
      return;
    }
  } else if (expert) accessDetails(panel,routeFor(page));
  if (!expert && dest) {
    panel.append(button(isReturn(item)?"‹  Back to form":"Open submenu  ›",()=>follow(item),"action primary"));
    if (dest.normal.length) {
      const preview=group(panel,"In submenu");
      for(const field of dest.normal.slice(0,6)) preview.append(button(field.name,()=>{
        const route=routeFor(page),loop=route.findIndex(step=>step.id===dest.id);
        openPage(loop<0?extendRoute(route,item):route.slice(0,loop+1),field);
      },"node"));
      if(dest.normal.length>6) preview.append(note("and "+(dest.normal.length-6)+" more entries"));
    }
    if (link?.help) panel.append(text("p",link.help));
    if(row.images) panel.append(pictureButton(row.images));
    if(row.caption) panel.append(note("The target is inferred from the captures."));
    if(row.dimmed) panel.append(note("Access grayed out in capture."));
    return;
  }
  if (row.images) {
    const info=group(panel,"Image match",pictureButton(row.images));
    info.append(note(row.candidates ? "Multiple IFR IDs match the image row. A clear default is unknown." :
      row.caption ? dest ? "Image 13 shows the menu item. Image 85 supports the inferred entry in AodSetupRpl, form 0x0098." :
      "Recorded as image text only. IFR assignment remains open." :
      "The label is visible in the image. Assignment to the IFR ID is a hypothesis."));
    if (row.dimmed) info.append(text("p","Grayed out in image.","warn"));
    for (const other of alternatives) {
      const title=hex(other.id)+"  "+other.name;
      info.append(other.kind ? button(title,()=>openExplorer(fw,other),"node") : note(title));
    }
  } else panel.append(note("Firmware only · no clear image evidence for this entry."));
  if (variants(m)) panel.append(note("The active AMD variant is unknown."));
  if (q) {
    const tech=text("details",undefined,"access");
    tech.append(text("summary",q.conditions.length?"Direct conditions and firmware":"Firmware and source"),button("Open in Explorer  ›",()=>openExplorer(fw,q),"node hi"));
    detailFields(item,tech);
    panel.append(tech);
    return;
  }
  if (dest) {
    const target=group(panel,"Menu target",pair("Form",formLabel(dest.form)),
      pair(shortLabel(dest.m),hex(dest.form.id)),note(dest.images.length ? imageLabel(dest.images) : "Firmware only · no own image"));
    target.append(button(isReturn(item)?"‹  Back to form":"View submenu  ›",()=>follow(item),"node hi"));
  } else if (link) {
    panel.append(note(item.unclear ? "The target is missing or ambiguous. The link is not opened." :
      item.self ? "Self-reference. The Workbench performs no BIOS actions." : "No navigation. The Workbench performs no actions."));
  }
  if (!link) return;
  if (link.help) panel.append(text("p",link.help));
  if (!expert) return;
  if (link.conditions.length) directConditions(panel,item,link);
  const source=group(panel,"BIOS "+version+" · Source",pair("ROM · LZMA",hex(m.section)),pair("IFR · Unpacked",hex(link.source)),
    note("FormSet GUID"),text("code",m.guid));
  if (link.target!=null) source.append(pair("Target ID",hex(link.target)));
  if (link.guid) source.append(note("Target GUID"),text("code",link.guid));
}
send("load");

