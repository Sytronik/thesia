# Generate only a test runner. XCUIApplication opens the installed DMG's app.
require 'xcodeproj'

project = Xcodeproj::Project.new('ViewerUI.xcodeproj')
target = project.new_target(:ui_test_bundle, 'ViewerUI', :osx, '14.0')
target.add_file_references([project.new_file(File.join(__dir__, 'ViewerUI.swift'))])
target.build_configurations.each do |config|
  config.build_settings.update(
    'PRODUCT_BUNDLE_IDENTIFIER' => 'com.sytronik.thesia.viewer-tests',
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'SWIFT_VERSION' => '5.0',
    'CODE_SIGN_IDENTITY' => '-'
  )
end
project.save

scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(target, false)
scheme.add_test_target(target)
scheme.test_action.should_use_launch_scheme_args_env = false
variables = Xcodeproj::XCScheme::EnvironmentVariables.new
%w[THESIA_DESKTOP THESIA_PROFILE THESIA_AUDIO].each do |name|
  variables[name] = ENV.fetch(name)
end
variables['THESIA_CHECK_PLOT'] = ENV.fetch('THESIA_CHECK_PLOT', 'true')
scheme.test_action.environment_variables = variables
scheme.save_as(project.path, 'ViewerUI')
