use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
fn main() {
    let args: Vec<String> = std::env::args().collect();
    assert_eq!(args.len(), 4, "usage: monitor-update-verifier INSTALLER SIG VERSION");
    let key = std::env::var("MONITOR_UPDATER_PUBLIC_KEY").expect("missing public key");
    let key = String::from_utf8(STANDARD.decode(key.trim()).expect("invalid key encoding")).expect("invalid key text");
    let sig = std::fs::read_to_string(&args[2]).expect("missing signature");
    let sig = String::from_utf8(STANDARD.decode(sig.trim()).expect("invalid signature encoding")).expect("invalid signature text");
    let public = PublicKey::decode(&key).expect("invalid public key");
    let signature = Signature::decode(&sig).expect("invalid signature");
    let bytes = std::fs::read(&args[1]).expect("missing installer");
    public.verify(&bytes, &signature, false).expect("signature or public key mismatch");
    assert!(signature.trusted_comment().split('\t').any(|field| field.strip_prefix("version:") == Some(args[3].as_str())), "signature does not bind release version");
    println!("Verified signed release {}", args[3]);
}
