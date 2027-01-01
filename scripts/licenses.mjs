// Writes the notices shown in Settings. It reads what the app really contains: the
// direct dependencies, packages in the release bundle, the linked pods, the C++ libraries inside
// React Native's prebuilt frameworks, the packages inside Mermaid's file, and the libraries in the Android release app.
// Run it after a dependency changes.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const output = 'modules/reader/resources/licenses.json';
const lockfile = 'ios/Podfile.lock';
const native = 'node_modules/react-native/';
const raw = 'https://raw.githubusercontent.com/';

// React Native ships these as binaries without their notices. The version comes from the
// file in React Native that sets it, so the list follows an update. "#" in the path is the version.
// "android" is the name of the same library in React Native's Android version list. A library
// without it is in the iOS app only. A test reads the same list.
const prebuilt = JSON.parse(readFileSync('scripts/prebuilt.json', 'utf8'));
// Android libraries whose POM does not name the Apache license. "covered" names the entry that
// already carries the notice. "#" in the path is the version. Brotli has no tag for its Java
// decoder 0.1.2, so that path names the last commit before the release on 7 May 2017.
const android = JSON.parse(readFileSync('scripts/android.json', 'utf8'));
// C libraries that an Android library carries inside its binaries. "inside" is that library, and
// "from" is the file in its repository that sets the version. "#" in "from" is the version of the
// Android library. A test reads the same list.
const carried = JSON.parse(readFileSync('scripts/bundled.json', 'utf8'));

// Gradle resolves the versions, so the list is what the release app contains.
function libraries() {
  const lines = execFileSync('./gradlew', ['-q', '--init-script', '../scripts/licenses.gradle', ':app:libraryLicenses'],
    { cwd: 'android', encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'inherit'] }).split('\n');
  return lines.filter(line => line.startsWith('LIBRARY\t')).map(line => {
    const [, group, name, version, license] = line.split('\t');
    return { group, name, version, license };
  });
}

function bundled() {
  const folder = mkdtempSync(join(tmpdir(), 'licenses-'));
  try {
    const map = join(folder, 'main.map');
    execFileSync('npx', ['expo', 'export:embed', '--platform', 'ios', '--dev', 'false', '--entry-file', 'index.ts',
      '--bundle-output', join(folder, 'main.js'), '--sourcemap-output', map], { stdio: ['ignore', 'ignore', 'inherit'] });
    const { sources, sections = [] } = JSON.parse(readFileSync(map, 'utf8'));
    return sources ?? sections.flatMap(section => section.map.sources);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

// The innermost package that a file belongs to.
function packageIn(path) {
  return path.match(/node_modules\/(?:.*node_modules\/)?(?:@[^/"]+\/)?[^/"]+/)?.[0];
}

// Joins lines that were only wrapped to fit 80 columns, and drops drawn rules. The words never change.
function paragraphs(text) {
  return text.replace(/\r/g, '').replace(/^[ \t]*[-=]{5,}[ \t]*$/gm, '\n').split(/\n\s*\n/).map(block => {
    const lines = block.split('\n').map(line => line.trim().replace(/\s+/g, ' ')).filter(Boolean);
    return lines.reduce((result, line, index) => {
      const wrapped = index && lines[index - 1].length > 45 && !/^(https?:|[-*•] |\(?\w{1,2}[.)] )/.test(line);
      return result + (!index ? '' : wrapped ? ' ' : '\n') + line;
    }, '');
  }).filter(Boolean);
}

function noticeIn(folder, { name }) {
  const file = readdirSync(folder).find(file => /^licen[cs]e/i.test(file) && !/third-party/i.test(file));
  if (file) return readFileSync(join(folder, file), 'utf8');
  // These packages come from the React Native repository and share its license.
  if (name.startsWith('@react-native/')) return readFileSync(native + 'LICENSE', 'utf8');
  // Some packages have their license only at the end of the README.
  const readme = join(folder, 'README.md');
  const text = existsSync(readme) && readFileSync(readme, 'utf8').split(/^#+ License\s*$/m)[1];
  if (text && /Copyright/.test(text) && /Permission is hereby granted/.test(text)) return text;
  throw new Error('No license file in ' + folder);
}

async function download(path) {
  const response = await fetch(path.startsWith('https://') ? path : raw + path);
  if (!response.ok) throw new Error(`${response.status} for ${path}`);
  return response.text();
}

if (!existsSync(lockfile)) throw new Error('Run "npx expo prebuild --platform ios" first.');
if (!existsSync('android/gradlew')) throw new Error('Run "npx expo prebuild --platform android" first.');
const texts = [];
const packages = new Map();
// "platform" marks a library that only one platform contains. The other platform does not list it.
function add(name, version, license, text, platform) {
  const notice = paragraphs(text);
  if (!notice.length || !license) throw new Error('Empty license for ' + name);
  const found = texts.findIndex(item => item.join('\n\n') === notice.join('\n\n'));
  packages.set(name + '@' + version, { name, version, license, text: found < 0 ? texts.push(notice) - 1 : found,
    ...(platform && { platform }) });
}

const linked = readFileSync(lockfile, 'utf8').split('\n').filter(line => /:(path|podspec): .*node_modules/.test(line));
// Config plugins can be direct dependencies without appearing in the iOS bundle.
const direct = Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies);
const folders = new Set([...linked, ...bundled()].map(packageIn).filter(Boolean));
for (const name of direct) folders.add(join('node_modules', name));
for (const folder of folders) {
  const info = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
  add(info.name, info.version, info.license, noticeIn(folder, info));
}
// Mermaid is one file that already contains its packages, and both apps carry it. Its source map names them, with the versions that it was built with.
// The installed one can be a little newer, but its major version must be the same: another one can have another license.
const major = version => version.split('.')[0];
const installed = Object.entries(JSON.parse(readFileSync('package-lock.json', 'utf8')).packages);
const inside = new Map();
for (const source of JSON.parse(readFileSync('node_modules/mermaid/dist/mermaid.min.js.map', 'utf8')).sources) {
  const [, version, name] = source.match(/\.pnpm\/@?[^@/]+@([^_/]+)[^/]*\/node_modules\/((?:@[^/]+\/)?[^/]+)/) ?? [];
  if (name) inside.set(name + '@' + version, { name, version });
}
if (!inside.size) throw new Error('The source map of Mermaid no longer names its packages.');
for (const { name, version } of inside.values()) {
  const folder = installed.find(([path, item]) => path.endsWith('node_modules/' + name) && major(item.version) === major(version))?.[0];
  if (!folder) throw new Error(`No installed ${name} has the major version of ${version}, which is in Mermaid.`);
  const info = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
  // The package.json of khroma has no license, but its license file is the one of MIT.
  add(`${name} (in mermaid)`, version, name === 'khroma' ? 'MIT' : info.license, noticeIn(folder, info));
}
const hermes = readFileSync(native + 'sdks/.hermesv1version', 'utf8').trim();
const engine = 'facebook/hermes/' + hermes;
const version = hermes.replace('hermes-v', '');
add('hermes', version, 'MIT', await download(engine + '/LICENSE'));
// Hermes contains copies of these.
add('LLVM (in hermes)', version, 'Apache-2.0 WITH LLVM-exception', await download(engine + '/external/llvh/LICENSE.txt'));
// Hermes records the commit that its copy comes from.
const dragonbox = (await download(engine + '/external/dragonbox/README.md')).match(/Git commit: ([0-9a-f]{40})/)?.[1];
if (!dragonbox) throw new Error('Hermes no longer names its dragonbox commit.');
add('dragonbox (in hermes)', version, 'BSL-1.0', await download(`jk-jeon/dragonbox/${dragonbox}/LICENSE-Boost`));
const dtoa = await download(engine + '/external/dtoa/dtoa.c');
add('dtoa (in hermes)', version, 'dtoa', dtoa.slice(0, dtoa.indexOf('***/')).replace(/^[/ ]\*+ ?/gm, ''));
const catalog = readFileSync(native + 'gradle/libs.versions.toml', 'utf8');
for (const { name, license, from, pattern, path, android: key } of prebuilt) {
  const version = readFileSync(native + from, 'utf8').match(new RegExp(pattern))?.[1];
  if (!version) throw new Error(`${from} no longer gives the version of ${name}.`);
  // The Android list writes the Boost version as 1_83_0.
  const other = key && catalog.match(new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, 'm'))?.[1].replaceAll('_', '.');
  if (key && !other) throw new Error(`gradle/libs.versions.toml no longer gives the version of ${name}.`);
  if (other === version) add(name, version, license, await download(path.replace('#', version)));
  else {
    add(name, version, license, await download(path.replace('#', version)), 'ios');
    if (other) add(name, other, license, await download(path.replace('#', other)), 'android');
  }
}

const apache = readFileSync('LICENSE', 'utf8');
const fetched = new Map();
const resolved = new Map();
for (const { group, name, version, license } of libraries()) {
  resolved.set(`${group}:${name}`, version);
  const rule = android.find(item => item.group === group);
  if (rule?.covered) {
    if (![...packages.values()].some(item => item.name === rule.covered)) throw new Error(`${rule.covered} is not in the list.`);
  } else if (rule) {
    const path = rule.path.replace('#', version);
    if (!fetched.has(path)) fetched.set(path, await download(path));
    add(`${group}:${name}`, version, rule.license, fetched.get(path), 'android');
  } else if (/^(the )?apache[- ](software )?(license, version )?2(\.0)?$/i.test(license)) {
    add(`${group}:${name}`, version, 'Apache-2.0', apache, 'android');
  } else throw new Error(`Add ${group} (${license}) to scripts/android.json.`);
}
// The APK carries libc++ from the Android NDK. React Native sets the NDK version. An NDK builds clang
// from an LLVM revision without a tag, so the text comes from the first release of that LLVM version.
const llvm = { 27: 'llvmorg-18.1.0' };
const ndk = catalog.match(/^ndkVersion = "([^"]+)"/m)?.[1];
if (!llvm[parseInt(ndk)]) throw new Error(`Add the LLVM release of NDK ${ndk} to scripts/licenses.mjs.`);
add('libc++ (in Android NDK)', ndk, 'Apache-2.0 WITH LLVM-exception',
  await download(`llvm/llvm-project/${llvm[parseInt(ndk)]}/libcxx/LICENSE.TXT`), 'android');
for (const { name, license, inside, from, pattern, path } of carried) {
  if (!resolved.has(inside)) throw new Error(`${inside} is no longer in the Android app. Update scripts/bundled.json.`);
  const version = (await download(from.replace('#', resolved.get(inside)))).match(new RegExp(pattern))?.[1];
  if (!version) throw new Error(`${from} no longer gives the version of ${name}.`);
  // A library without a release is named by its commit.
  add(name, /^[0-9a-f]{40}$/.test(version) ? version.slice(0, 7) : version, license, await download(path.replace('#', version)), 'android');
}

const list = [...packages.values()].sort((a, b) =>
  a.name.replace('@', '').localeCompare(b.name.replace('@', ''), 'en') || a.version.localeCompare(b.version, 'en'));
const own = { license: paragraphs(readFileSync('LICENSE', 'utf8')), notice: paragraphs(readFileSync('NOTICE', 'utf8')) };
writeFileSync(output, JSON.stringify({ own, packages: list, texts }, null, 1) + '\n');
console.log(`${list.length} packages, ${texts.length} license texts`);
