Pod::Spec.new do |s|
  s.name = 'DashboardView'
  s.version = '0.0.1'
  s.summary = 'Isolated interactive HTML for NoteGlade'
  s.author = 'NoteGlade contributors'
  s.homepage = 'https://github.com/kyojinkim/noteglade'
  s.license = { :type => 'Apache-2.0' }
  s.platforms = { :ios => '26.0' }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WebKit', 'UIKit'
  s.source_files = 'ios/**/*.swift'
  s.resource_bundles = { 'DashboardResources' => ['resources/*.js'] }
end
