import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dependencies } from '../package.json';
import { own, packages, texts } from '../modules/reader/resources/licenses.json';
import bundled from '../scripts/bundled.json';
import prebuilt from '../scripts/prebuilt.json';

// Run "npm run licenses" when one of these fails.
const words = (text: string) => text.replace(/^[ \t]*[-=]{5,}[ \t]*$/gm, '').split(/\s+/).filter(Boolean).join(' ');

test.each(Object.keys(dependencies))('the licenses list the installed %s', name => {
  const { version } = JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8'));
  expect(packages.find(item => item.name === name && item.version === version)).toBeDefined();
});

// A library that the app gets through another one changes version without a change in package.json.
// A new library of that kind is not seen here: only the generator reads the bundle.
test('every listed library has the installed version', () => {
  for (const { name } of packages) {
    // Expo keeps some of its own packages inside its folder.
    const file = [`node_modules/${name}/package.json`, `node_modules/expo/node_modules/${name}/package.json`].find(existsSync);
    if (!file) continue;
    expect(packages.filter(item => item.name === name).map(item => name + '@' + item.version))
      .toContain(name + '@' + JSON.parse(readFileSync(file, 'utf8')).version);
  }
  // These come inside React Native as binaries. "from" is the file in React Native that sets the version.
  const catalog = readFileSync('node_modules/react-native/gradle/libs.versions.toml', 'utf8');
  const listed = (name: string, platform: string) => packages.find(item =>
    item.name === name && (!('platform' in item) || item.platform === platform))?.version;
  for (const item of prebuilt) {
    const version = readFileSync('node_modules/react-native/' + item.from, 'utf8').match(new RegExp(item.pattern))?.[1];
    expect(version).toBeTruthy();
    expect(listed(item.name, 'ios')).toBe(version);
    // React Native can build its Android binaries with another version. Its Android list writes 1_83_0.
    if (!('android' in item)) expect(listed(item.name, 'android')).toBeUndefined();
    else {
      const other = catalog.match(new RegExp(`^${item.android}\\s*=\\s*"([^"]+)"`, 'm'))?.[1]?.replaceAll('_', '.');
      expect(other).toBeTruthy();
      expect(listed(item.name, 'android')).toBe(other);
    }
  }
  const hermes = readFileSync('node_modules/react-native/sdks/.hermesv1version', 'utf8').trim().replace('hermes-v', '');
  expect(packages.find(item => item.name === 'hermes')?.version).toBe(hermes);
});

// Gradle can choose another version than the one a module asks for, so this checks the name only.
test('the licenses list the Android libraries that the modules ask for', () => {
  const android = packages.filter(item => 'platform' in item && item.platform === 'android').map(item => item.name);
  const asked = readdirSync('modules').flatMap(module => {
    const file = `modules/${module}/android/build.gradle`;
    if (!existsSync(file)) return [];
    return [...readFileSync(file, 'utf8').matchAll(/^\s*implementation\s+["']([\w.-]+:[\w.-]+)(?::[^"']*)?["']/gm)].map(match => match[1]);
  });
  expect(asked.length).toBeGreaterThan(3);
  for (const name of asked) expect(android).toContain(name);
  const ndk = readFileSync('node_modules/react-native/gradle/libs.versions.toml', 'utf8').match(/^ndkVersion = "([^"]+)"/m)?.[1];
  expect(packages.find(item => item.name === 'libc++ (in Android NDK)')?.version).toBe(ndk);
  // These are C libraries inside the binaries of an Android library.
  for (const { name, inside } of bundled) {
    expect(android).toContain(inside);
    expect(android).toContain(name);
  }
});

test('every library has a license text, and every text is used', () => {
  for (const item of packages) {
    // The screen reads a name. Some packages give an object instead.
    expect(typeof item.license).toBe('string');
    expect(item.license).toBeTruthy();
    expect(texts[item.text]?.join('').length).toBeGreaterThan(200);
  }
  expect(new Set(packages.map(item => item.text)).size).toBe(texts.length);
});

test('the app shows its current license and notice', () => {
  expect(own.license.join(' ').split(/\s+/).join(' ')).toBe(words(readFileSync('LICENSE', 'utf8')));
  expect(own.notice.join(' ').split(/\s+/).join(' ')).toBe(words(readFileSync('NOTICE', 'utf8')));
});

// Both apps contain the one file of Mermaid. Its packages name the code of other projects in it.
test('the licenses list the code of other projects inside Mermaid', () => {
  const inside = readdirSync('node_modules/@mermaid-js').filter(name => existsSync(`node_modules/@mermaid-js/${name}/THIRD_PARTY_NOTICES`));
  expect(inside.length).toBeGreaterThan(3);
  const shown = inside.map(name => {
    const { version } = JSON.parse(readFileSync(`node_modules/@mermaid-js/${name}/package.json`, 'utf8'));
    const entry = packages.find(item => item.name === '@mermaid-js/' + name && item.version === version);
    // An entry with a platform is not on the license screen of the other one.
    expect(entry && !('platform' in entry)).toBe(true);
    const text = texts[entry!.text]!.join(' ').split(/\s+/).join(' ');
    expect(text).toContain(words(readFileSync(`node_modules/@mermaid-js/${name}/THIRD_PARTY_NOTICES`, 'utf8')));
    return text;
  }).join(' ');
  // The file itself names a part of them, so none of those may be missing.
  const owners = readFileSync('node_modules/mermaid/dist/mermaid.min.js', 'utf8').match(/^Copyright .+$/gm) ?? [];
  expect(owners.length).toBeGreaterThan(3);
  for (const owner of owners) expect(shown).toContain(owner);
});
