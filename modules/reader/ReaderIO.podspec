Pod::Spec.new do |s|
  s.name = 'ReaderIO'
  s.version = '0.0.3'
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
  s.frameworks = 'PDFKit', 'CryptoKit', 'ImageIO'
  s.source_files = 'ios/**/*.swift'
  s.resource_bundles = { 'ReaderLicenses' => ['resources/licenses.json'] }
end
