import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const version=JSON.parse(readFileSync('package.json','utf8')).version;
const config=JSON.parse(readFileSync('src-tauri/tauri.conf.json','utf8'));
const cargo=readFileSync('src-tauri/Cargo.toml','utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.equal(config.version,version,'Installer and frontend release versions differ');
assert.equal(cargo,version,'Runtime and installer release versions differ');
assert.ok(config.app.windows.every(window=>!/[0-9]+\.[0-9]+\.[0-9]+/.test(window.title)),
 'Window titles must use the runtime version rather than a copied version string');
console.log(`Release version consistent: ${version}`);

const lock=JSON.parse(readFileSync('package-lock.json','utf8'));
assert.equal(lock.version,version,'Lockfile release differs');
assert.equal(lock.packages[''].version,version,'Locked root release differs');
assert.match(version,/^\d+\.\d+\.\d+$/);
const [major,minor,patch]=version.split('.');
const next=major+'.'+minor+'.'+(Number(patch)+1);
console.log('Next Monitor build: '+next);
