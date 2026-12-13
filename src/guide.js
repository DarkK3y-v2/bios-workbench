"use strict";

// Editorial guidance. Only attach it to the hash-bound 4.70 observations.
const references={
  cpu:["Ryzen 9 9950X3D · Specification","www.amd.com/en/products/processors/desktops/ryzen/9000-series/amd-ryzen-9-9950x3d.html"],
  expo:["EXPO · Memory overclocking","www.amd.com/en/products/processors/technologies/expo.html"],
  boost:["Precision Boost 2 · CPU PB2","www.amd.com/en/resources/support-articles/faqs/CPU-PB2.html"],
  tuning:["Ryzen Master · CPU, Tuning section","docs.amd.com/r/en-US/68886-ryzen-master-user-guide/CPU"],
  check:["System stability · TS-TIPS","www.amd.com/en/resources/support-articles/faqs/TS-TIPS.html"]
};
const guides=[
  {fields:[[123,"Fast Boot"]],
    help:"Fast Boot starts the selected boot device with fewer devices initialized during startup.",
    advice:"Use the default for normal startup. If a device is missing before Windows loads, compare a boot with Fast Boot disabled.",
    benefit:"Skipping initialization may shorten startup.",cost:"Some devices may become available later.",check:"Compare cold starts with the same USB devices connected. The firmware excludes BBS boot options.",refs:[]},
  {fields:[[19,"Deep Sleep"]],
    help:"This changes standby power use when the PC is shut down or hibernating.",
    advice:"Keep Disabled for compatibility unless reducing standby power is your priority.",
    benefit:"Enabling it can reduce power use while the PC is off.",cost:"Standby-powered accessories may stop working.",check:"Check your USB power needs in S5 and test the wake methods you use.",refs:[]},
  {fields:[[19,"USB Power delivery in Soft Off state (S5)"]],
    help:"Controls USB power after a full shutdown (S5).",
    advice:"Leave it disabled unless an accessory needs power while the PC is off.",
    benefit:"Powered ports can keep compatible accessories charging.",cost:"This draws standby power and may keep lights on.",check:"Check Deep Sleep and test the specific port after shutdown.",refs:[]},
  {fields:[[19,"Restore on AC/Power Loss"]],
    help:"Chooses whether the PC starts by itself when electricity returns after a power outage.",
    advice:"Choose Power Off for a desktop you start manually.",
    benefit:"Avoids unattended startup.",cost:"Remote access stays unavailable until someone starts the PC.",check:"Consider whether any services need to restart unattended.",refs:[]},
  {fields:[[16,"Onboard LAN"]],
    help:"Controls the wired network adapter built into the motherboard.",
    advice:"Leave it enabled if you use Ethernet or keep it as a fallback.",
    benefit:"Windows can use the built-in adapter.",cost:"Disabling it removes this wired connection and can interrupt remote access.",check:"Confirm which adapter carries your network connection.",refs:[]},
  {fields:[[15,"Above 4G Decoding"]],
    help:"Allows compatible PCIe devices to use address space above the 4 GB boundary.",
    advice:"Keep the firmware default for a modern 64-bit configuration.",
    benefit:"Makes more address space available for PCIe devices.",cost:"Legacy devices may have compatibility limits.",check:"Review Re-Size BAR and the MMIO limit together. This does not add RAM.",refs:[]},
  {fields:[[15,"Re-Size BAR Support"]],
    help:"Allows compatible PCIe hardware to change the size of the memory region visible to the CPU.",
    advice:"Start with the firmware default. Confirm support in your graphics driver.",
    benefit:"Some games benefit from access to larger regions of graphics memory.",cost:"Performance varies by game and driver.",check:"Check GPU support and Above 4G Decoding. Compare frame times in the same scene.",refs:[]},
  {fields:[[28,"Global C-state Control"]],
    help:"Controls idle states for the processor and its data fabric.",
    advice:"Start with Auto for everyday use.",
    benefit:"Deeper idle states can lower power consumption at light load.",cost:"Returning from idle may add latency.",check:"Compare idle power and responsiveness under the same background load.",refs:["cpu"]},
  {
    fields:[[3,"Gaming Mode"]],
    help:"According to the firmware, Gaming Mode can disable one of the two chiplets or the additional SMT threads.",
    advice:"Plan Disabled first for mixed use.",
    benefit:"All 16 cores and up to 32 threads remain available for parallel tasks, unless other options restrict them.",
    cost:"Individual games may benefit from a different thread distribution. No blanket gain is proven.",
    check:"Check SMT as well. Compare the same game and a typical workload separately.",refs:["cpu"]
  },
  {
    fields:[[14,"SMT Mode"],[31,"SMT Control"],[88,"SMT Control"]],
    help:"SMT lets a processor core handle two task streams simultaneously. The 9950X3D thus offers up to 32 logical processors.",
    advice:"Select Auto as the starting point for gaming and productive work.",
    benefit:"Parallel programs can use both threads of a core.",
    cost:"Threads share resources. The effect depends on the application.",
    check:"Check Gaming Mode and the other SMT entries. Their priority is unknown. The firmware mentions a full power cycle for reactivation.",refs:["cpu"]
  },
  {
    fields:[[14,"AVX512"],[29,"AVX512"]],
    help:"AVX512 provides programs with vector instructions that let them process large amounts of data in a single step.",
    advice:"Keep support available for compatible programs.",
    benefit:"The 9950X3D supports these instructions. Suitable compute tasks can benefit.",
    cost:"Without matching software there is no advantage. Disabling can affect programs that expect these instructions.",
    check:"Check both menu locations separately. Which one wins with conflicting values is open.",refs:["cpu"]
  },
  {
    fields:[[3,"DRAM Frequency"],[6,"DRAM Profile Setting"]],
    help:"The data rate determines how many transfers the memory performs per second. An EXPO profile bundles data rate, timings, and voltages.",
    advice:"For a stability comparison, first establish a baseline without EXPO and with automatic data rate.",
    benefit:"This isolates the effect of the memory profile. EXPO can then increase bandwidth.",
    cost:"Image 3 shows DDR5-6000. AMD lists DDR5-5600 for two modules and DDR5-3600 for four modules for this processor. Overclocking can cause errors and affect the manufacturer warranty.",
    check:"Module count and kit are user-provided. Check configuration, profile, and memory stability together. The abbreviated EXPO line in image 6 does not confirm a specific profile code.",refs:["cpu","expo","check"]
  },
  {
    fields:[[56,"Memory Context Restore"]],
    help:"When enabled, the BIOS tries to avoid re-running memory training at startup.",
    advice:"Resolve memory stability first, then optimize startup time.",
    benefit:"Reused training data can shorten startup.",
    cost:"A fast startup does not prove stability. Memory changes complicate troubleshooting.",
    check:"Compare cold starts and restarts with an unchanged memory profile. DDR5-6000 in image 3 is a historical finding.",refs:["expo","check"]
  },
  {
    fields:[[28,"Core Performance Boost"]],
    help:"The automatic boost adjusts the clock to load, temperature, and power and current limits.",
    advice:"Keep Auto as the reference for everyday use.",
    benefit:"Lightly parallelized applications can use available headroom.",
    cost:"Power draw and fan noise can fluctuate more. The maximum boost is not a guaranteed sustained clock.",
    check:"Compare cooling and power under consistent load. Precision Boost Overdrive additionally changes the limits.",refs:["cpu","boost"]
  },
  {
    fields:[[101,"Precision Boost Overdrive"],[101,"PBO Limits"]],
    help:"Precision Boost Overdrive can exceed the usual limits for socket power and current. PPT limits power, TDC sustained current, and EDC peak current.",
    advice:"For a reproducible baseline, plan without extended PBO limits first.",
    benefit:"Temperature and noise become easier to compare across Plans.",
    cost:"Additional sustained power may go unused. Higher limits can increase heat and power draw.",
    check:"Consider cooling, ECO Mode, and CPU Boost Clock Override together. Auto is not proof of specific limits.",refs:["cpu","tuning","boost"]
  },
  {
    fields:[[101,"CPU Boost Clock Override"]],
    help:"This option shifts the upper limit of the dynamic CPU clock. It does not enforce a fixed clock.",
    advice:"Use Disabled as the reference before comparing other boost parameters.",
    benefit:"One fewer variable during testing.",
    cost:"Peak performance may fall short of an individually optimized result. Higher targets can be unstable.",
    check:"PBO, temperature, and load determine whether the clock is reached at all.",refs:["boost","tuning"]
  },
  {
    fields:[[103,"Curve Optimizer"]],
    help:"The Curve Optimizer shifts the CPU voltage-frequency curve. The steps are not direct millivolt values.",
    advice:"Start with Disable as the reference. Do not adopt third-party offset values.",
    benefit:"The baseline helps attribute errors to individual changes.",
    cost:"Potential efficiency gains remain open for now. Excessive reduction can cause computation errors and crashes.",
    check:"Keep PBO and RAM profile constant. Check both load transitions and sustained load. The individual headroom of the cores is unknown.",refs:["tuning","check","expo"]
  },
  {
    fields:[[68,"ECO Mode"]],
    help:"ECO Mode reduces the CPU power limits. A TDP class is not a measurement of the entire PC.",
    advice:"Create a custom ECO comparison plan for quieter operation.",
    benefit:"Lower power limits can reduce heat output and cooling demand.",
    cost:"Performance may be lost during longer multi-core tasks.",
    check:"Compare PBO limits, fan profile, and runtime of your typical tasks with the baseline plan.",refs:["cpu","tuning","boost"]
  },
  {
    fields:[[115,"CPU Fan 1 Setting"],[116,"CPU Fan 2 Setting"],[116,"Chassis Fan 1 Setting"],[117,"Chassis Fan 2 Setting"],[117,"Chassis Fan 3 Setting"]],
    help:"The profile determines how fan speed responds to the selected temperature. Customize allows custom waypoints.",
    advice:"Before switching to a quieter profile, check connectivity, temperature source, and cooling headroom.",
    benefit:"A suitable control curve reduces disruptive speed changes.",
    cost:"Less airflow can raise temperatures and limit automatic boost.",
    check:"Distinguish pumps from fans. The assignment is not known live. Compare temperature and noise under the same load.",refs:["cpu","boost"]
  },
  {
    fields:["LED Mode","Red","Green","Blue","Brightness"].map(name=>[112,name]),
    help:"LED Mode selects the effect. Red, Green, and Blue set the color channels, Brightness the intensity. The Speed row is missing in the Static image.",
    advice:"Keep mode and brightness constant for a color comparison.",
    benefit:"The effect of each color channel can be assessed separately.",
    cost:"The preview on the monitor does not exactly match the LEDs.",
    check:"The profile may contain a Speed value even though it is missing in the Static image. Image 112 is not a current reading.",refs:[]
  }
];
function guideFor(item) {
  if(!item.row.observations || !item.q || !windowsMatches(item.fw) || !/\b9950X3D\b/i.test(device.cpu || "")) return;
  return guides.find(g=>g.fields.some(([n,name])=>item.name===name && item.row.observations.some(o=>o.image===n)));
}
function colorPreview(panel,item) {
  if (!["profiles","bios"].includes(tab) || !item.row.observations.some(o=>o.image===112)) return;
  const channels=["Red","Green","Blue"].map(name=>item.page.normal.find(i=>i.name===name && i.row.observations?.some(o=>o.image===112)));
  if (!channels.every(i=>i?.q)) return;
  const box=text("div",undefined,"palette");
  function sample(label,get) {
    const values=channels.map(get);
    if (!values.every(v=>/^\d+$/.test(v) && Number(v)<=255)) return;
    const hex="#"+values.map(v=>Number(v).toString(16).padStart(2,"0")).join("").toUpperCase();
    const line=pair(label,hex);
    const swatch=text("i",undefined,"swatch");
    swatch.style.backgroundColor=hex;
    line.lastChild.prepend(swatch);
    box.append(line);
  }
  if (tab==="profiles") {
    // Use both sides of this comparison, independently of the BIOS profile picker.
    const from=side=>i=>entries.find(e=>e.q===i.q)?.[side]?.checked;
    if (previousName) sample("Before",from("other"));
    sample("Export",from("sample"));
    box.append(note("RGB preview without effect and brightness."));
    panel.append(box);
    return;
  }
  sample("Image 112",pictureValue);
  sample("Profile *",profileValue);
  if (channels.some(i=>planned(i)!=null)) {
    sample(channels.every(i=>planned(i)!=null)?"Plan":"Plan + Profile *",i=>planned(i)??profileValue(i));
  }
  box.append(note("RGB preview without effect and brightness. For ’Plan + Profile’ the export adds missing channels."));
  panel.append(box);
}
function personalAdvice(g,h){
  const [image]=g.fields[0];
  const memory=g.fields.some(([n])=>n===6 || n===56);
  const hints=[];
  if(memory){
    if(h.modules || h.ram) hints.push([h.modules && h.modules+"× DIMM",h.ram].filter(Boolean).join(" · "));
    if(h.modules==="2" || h.modules==="4") hints.push("AMD lists DDR5- for this configuration"+(h.modules==="2"?"5600":"3600")+". Check the specific kit separately.");
  }
  if([28,68,101,103,115].includes(image) && h.cooling) hints.push("Cooling · "+h.cooling);
  if(image!==112) hints.push({
    balanced:"Balanced · Check runtime and noise under the same everyday load.",
    gaming:"Gaming · Compare frame times in the same game segment with identical graphics settings"+(h.gpu?" ("+h.gpu+")":"")+".",
    quiet:"Quiet · Compare noise and temperature at the same load and room temperature.",
    speed:"Performance · Measure the runtime of your most important task multiple times and check for errors.",
    stable:"Stability · Change only one value per test and compare cold boot, restart, and sustained load.",
    eco:"Efficiency · Compare the energy used for the same completed task along with its runtime."
  }[h.goal]);
  return hints;
}
function relatedPlan(advice,item,g) {
  if(tab!=="bios" || !draft()) return;
  const image=g.fields[0][0];
  const memory=[3,56].includes(image) && g.fields.some(([n])=>n===6 || n===56);
  if(!memory && ![68,101,103].includes(image)) return;
  const fields=memory?[[3,"DRAM Frequency"],[6,"DRAM Profile Setting"],[56,"Memory Context Restore"]]:
    [[101,"Precision Boost Overdrive"],[101,"PBO Limits"],[68,"ECO Mode"],[110,"ECO Mode"]];
  const links=text("details");
  links.append(text("summary","Review together in Plan"));
  for(const [n,name] of fields){
    const hits=menu.items.filter(i=>i.name===name && i.row.observations?.some(o=>o.image===n));
    if(hits.length!==1 || hits[0]===item) continue;
    const target=hits[0],value=planned(target);
    const label=n===110?"ECO · Planning goal":n===68?"ECO · AMD CBS":name;
    const b=button("",()=>openPage(pathTo(target.page),target),"node");
    b.append(text("b",label),text("span",value==null?"unknown":target.q?displayValue(target.q,value):value));
    b.title=target.path+" › "+name;
    links.append(b);
  }
  if(links.childElementCount<2) return;
  links.append(note(memory?"Change only one variable per comparison. Record boot time and errors across multiple cold boots.":
    "Assess CBS and the goal from image 110 separately. The ranking with PBO is unknown. Compare runtime and temperature for the same task."));
  links.append(button("Save state with note …",revisionDialog,"libraryLink"));
  advice.append(links);
}
function guidance(panel,item) {
  const g=guideFor(item),q=item.q;
  const defs=defaultsOf(q),valid=defs.length===1 && validValue(q,defs[0]);
  const box=text("div",undefined,"defaultInfo");
  box.append(text("small","Firmware default"),text("strong",valid?displayValue(q,defs[0]):defs.length?"Not uniquely verified":"Not specified"));
  if(tab==="bios" && planned(item)!=null && valid)
    box.append(note(planned(item)===defs[0]?"Your plan matches this default.":"Your plan differs · "+displayValue(q,planned(item))));
  if(valid && displayValue(q,defs[0])==="Auto")box.append(note("Auto lets the firmware decide. The resulting value is unknown."));
  panel.append(box,text("small","What it does"));
  if (!g) {
    if(item.q.help) panel.append(text("p",item.q.help,"original"),note("Source · Firmware help"));
    else panel.append(note("The firmware contains no help for this setting."));
    panel.append(note("No hardware-specific recommendation has been verified for this setting."));
    return;
  }
  colorPreview(panel,item);
  panel.append(text("p",g.help,"explain"));
  const advice=text("div",undefined,"advice");
  advice.append(text("small","Recommendation · 9950X3D"),text("p",g.advice));
  advice.append(text("small","Expected effect"),text("p",g.benefit),text("small","Trade-off"),text("p",g.cost));
  const hints=g.refs.length?personalAdvice(g,hardware):[];
  if(hints.length) advice.append(text("small","Your test goal · custom input"),...hints.map(h=>note(h)));
  relatedPlan(advice,item,g);
  const more=text("details");
  more.append(text("summary","What to check & sources"));
  for (const [label,body] of [["Check",g.check]]) {
    more.append(text("strong",label),text("p",body));
  }
  more.append(text("strong","Basis"),note("Workbench guidance · based on firmware "+item.fw.version+" · "+item.form.name+" · "+imageLabel(item.row.images)));
  for (const ref of g.refs) {
    const [label,url]=references[ref];
    more.append(note("AMD · "+label),text("span","https://"+url,"url"));
  }
  advice.append(more);
  panel.append(advice);
  if (item.q.help) {
    const original=text("details",undefined,"access");
    original.append(text("summary","Original firmware help"),text("p",item.q.help,"original"));
    panel.append(original);
  }
}
