fn main() {
    // Regenerate after editing the icon: rc /nologo /fo src/workbench.res src/workbench.rc
    println!("cargo:rerun-if-changed=src/workbench.res");
    println!("cargo:rustc-link-arg-bin=bios-workbench=src/workbench.res");
}
