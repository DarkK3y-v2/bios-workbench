"use strict";

// Editorial guidance. Only attach it to the hash-bound 4.70 observations.
const references={
  cpu:["Ryzen 9 9950X3D · Specification","www.amd.com/en/products/processors/desktops/ryzen/9000-series/amd-ryzen-9-9950x3d.html"],
  expo:["EXPO · Memory overclocking","www.amd.com/en/products/processors/technologies/expo.html"],
  boost:["Precision Boost 2 · CPU PB2","www.amd.com/en/resources/support-articles/faqs/CPU-PB2.html"],
  tuning:["Ryzen Master · CPU, Tuning section","docs.amd.com/r/en-US/68886-ryzen-master-user-guide/CPU"],
  check:["System stability · TS-TIPS","www.amd.com/en/resources/support-articles/faqs/TS-TIPS.html"]
};
const asrockSetupGuide="https://download.asrock.com/Manual/Software/AMD%20X870/Software_BIOS%20Setup%20Guide_English.pdf";
const amdRaidGuide="https://www.amd.com/content/dam/amd/en/documents/processor-tech-docs/user-guides/53987_1.pdf";
const raidFormSet="aa5d54a2-59c8-458b-80d8-e41944ad1d99";
const raidFormHelp={
  0x130:"Selects a disk in the conversion dialog. Changing its RAID metadata can make existing data inaccessible.",
  0x131:"Selects a disk in the conversion dialog. Changing its RAID metadata can make existing data inaccessible.",
  0x140:"Selects a disk for RAID initialization. Initializing a disk can erase data.",
  0x141:"Selects a disk for RAID initialization. Initializing a disk can erase data.",
  0x211:"Selects a physical disk for the array being configured.",
  0x212:"Selects a physical disk for the array being configured.",
  0x213:"Selects a physical disk for the array being configured.",
  0x214:"Selects a physical disk for the array being configured.",
  0x215:"Confirms creation of an array using the selected disks. Creating an array can make existing data inaccessible.",
  0x221:"Selects the array whose details or associated disks are shown.",
  0x222:"An array detail or member disk row. The firmware fills in the actual values and disk identities at runtime.",
  0x224:"Selects a disk to manage as a dedicated spare for this array.",
  0x225:"Confirms the pending dedicated spare assignment or removal.",
  0x230:"Selects an array for deletion. Deleting an array can make the stored data inaccessible.",
  0x231:"Confirms the pending array deletion. The selected array's data may become inaccessible.",
  0x240:"An array property shown by the firmware for the selected array."
};
const photographedRowHelp={
  11:{"Processor DQ drive strengths":"Controls electrical drive strength on processor memory data lines. The capture does not identify which of the matching firmware fields is active."},
  13:{"AMD Overclocking":"Opens AMD's processor tuning menus. The captured label is clear. The matching CPU-specific firmware entry remains inferred."},
  26:{
    "PCIe/GFX Lanes Configuration":"Controls how PCIe graphics lanes are allocated. The capture does not resolve the board-specific field or actual lane wiring.",
    "PCIe x16 Link Speed":"Selects the link speed policy for the x16 graphics slot. The negotiated speed also depends on the device and hardware."
  },
  85:{
    "Accept":"Continues past the warning into the AMD Overclocking menu.",
    "Decline":"Leaves the AMD Overclocking warning without continuing into the tuning menu."
  },
  88:{
    "CCD 00 Bit Map Down Core Control":"Controls which cores on chiplet CCD 00 can be disabled. The capture does not establish a writable field or the bit layout.",
    "CCD 01 Bit Map Down Core Control":"Controls which cores on chiplet CCD 01 can be disabled. The capture does not establish a writable field or the bit layout.",
    "Bit Map Down Core Discard Changes":"Discards pending core selection changes within this menu.",
    "Bit Map Down Core Apply Changes":"Applies the pending core selection changes within this menu. The capture does not establish which cores would be enabled afterward."
  },
  112:{
    "Apply to all channel":"Applies the current LED setup across the channels addressed by this firmware menu. Their physical mapping is unverified.",
    "Save current data to MCU":"Saves the current LED configuration to the controller referenced by the BIOS. The capture does not show how or when that controller reloads the settings."
  },
  117:{"Chassis Fan 2 Temp Source":"Chooses the temperature reading used to control Chassis Fan 2. The captured label matches multiple firmware fields."},
  118:{
    "AIO_PUMP Control Mode":"Selects the electrical control mode for the AIO_PUMP header. The matching internal field remains ambiguous.",
    "AIO_PUMP Setting":"Selects the output profile for the AIO_PUMP header. Check the connected hardware before changing its profile.",
    "AIO_PUMP Temp Source":"Selects which temperature reading drives a temperature-based AIO_PUMP profile. The matching internal field remains ambiguous."
  },
  123:{"Launch Storage OpROM Policy":"Controls which storage option ROM type the firmware can launch in the compatibility menu. The capture does not determine the matching internal field."}
};
const isReference470=fw=>fw.archive==="2284986def8e6df49058212c751f8b0e946d4c72222ef6e437033d13bc1eae41";
const historicalHelp470=JSON.parse($("historicalHelp470").textContent);

function historicalHelpFor(item) {
  if (!isReference470(item.fw)) return [];
  const {row}=item;
  const key=row.question!=null?"q"+row.question:row.link!=null?"l"+row.link:"c"+row.caption;
  return (row.images || []).flatMap(image=>(historicalHelp470[image] || [])
    .filter(entry=>entry.row===key).map(entry=>({...entry,image})));
}

function appendHistoricalHelp(panel,item) {
  const entries=historicalHelpFor(item);
  if (!entries.length) return;
  const box=text("details",undefined,"access");
  box.append(text("summary","Historical BIOS help"));
  for (const entry of entries) {
    box.append(note("Image "+entry.image+" · "+(entry.firmwareMatch?"Text matches firmware help":"Reference transcription · check against the image")),
      text("p",entry.text,"original"));
    if (item.fw.archive===menu?.fw.archive) box.append(pictureButton([entry.image]));
  }
  panel.append(box);
}

function settingReport(item) {
  const {q,link,fw}=item;
  const path=tab==="bios" && !listing()?routeName(menu.pages,trail):item.path;
  const {actions,open}=beginDialog("Copy setting report","BIOS "+fw.version);
  const output=text("textarea");output.className="settingReport";output.readOnly=true;
  output.setAttribute("aria-label","Setting report");
  const status=note("");status.setAttribute("role","status");
  const include=text("input");include.type="checkbox";
  const eligible=tab==="bios" && q && q.kind!=="Password";
  function update(){
    const lines=[
      item.name,"BIOS "+fw.version+" · "+path,
      "Archive SHA-256 "+fw.archive,
      (q || link)?"Form "+hex(item.form.id)+" · Entry "+hex((q||link).id):"Historical row · firmware field unresolved"
    ];
    if (item.row.images?.length) lines.push("Capture "+imageLabel(item.row.images));
    if (eligible && include.checked) {
      lines.push("Configured from import: "+displayValue(q,profileValue(item)),
        "Firmware default: "+defaultLabel(q),
        "Custom plan: "+displayValue(q,planned(item)));
    }
    output.value=lines.join("\n");
  }
  include.onchange=update;
  if(eligible) {
    const label=text("label",undefined,"check");
    label.append(include,"Include Configured, Default and Custom values");
    editor.append(label);
  }
  update();
  editor.append(output,status);
  actions.append(button("Close",()=>editor.close(),"action"),button("Copy",()=>{
    output.focus();output.select();
    status.textContent="Text selected. Press Ctrl + C to copy.";
    try { if (document.execCommand("copy")) status.textContent="Copied."; } catch {}
  },"action primary"));
  open(output);
}
// Form and entry IDs below belong to Setup in the captured 4.70 archive.
const setupNotes470={
  0x2b32:{
    0xf3:["Selects the firmware's named 105 W power profile. It is separate from the ECO Mode entries under Advanced.","Compare one power-limit change at a time. Use the same workload to check runtime and temperatures."],
    0x2aea:["Lowers the processor temperature limit used for throttling.","Keep the existing limit as a baseline if you are comparing cooling or boost behavior."],
    0x2b24:["Opens the memory profile selection, including any profiles the firmware detects on the installed kit.","Record the selected profile before comparing memory speed or boot behavior."],
    0x2b28:["Exports a user profile from the BIOS to USB. The resulting file represents a saved configuration.","Save a separately labelled copy before updating the BIOS or experimenting with a new plan."],
    0x2b29:["Loads a saved user profile from USB in the BIOS.","Check the board, firmware version and file origin before relying on a saved profile."]
  },
  0x2722:{
    0x48:["Opens processor settings such as threading and CPU instruction support."],
    0x49:["Opens PCIe platform settings, including address space options."],
    0x4b:["Opens storage controller and device settings."],
    0x4c:["Opens system power, standby and wake settings."],
    0x4f:["Opens firmware settings for trusted computing. The menu may depend on the platform state."],
    0x52:["Opens AMD Common BIOS Settings. The active CPU-specific branch depends on firmware conditions."],
    0x5a:["Selects the page that opens when entering the firmware setup.","Choose the page you use most often. This setting changes setup navigation."],
    0x5b:["Selects the resolution of the firmware setup. Auto can use 1920 × 1080 on a compatible display.","If setup is hard to view, inspect the display and connection before changing this option."]
  },
  0x2723:{
    0x5d:["Selects the processor's firmware TPM, a supported SPI TPM, or no TPM.",
      "Keep the configuration your operating system expects. Check disk encryption and recovery requirements before changing the TPM selection."]
  },
  0x2b37:{
    0x112:["Controls a compatibility workaround for operating systems that cannot take ownership of the xHCI USB controller themselves.",
      "Use the existing setting as a baseline unless you are troubleshooting a specific USB startup problem."]
  },
  0x2726:{
    0x6a:["Opens the motherboard LED controls for effects, colors and brightness."],
    0x6b:["Opens firmware tools for erasing supported storage media. Erasure may be irreversible."],
    0x2b1f:["Opens ASRock's firmware-update utility in BIOS. This tool is separate from inspecting a firmware archive in Workbench."],
    0x6c:["Controls the ASRock driver installation prompt in Windows. The installer needs an internet connection to fetch drivers.","Keep it enabled if you want the prompt. Disable it if you already manage drivers yourself."]
  },
  0x2b38:{
    0x27a2:["Sets how quickly the CPU fan speeds up after temperature increases.","Compare temperature response and noise with the same workload."],
    0x27a9:["Sets how quickly the CPU fan slows down after temperature decreases.","Compare repeated short bursts of activity to assess audible speed changes."],
    0x27b8:["Selects the operating role of the CPU_FAN2 header.","Match the role to the device physically connected to that header."],
    0x27c8:["Selects the control mode for the fan on CPU_FAN2.","Check the fan and header documentation before choosing DC or PWM."],
    0x275d:["Selects the temperature sensor used to control CPU Fan 2.","Choose a sensor that tracks the component this fan actually cools."],
    0x2ae6:["Opens the BIOS fan control interface."],
    0x27fc:["Starts the firmware's fan tuning utility. Header behavior depends on what is connected."]
  },
  0x2b3a:{
    0x11f:["Sets the supervisor password for entering and managing firmware setup."],
    0x120:["Sets the user password for firmware setup. The permitted actions depend on the firmware's access policy."],
    0x2b3b:["Opens Secure Boot settings, including mode and key management."]
  },
  0x28ce:{
    0x28cf:["Controls Secure Boot enforcement for compatible UEFI startup. The configured toggle alone does not establish that enforcement is active.","Check the operating system's Secure Boot status separately."],
    0x28d0:["Standard uses the firmware's standard key policy. Custom exposes key and policy controls.","Keep Standard unless you maintain your own Secure Boot key policy."],
    0x28d1:["Installs the firmware's default Secure Boot keys. This action changes the platform's trust configuration."],
    0x28d2:["Clears Secure Boot variables and moves the firmware into Setup Mode after reboot. This changes which boot components can be trusted."],
    0x28d6:["Opens advanced management for the Secure Boot trust databases and keys."],
    0x28d7:["Opens policy settings for how the firmware handles UEFI images during startup."]
  },
  0x2b39:{
    0x2822:["Enables the Compatibility Support Module for legacy boot components.","For an existing UEFI installation, preserve its working boot mode unless you have a specific legacy requirement."],
    0x136:["Chooses the option ROM policy for booting from the network.","Check the protocol your provisioning environment requires before altering the policy."],
    0x137:["Sets the wait for the firmware setup key during startup.","Allow more time if entering setup is difficult."],
    0x138:["Sets the initial Num Lock state during startup."],
    0x139:["Controls the full-screen logo displayed during startup."],
    boot:["Shows the first boot entry in the historical capture. Boot entries depend on installed devices and saved firmware configuration."]
  },
  0x2b3c:{
    0x146:["Saves pending firmware setup changes and exits setup.","Review your planned changes before saving at the machine."],
    0x147:["Exits the firmware setup and abandons pending changes."],
    0x148:["Abandons pending changes while staying in the firmware setup."],
    0x149:["Loads the firmware's default configuration into setup. Saving afterward can replace multiple existing settings.","Keep a record of the working configuration before loading defaults."],
    0x14a:["Starts an EFI Shell from a compatible filesystem device."]
  }
};
function setupNote470(item) {
  const {fw,m,form,row,q,link}=item;
  if (!isReference470(fw)) return;
  const guid=m.guid.toLowerCase();
  for (const image of row.images || []) {
    const help=photographedRowHelp[image]?.[item.name];
    if (help) return [help];
  }
  if (q?.name && !q.help?.trim()) {
    if (guid===raidFormSet && raidFormHelp[form.id]) return [raidFormHelp[form.id]];
    if (guid==="4d20583a-7765-4e7a-8a67-dcde74ee3ec5" && form.id===1 && q.id===1)
      return ["Supplies the display name for a firmware HTTP Boot entry. The network endpoint is configured separately."];
    if (guid==="7b59104a-c00d-4158-87ff-f04d6396a915" && form.id===0x2722 && ["Red","Green","Blue"].includes(item.name))
      return ["Sets one color component of the BIOS setup text color. This is separate from the motherboard LED controls."];
    if (guid==="7b59104a-c00d-4158-87ff-f04d6396a915" && form.id===0x2ae5 && q.id===0xdc)
      return ["Sets the speed parameter of the LED effect. The historical Static mode capture does not show this field."];
  }
  if (guid==="c03209ed-5f4b-4631-bd03-8ed627cd9daf" &&
      q?.id===0x7034 && form.id===0x7004 && q.name==="IOMMU" && row.images?.includes(58)) {
    return ["Controls I/O memory address translation for devices that perform direct memory access.",
      "Check the requirements of your operating system or virtualization setup before changing this setting."];
  }
  if (guid!=="7b59104a-c00d-4158-87ff-f04d6396a915") return;
  if (form.id===0x2b38 && q?.kind==="Numeric" && !q.help?.trim()) {
    if (/^Temperature [1-4]$/.test(q.name))
      return ["Sets a temperature point on the custom curve for this header. The paired duty field sets the output at this point."];
    if (/^Fan Duty for Temperature [1-4]\(%\)$/.test(q.name))
      return ["Sets the output percentage associated with the corresponding temperature point on the custom curve.","Check the connected device's rated control range first. A duty percentage alone does not establish a fan speed."];
    if (q.name==="Critical Temperature")
      return ["Sets the critical temperature point for this header's curve. The firmware help does not specify the exact response at that point."];
  }
  if (!row.images?.length) return;
  const id=(q || link)?.id ?? (row.caption==="Boot Option #1"?"boot":undefined);
  return setupNotes470[form.id]?.[id];
}
function appendSetupNote470(panel,item) {
  const entry=setupNote470(item);
  if (!entry) return false;
  panel.append(text("p",entry[0],"explain"));
  if (entry[1]) panel.append(text("h3","Workbench guidance","settingSectionTitle"),note(entry[1]));
  const evidence=item.row.images?.length ? imageLabel(item.row.images)+" · " : "";
  const mapped=item.q || item.link;
  panel.append(note("Basis · BIOS 4.70 · "+evidence+(mapped?"firmware definition":"historical menu context")));
  const raid=item.m.guid.toLowerCase()===raidFormSet;
  if (raid || [0x2722,0x2723,0x2726,0x2b37,0x2b38,0x2b3a,0x28ce,0x2b39,0x2b3c,0x7004,0x12].includes(item.form.id)) {
    panel.append(raid?sourceLink("AMD RAID user guide",amdRaidGuide):sourceLink("ASRock setup guide",asrockSetupGuide));
    const status=text("p",undefined,"note");
    status.id="sourceStatus";
    status.setAttribute("role","status");
    panel.append(status);
  }
  return true;
}

function appendUnnamedFieldNote(panel,item) {
  const {q,fw,m,form}=item;
  if (!isReference470(fw) || !q || q.name?.trim() || q.help?.trim()) return;
  if (m.guid.toLowerCase()==="7b59104a-c00d-4158-87ff-f04d6396a915" && form.id===0x2b3c) {
    if(q.id===0x014d) {
      panel.append(note("Internal SystemAccess operand used in setup access rules. Its live value and source remain unverified."));
      return;
    }
    if(q.id===0x019b) {
      panel.append(note("Internal operand used in AMD CBS path conditions. The archived rules do not identify which branch is active on this system."));
      return;
    }
  }
  panel.append(note("The archive defines this IFR field without a human-readable title or help. Its purpose and runtime value remain unverified."));
}
const guides=[
  {fields:[[123,"Fast Boot"]],
    help:"Fast Boot limits device initialization to the devices the firmware needs for the active boot entry.",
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
    check:"Module details come from Windows when available. Check the kit, profile, and memory stability together. The abbreviated EXPO line in image 6 leaves the profile code unknown.",refs:["cpu","expo","check"]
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
  if(!isReference470(item.fw) || !item.row.observations || !item.q || !windowsMatches(item.fw) ||
      !/\b9950X3D\b/i.test(device.cpu || "")) return;
  return guides.find(g=>g.fields.some(([n,name])=>item.name===name && item.row.observations.some(o=>o.image===n)));
}
function recommendationPriority(item,goal) {
  const name=item.name;
  const fan=/^(CPU|Chassis) Fan/.test(name);
  const memory=/^DRAM |^Memory Context Restore$/.test(name);
  const thermal=/^ECO Mode$|^Precision Boost Overdrive$|^PBO Limits$/.test(name);
  const priority={
    quiet:fan?2:thermal?1:0,
    stable:memory?2:name==="Fast Boot"?1:0,
    eco:thermal?2:/Deep Sleep|C-state|Soft Off/.test(name)?1:0,
    gaming:/Gaming Mode|Re-Size BAR/.test(name)?2:memory?1:0,
    speed:/Boost|PBO|Curve Optimizer/.test(name)?2:memory?1:0
  };
  return priority[goal] || 0;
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
function coolingAdvice(image,h) {
  const fan=[115,116,117].includes(image);
  if (!fan && ![28,68,101,103].includes(image)) return [];
  const type=h.cooling_type;
  const liquid=liquidCooling(type),air=["compact_air","single_tower","dual_tower"].includes(type);
  const label=type?Array.from($("cooling_type").options).find(o=>o.value===type)?.text:"";
  const size=liquid && h.radiator && h.radiator!=="other"?h.radiator+" mm":"";
  const details=[label,size,h.cooling_model,h.cooling].filter(Boolean).join(" · ");
  const hints=details?["Cooling · "+details]:[];
  let check;
  if (fan && liquid) {
    check=h.goal==="quiet"?
      "Listen for pump noise and radiator fan noise separately at the same load. Verify the header assignments before interpreting the result.":
      "Check which headers control the pump and radiator fans. Observe their speeds at idle and under sustained load.";
  } else if (fan && air) {
    check=h.goal==="quiet"?
      "Listen for abrupt fan speed changes when the load rises and falls. Compare noise at the same room temperature.":
      "Check the CPU fan response during a sustained workload and again as the system returns to idle.";
  } else if (!fan && (air || liquid)) {
    check=h.goal==="speed"?
      "Use the same sustained workload at defaults and with one planned change. Compare temperature, effective clocks and signs of throttling.":
      h.goal==="quiet"?
        (liquid?"Let temperatures settle and listen separately for pump and radiator fan noise.":"Compare CPU temperature and cooler noise after the same sustained load.") :
        "Compare CPU temperature and fan response at the same workload and room temperature after temperatures settle.";
  }
  if(check) hints.push(check);
  return hints;
}
function personalAdvice(g,h,item){
  const image=g.fields.find(([n,name])=>item.name===name && item.row.observations.some(o=>o.image===n))?.[0] ?? g.fields[0][0];
  const memory=g.fields.some(([n])=>n===6 || n===56);
  const hints=[];
  if(memory){
    const modules=detectedModules().length;
    if(modules) hints.push("Windows detected "+modules+(modules===1?" memory device.":" memory devices."));
    if(modules===2 || modules===4) hints.push("AMD lists DDR5-"+(modules===2?"5600":"3600")+" for this DIMM count. Check the specific kit separately.");
  }
  hints.push(...coolingAdvice(image,h));
  if(image!==112) hints.push({
    balanced:"Balanced · Check runtime and noise under the same everyday load.",
    gaming:"Gaming · Compare frame times in the same game segment with identical graphics settings.",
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
function guidance(panel,item,showDefault=true) {
  const g=guideFor(item),q=item.q;
  if(showDefault) {
    const defs=defaultsOf(q),valid=defs.length===1 && validValue(q,defs[0]);
    const box=text("div",undefined,"defaultInfo");
    box.append(text("small","Firmware default"),text("strong",valid?displayValue(q,defs[0]):defs.length?"Not uniquely verified":"Not specified"));
    if(tab==="bios" && planned(item)!=null && valid)
      box.append(note(planned(item)===defs[0]?"Your plan matches this default.":"Your plan differs · "+displayValue(q,planned(item))));
    if(valid && displayValue(q,defs[0])==="Auto")box.append(note("Auto lets the firmware decide. The resulting value is unknown."));
    panel.append(box);
  }
  const overview=text("section",undefined,"settingOverview");
  overview.append(text("h3","What it does","settingSectionTitle"));
  if (!g) {
    const explained=appendSetupNote470(overview,item);
    if(q.help) {
      if (explained) {
        const original=text("details");
        original.append(text("summary","Original firmware help"),text("p",q.help,"original"));
        overview.append(original);
      } else overview.append(text("p",q.help,"original"),note("Source · Firmware help"));
    } else if (!explained) overview.append(note("The firmware contains no help for this setting."));
    if (!setupNote470(item)?.[1]) overview.append(note("No verified recommendation is available for this setting."));
    panel.append(overview);
    return;
  }
  colorPreview(overview,item);
  overview.append(text("p",g.help,"explain"));
  const advice=text("section",undefined,"advice");
  const heading=text("div",undefined,"adviceHeading");
  heading.append(text("h3","Recommendation"),text("span","Ryzen 9 9950X3D","meta"));
  advice.append(heading,text("p",g.advice,"adviceLead"));
  const outcomes=text("div",undefined,"adviceOutcomes");
  for (const [label,body] of [["Expected effect",g.benefit],["Trade-off",g.cost]]) {
    const outcome=text("div");
    outcome.append(text("h4",label),text("p",body));
    outcomes.append(outcome);
  }
  advice.append(outcomes);
  const hints=g.refs.length?personalAdvice(g,hardware,item):[];
  if(hints.length) {
    const checks=text("section",undefined,"adviceChecks");
    checks.append(text("h3","Your test goal","settingSectionTitle"),...hints.map(h=>note(h)));
    advice.append(checks);
  }
  advice.append(text("h3","What to check","settingSectionTitle"),text("p",g.check));
  relatedPlan(advice,item,g);
  const sources=text("section",undefined,"settingSources");
  sources.append(text("h3","Evidence","settingSectionTitle"),
    note("Firmware "+item.fw.version+" · "+item.form.name+" · "+imageLabel(item.row.images)));
  for (const n of item.row.images || []) {
    if (item.fw.archive===menu?.fw.archive && menu.files.length)
      sources.append(button("BIOS screenshot "+n,()=>openPicture(n),"imageButton"));
  }
  if (q.help) sources.append(text("h3","Original firmware help","settingSectionTitle"),text("p",q.help,"original"));
  const links=text("div",undefined,"settingSourceLinks");
  const sourceStatus=text("p",undefined,"note");
  sourceStatus.id="sourceStatus";
  sourceStatus.setAttribute("role","status");
  for (const ref of g.refs) {
    const [label,url]=references[ref];
    const link=sourceLink(label,"https://"+url);
    link.replaceChildren();
    link.append(text("span",label),text("span","↗"));
    link.lastChild.setAttribute("aria-hidden","true");
    const address=text("details",undefined,"sourceAddress");
    const field=text("input");
    field.readOnly=true;
    field.value=link.href;
    field.setAttribute("aria-label",label+" link address");
    field.onfocus=()=>field.select();
    address.append(text("summary","Link address"),field);
    links.append(link,address);
  }
  if (g.refs.length) sources.append(text("h3","AMD references","settingSectionTitle"),links,sourceStatus);
  const nav=text("div",undefined,"settingViews");
  nav.setAttribute("role","group");
  nav.setAttribute("aria-label","Setting details");
  const sections=[overview,advice,sources];
  const controls=["Overview","Advice","Sources"].map((label,i)=>button(label,()=>show(i)));
  function show(index) {
    controls.forEach((b,i)=>b.setAttribute("aria-pressed",String(i===index)));
    sections.forEach((section,i)=>section.hidden=i!==index);
  }
  overview.append(button("Workbench recommendation  ›",()=>{
    show(1);controls[1].focus();
  },"settingAdviceJump"),text("p",g.advice,"settingAdvicePreview"));
  nav.append(...controls);
  panel.append(nav,...sections);
  show(0);
}
