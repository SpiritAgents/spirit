use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("Cargo manifest directory"))
        .join("../..");
    generate_i18n(&root);
    let quality = env::var("SPIRIT_PRODUCT_QUALITY").unwrap_or_else(|_| "stable".into());
    let inputs = [
        "product.json",
        "packages/product/schema.ts",
        "packages/product/scripts/generate.mjs",
    ];
    for input in &inputs {
        println!("cargo:rerun-if-changed={}", root.join(input).display());
    }
    println!("cargo:rerun-if-env-changed=SPIRIT_PRODUCT_QUALITY");
    println!("cargo:rerun-if-env-changed=SPIRIT_PRODUCT_ARTIFACT_DIR");

    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory"));
    if let Some(prebuilt) = env::var_os("SPIRIT_PRODUCT_ARTIFACT_DIR") {
        let prebuilt = root.join(prebuilt);
        let stamp_path = prebuilt.join("inputs.sha256");
        let rust_path = prebuilt.join("product.rs");
        println!("cargo:rerun-if-changed={}", stamp_path.display());
        println!("cargo:rerun-if-changed={}", rust_path.display());
        let stamp = fs::read_to_string(stamp_path).expect("Read pre-generated product fingerprint");
        let rust = fs::read(&rust_path).expect("Read pre-generated Rust product");
        let mut hash = Sha256::new();
        hash.update(quality.as_bytes());
        hash.update(b"\0");
        for input in &inputs {
            hash.update(input.as_bytes());
            hash.update(b"\0");
            hash.update(fs::read(root.join(input)).expect("Read product generator input"));
            hash.update(b"\0");
        }
        let expected = format!(
            "{}\n{:x}\n{:x}\n",
            quality,
            hash.finalize(),
            Sha256::digest(&rust)
        );
        assert_eq!(
            stamp, expected,
            "Pre-generated product is stale or has the wrong quality; rerun the Node generator"
        );
        fs::write(out.join("product.rs"), rust).expect("Write generated Rust product");
    } else {
        let status = Command::new("node")
            .arg(root.join("packages/product/scripts/generate.mjs"))
            .args(["--quality", &quality, "--out-dir"])
            .arg(&out)
            .status()
            .expect(
                "Product generation requires Node.js 26.13.0 and installed workspace dependencies",
            );
        assert!(
            status.success(),
            "Product schema validation or generation failed"
        );
    }
}

fn generate_i18n(root: &Path) {
    let generator_rel = "packages/i18n/scripts/generate-rust-locales.mjs";
    let locales_rel = "packages/i18n/src/cli-locales";
    let generator = root.join(generator_rel);
    let locales = root.join(locales_rel);
    println!("cargo:rerun-if-changed={}", generator.display());
    println!("cargo:rerun-if-changed={}", locales.display());
    println!("cargo:rerun-if-env-changed=SPIRIT_CLI_I18N_ARTIFACT_DIR");

    let mut json_files: Vec<String> = fs::read_dir(&locales)
        .expect("Read canonical CLI locales")
        .filter_map(|entry| {
            let path = entry.expect("Read CLI locale entry").path();
            if path.extension().and_then(|value| value.to_str()) == Some("json") {
                let name = path
                    .file_name()
                    .and_then(|value| value.to_str())
                    .expect("Valid UTF-8 locale filename")
                    .to_string();
                Some(name)
            } else {
                None
            }
        })
        .collect();
    json_files.sort();
    for file in &json_files {
        println!("cargo:rerun-if-changed={}", locales.join(file).display());
    }

    let out = root.join("apps/cli/target/i18n");
    if let Some(prebuilt) = env::var_os("SPIRIT_CLI_I18N_ARTIFACT_DIR") {
        let prebuilt = root.join(prebuilt);
        let stamp_path = prebuilt.join("inputs.sha256");
        println!("cargo:rerun-if-changed={}", stamp_path.display());
        let stamp =
            fs::read_to_string(&stamp_path).expect("Read pre-generated CLI locale fingerprint");

        let mut inputs_hash = Sha256::new();
        inputs_hash.update(generator_rel.as_bytes());
        inputs_hash.update(b"\0");
        inputs_hash.update(fs::read(&generator).expect("Read CLI locale generator"));
        inputs_hash.update(b"\0");
        for file in &json_files {
            let rel = format!("{locales_rel}/{file}");
            inputs_hash.update(rel.as_bytes());
            inputs_hash.update(b"\0");
            inputs_hash.update(fs::read(locales.join(file)).expect("Read canonical CLI locale"));
            inputs_hash.update(b"\0");
        }

        let mut outputs_hash = Sha256::new();
        let mut expected_ymls = Vec::with_capacity(json_files.len());
        for file in &json_files {
            let yml_name = format!(
                "{}.yml",
                file.strip_suffix(".json")
                    .expect("CLI locale filename ends with .json")
            );
            let yml_path = prebuilt.join(&yml_name);
            println!("cargo:rerun-if-changed={}", yml_path.display());
            let bytes = fs::read(&yml_path).expect("Read pre-generated CLI locale YAML");
            outputs_hash.update(yml_name.as_bytes());
            outputs_hash.update(b"\0");
            outputs_hash.update(&bytes);
            outputs_hash.update(b"\0");
            expected_ymls.push((yml_name, bytes));
        }

        let expected = format!(
            "{:x}\n{:x}\n",
            inputs_hash.finalize(),
            outputs_hash.finalize()
        );
        assert_eq!(
            stamp, expected,
            "Pre-generated CLI locales are stale; rerun the Node generator"
        );

        fs::create_dir_all(&out).expect("Create CLI i18n output directory");
        if let Ok(entries) = fs::read_dir(&out) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|value| value.to_str()) == Some("yml") {
                    let keep = path
                        .file_name()
                        .and_then(|value| value.to_str())
                        .is_some_and(|name| {
                            expected_ymls.iter().any(|(expected, _)| expected == name)
                        });
                    if !keep {
                        let _ = fs::remove_file(path);
                    }
                }
            }
        }
        for (yml_name, bytes) in expected_ymls {
            let target = out.join(yml_name);
            if fs::read(&target).ok().as_deref() != Some(bytes.as_slice()) {
                fs::write(&target, bytes).expect("Write verified CLI locale YAML");
            }
        }
    } else {
        let status = Command::new("node")
            .arg(generator)
            .arg("--out-dir")
            .arg(out)
            .status()
            .expect("CLI locale generation requires Node.js and installed workspace dependencies");
        assert!(status.success(), "CLI locale generation failed");
    }
}
