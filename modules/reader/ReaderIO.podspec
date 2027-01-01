require 'fileutils'

# A pod can only contain files of its own folder. The copy is not in Git, so its version is always the one in package.json.
FileUtils.mkdir_p(File.join(__dir__, 'build'))
FileUtils.cp(File.join(__dir__, '../../node_modules/mermaid/dist/mermaid.min.js'), File.join(__dir__, 'build'))
raise 'The plugins of Mermaid were not built.' unless system('node', File.join(__dir__, '../../scripts/plugins.mjs'))

Pod::Spec.new do |s|
  s.name = 'ReaderIO'
  s.version = '0.0.4'
  s.summary = 'Bounded downloads and verified media for NoteGlade'
  s.author = 'NoteGlade contributors'
  s.homepage = 'https://github.com/kyojinkim/noteglade'
  s.license = { :type => 'Apache-2.0' }
  s.platforms = { :ios => '26.0' }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.libraries = 'sqlite3'
  s.frameworks = 'PDFKit', 'CryptoKit', 'ImageIO', 'WebKit'
  s.source_files = 'ios/**/*.swift'
  s.resource_bundles = {
    'ReaderLicenses' => ['resources/licenses.json'],
    'ReaderDiagrams' => ['build/mermaid.min.js', 'build/plugins.js']
  }
end
