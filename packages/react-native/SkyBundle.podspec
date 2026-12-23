require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "SkyBundle"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/Ayushsingh1999/skybundle"
  s.license      = package["license"]
  s.authors      = { "Ayush Singh" => "https://github.com/Ayushsingh1999" }

  s.platforms    = { :ios => "13.4" }
  s.source       = { :git => "https://github.com/Ayushsingh1999/skybundle.git", :tag => "#{s.version}" }
  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.requires_arc = true

  s.dependency "React-Core"
end
