#!/usr/bin/env python3
"""Generate MacBox.xcodeproj deterministically (no external dependencies).

The macOS app target compiles the platform-neutral MacBoxCore sources directly
so the project builds without package resolution. The same sources are a
standalone Swift Package (Packages/MacBoxCore) used by `swift test` and ready
for an iOS target.
"""
from __future__ import annotations

import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROJECT = ROOT / "MacBox.xcodeproj"
PBXPROJ = PROJECT / "project.pbxproj"
SCHEME = PROJECT / "xcshareddata" / "xcschemes" / "MacBox.xcscheme"

APP_SOURCES = [
    "MacBox/App/MacBoxApp.swift",
    "MacBox/App/AppModel.swift",
    "MacBox/App/AppModel+Config.swift",
    "MacBox/App/AppModel+SourceLibrary.swift",
    "MacBox/App/PlayerModel.swift",
    "MacBox/Views/Theme.swift",
    "MacBox/Views/Components.swift",
    "MacBox/Views/RootView.swift",
    "MacBox/Views/SidebarView.swift",
    "MacBox/Views/BrowseView.swift",
    "MacBox/Views/VideoCardView.swift",
    "MacBox/Views/DetailView.swift",
    "MacBox/Views/PlayerView.swift",
    "MacBox/Views/ConfigManagerView.swift",
    "MacBox/Views/AddRemoteConfigSheet.swift",
    "MacBox/Views/QuarkLoginSheet.swift",
]

CORE_SOURCES = sorted(
    p.relative_to(ROOT).as_posix()
    for p in (ROOT / "Packages" / "MacBoxCore" / "Sources" / "MacBoxCore").glob("*.swift")
)

UI_TEST_SOURCES = sorted(
    p.relative_to(ROOT).as_posix()
    for p in (ROOT / "MacBoxUITests").glob("*.swift")
)

RESOURCES = ["MacBox/Assets.xcassets", "MacBox/DefaultSources.json"]
EXTRA_REFS = ["MacBox/Info.plist"]


def oid(*parts: str) -> str:
    return hashlib.md5("|".join(parts).encode("utf-8")).hexdigest()[:24].upper()


def q(value: str) -> str:
    if value and all(c.isalnum() or c in "._/$" for c in value) and value[0].isalnum():
        return value
    escaped = value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
    return f'"{escaped}"'


def file_type(path: str) -> str:
    suffix = Path(path).suffix
    return {
        ".swift": "sourcecode.swift",
        ".plist": "text.plist.xml",
        ".xcassets": "folder.assetcatalog",
        ".json": "text.json",
    }.get(suffix, "text")


for src in APP_SOURCES + UI_TEST_SOURCES:
    if not (ROOT / src).exists():
        raise SystemExit(f"Missing source file: {src}")

# Stable IDs
PROJECT_ID = oid("project")
MAIN_GROUP = oid("group", "main")
PRODUCTS_GROUP = oid("group", "Products")
MACBOX_GROUP = oid("group", "MacBox")
APP_GROUP = oid("group", "App")
VIEWS_GROUP = oid("group", "Views")
CORE_GROUP = oid("group", "MacBoxCore")
UITESTS_GROUP = oid("group", "MacBoxUITests")

APP_TARGET = oid("target", "MacBox")
UITEST_TARGET = oid("target", "MacBoxUITests")
APP_PRODUCT = oid("product", "MacBox.app")
UITEST_PRODUCT = oid("product", "MacBoxUITests.xctest")

APP_SOURCES_PHASE = oid("phase", "app-sources")
APP_FRAMEWORKS_PHASE = oid("phase", "app-frameworks")
APP_RESOURCES_PHASE = oid("phase", "app-resources")
UI_SOURCES_PHASE = oid("phase", "ui-sources")
UI_FRAMEWORKS_PHASE = oid("phase", "ui-frameworks")
UI_RESOURCES_PHASE = oid("phase", "ui-resources")

PROJECT_CONFIG_LIST = oid("configlist", "project")
APP_CONFIG_LIST = oid("configlist", "app")
UI_CONFIG_LIST = oid("configlist", "ui")

PROJ_DEBUG = oid("config", "project", "Debug")
PROJ_RELEASE = oid("config", "project", "Release")
APP_DEBUG = oid("config", "app", "Debug")
APP_RELEASE = oid("config", "app", "Release")
UI_DEBUG = oid("config", "ui", "Debug")
UI_RELEASE = oid("config", "ui", "Release")

DEPENDENCY = oid("dependency", "ui-to-app")
DEPENDENCY_PROXY = oid("proxy", "ui-to-app")


def file_ref(path: str) -> str:
    return oid("fileref", path)


def build_file(path: str, phase: str) -> str:
    return oid("buildfile", phase, path)


lines: list[str] = []
w = lines.append

w("// !$*UTF8*$!")
w("{")
w("\tarchiveVersion = 1;")
w("\tclasses = {")
w("\t};")
w("\tobjectVersion = 56;")
w("\tobjects = {")
w("")

# PBXBuildFile
w("/* Begin PBXBuildFile section */")
for src in APP_SOURCES + CORE_SOURCES:
    w(f"\t\t{build_file(src, 'app-sources')} /* {Path(src).name} in Sources */ = {{isa = PBXBuildFile; fileRef = {file_ref(src)} /* {Path(src).name} */; }};")
for res in RESOURCES:
    w(f"\t\t{build_file(res, 'app-resources')} /* {Path(res).name} in Resources */ = {{isa = PBXBuildFile; fileRef = {file_ref(res)} /* {Path(res).name} */; }};")
for src in UI_TEST_SOURCES:
    w(f"\t\t{build_file(src, 'ui-sources')} /* {Path(src).name} in Sources */ = {{isa = PBXBuildFile; fileRef = {file_ref(src)} /* {Path(src).name} */; }};")
w("/* End PBXBuildFile section */")
w("")

# PBXContainerItemProxy
w("/* Begin PBXContainerItemProxy section */")
w(f"\t\t{DEPENDENCY_PROXY} /* PBXContainerItemProxy */ = {{")
w("\t\t\tisa = PBXContainerItemProxy;")
w(f"\t\t\tcontainerPortal = {PROJECT_ID} /* Project object */;")
w("\t\t\tproxyType = 1;")
w(f"\t\t\tremoteGlobalIDString = {APP_TARGET};")
w("\t\t\tremoteInfo = MacBox;")
w("\t\t};")
w("/* End PBXContainerItemProxy section */")
w("")

# PBXFileReference
w("/* Begin PBXFileReference section */")
w(f"\t\t{APP_PRODUCT} /* MacBox.app */ = {{isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = MacBox.app; sourceTree = BUILT_PRODUCTS_DIR; }};")
w(f"\t\t{UITEST_PRODUCT} /* MacBoxUITests.xctest */ = {{isa = PBXFileReference; explicitFileType = wrapper.cfbundle; includeInIndex = 0; path = MacBoxUITests.xctest; sourceTree = BUILT_PRODUCTS_DIR; }};")
for path in APP_SOURCES + CORE_SOURCES + UI_TEST_SOURCES + RESOURCES + EXTRA_REFS:
    w(f"\t\t{file_ref(path)} /* {Path(path).name} */ = {{isa = PBXFileReference; lastKnownFileType = {file_type(path)}; path = {q(Path(path).name)}; sourceTree = \"<group>\"; }};")
w("/* End PBXFileReference section */")
w("")

# PBXFrameworksBuildPhase
w("/* Begin PBXFrameworksBuildPhase section */")
for phase, ident in (("app", APP_FRAMEWORKS_PHASE), ("ui", UI_FRAMEWORKS_PHASE)):
    w(f"\t\t{ident} /* Frameworks */ = {{")
    w("\t\t\tisa = PBXFrameworksBuildPhase;")
    w("\t\t\tbuildActionMask = 2147483647;")
    w("\t\t\tfiles = (")
    w("\t\t\t);")
    w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
    w("\t\t};")
w("/* End PBXFrameworksBuildPhase section */")
w("")


def group_children(paths: list[str], group_path: str | None) -> list[str]:
    return [f"{file_ref(p)} /* {Path(p).name} */," for p in paths]


# PBXGroup
w("/* Begin PBXGroup section */")
w(f"\t\t{MAIN_GROUP} = {{")
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
w(f"\t\t\t\t{MACBOX_GROUP} /* MacBox */,")
w(f"\t\t\t\t{CORE_GROUP} /* MacBoxCore */,")
w(f"\t\t\t\t{UITESTS_GROUP} /* MacBoxUITests */,")
w(f"\t\t\t\t{PRODUCTS_GROUP} /* Products */,")
w("\t\t\t);")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")

w(f"\t\t{MACBOX_GROUP} /* MacBox */ = {{")
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
w(f"\t\t\t\t{APP_GROUP} /* App */,")
w(f"\t\t\t\t{VIEWS_GROUP} /* Views */,")
for res in RESOURCES + EXTRA_REFS:
    w(f"\t\t\t\t{file_ref(res)} /* {Path(res).name} */,")
w("\t\t\t);")
w("\t\t\tpath = MacBox;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")

w(f"\t\t{APP_GROUP} /* App */ = {{")
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
for src in APP_SOURCES:
    if "/App/" in src:
        w(f"\t\t\t\t{file_ref(src)} /* {Path(src).name} */,")
w("\t\t\t);")
w("\t\t\tpath = App;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")

w(f"\t\t{VIEWS_GROUP} /* Views */ = {{")
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
for src in APP_SOURCES:
    if "/Views/" in src:
        w(f"\t\t\t\t{file_ref(src)} /* {Path(src).name} */,")
w("\t\t\t);")
w("\t\t\tpath = Views;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")

w(f"\t\t{CORE_GROUP} /* MacBoxCore */ = {{")
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
for src in CORE_SOURCES:
    w(f"\t\t\t\t{file_ref(src)} /* {Path(src).name} */,")
w("\t\t\t);")
w("\t\t\tname = MacBoxCore;")
w("\t\t\tpath = Packages/MacBoxCore/Sources/MacBoxCore;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")

w(f"\t\t{UITESTS_GROUP} /* MacBoxUITests */ = {{")
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
for src in UI_TEST_SOURCES:
    w(f"\t\t\t\t{file_ref(src)} /* {Path(src).name} */,")
w("\t\t\t);")
w("\t\t\tpath = MacBoxUITests;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")

w(f"\t\t{PRODUCTS_GROUP} /* Products */ = {{")
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
w(f"\t\t\t\t{APP_PRODUCT} /* MacBox.app */,")
w(f"\t\t\t\t{UITEST_PRODUCT} /* MacBoxUITests.xctest */,")
w("\t\t\t);")
w("\t\t\tname = Products;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")
w("/* End PBXGroup section */")
w("")

# PBXNativeTarget
w("/* Begin PBXNativeTarget section */")
w(f"\t\t{APP_TARGET} /* MacBox */ = {{")
w("\t\t\tisa = PBXNativeTarget;")
w(f"\t\t\tbuildConfigurationList = {APP_CONFIG_LIST} /* Build configuration list for PBXNativeTarget \"MacBox\" */;")
w("\t\t\tbuildPhases = (")
w(f"\t\t\t\t{APP_SOURCES_PHASE} /* Sources */,")
w(f"\t\t\t\t{APP_FRAMEWORKS_PHASE} /* Frameworks */,")
w(f"\t\t\t\t{APP_RESOURCES_PHASE} /* Resources */,")
w("\t\t\t);")
w("\t\t\tbuildRules = (")
w("\t\t\t);")
w("\t\t\tdependencies = (")
w("\t\t\t);")
w("\t\t\tname = MacBox;")
w("\t\t\tproductName = MacBox;")
w(f"\t\t\tproductReference = {APP_PRODUCT} /* MacBox.app */;")
w("\t\t\tproductType = \"com.apple.product-type.application\";")
w("\t\t};")

w(f"\t\t{UITEST_TARGET} /* MacBoxUITests */ = {{")
w("\t\t\tisa = PBXNativeTarget;")
w(f"\t\t\tbuildConfigurationList = {UI_CONFIG_LIST} /* Build configuration list for PBXNativeTarget \"MacBoxUITests\" */;")
w("\t\t\tbuildPhases = (")
w(f"\t\t\t\t{UI_SOURCES_PHASE} /* Sources */,")
w(f"\t\t\t\t{UI_FRAMEWORKS_PHASE} /* Frameworks */,")
w(f"\t\t\t\t{UI_RESOURCES_PHASE} /* Resources */,")
w("\t\t\t);")
w("\t\t\tbuildRules = (")
w("\t\t\t);")
w("\t\t\tdependencies = (")
w(f"\t\t\t\t{DEPENDENCY} /* PBXTargetDependency */,")
w("\t\t\t);")
w("\t\t\tname = MacBoxUITests;")
w("\t\t\tproductName = MacBoxUITests;")
w(f"\t\t\tproductReference = {UITEST_PRODUCT} /* MacBoxUITests.xctest */;")
w("\t\t\tproductType = \"com.apple.product-type.bundle.ui-testing\";")
w("\t\t};")
w("/* End PBXNativeTarget section */")
w("")

# PBXProject
w("/* Begin PBXProject section */")
w(f"\t\t{PROJECT_ID} /* Project object */ = {{")
w("\t\t\tisa = PBXProject;")
w("\t\t\tattributes = {")
w("\t\t\t\tBuildIndependentTargetsInParallel = 1;")
w("\t\t\t\tLastSwiftUpdateCheck = 2700;")
w("\t\t\t\tLastUpgradeCheck = 2700;")
w("\t\t\t\tTargetAttributes = {")
w(f"\t\t\t\t\t{APP_TARGET} = {{")
w("\t\t\t\t\t\tCreatedOnToolsVersion = 27.0;")
w("\t\t\t\t\t};")
w(f"\t\t\t\t\t{UITEST_TARGET} = {{")
w("\t\t\t\t\t\tCreatedOnToolsVersion = 27.0;")
w(f"\t\t\t\t\t\tTestTargetID = {APP_TARGET};")
w("\t\t\t\t\t};")
w("\t\t\t\t};")
w("\t\t\t};")
w(f"\t\t\tbuildConfigurationList = {PROJECT_CONFIG_LIST} /* Build configuration list for PBXProject \"MacBox\" */;")
w("\t\t\tcompatibilityVersion = \"Xcode 14.0\";")
w("\t\t\tdevelopmentRegion = zh_CN;")
w("\t\t\thasScannedForEncodings = 0;")
w("\t\t\tknownRegions = (")
w("\t\t\t\tzh_CN,")
w("\t\t\t\ten,")
w("\t\t\t\tBase,")
w("\t\t\t);")
w(f"\t\t\tmainGroup = {MAIN_GROUP};")
w(f"\t\t\tproductRefGroup = {PRODUCTS_GROUP} /* Products */;")
w("\t\t\tprojectDirPath = \"\";")
w("\t\t\tprojectRoot = \"\";")
w("\t\t\ttargets = (")
w(f"\t\t\t\t{APP_TARGET} /* MacBox */,")
w(f"\t\t\t\t{UITEST_TARGET} /* MacBoxUITests */,")
w("\t\t\t);")
w("\t\t};")
w("/* End PBXProject section */")
w("")

# PBXResourcesBuildPhase
w("/* Begin PBXResourcesBuildPhase section */")
w(f"\t\t{APP_RESOURCES_PHASE} /* Resources */ = {{")
w("\t\t\tisa = PBXResourcesBuildPhase;")
w("\t\t\tbuildActionMask = 2147483647;")
w("\t\t\tfiles = (")
for res in RESOURCES:
    w(f"\t\t\t\t{build_file(res, 'app-resources')} /* {Path(res).name} in Resources */,")
w("\t\t\t);")
w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
w("\t\t};")
w(f"\t\t{UI_RESOURCES_PHASE} /* Resources */ = {{")
w("\t\t\tisa = PBXResourcesBuildPhase;")
w("\t\t\tbuildActionMask = 2147483647;")
w("\t\t\tfiles = (")
w("\t\t\t);")
w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
w("\t\t};")
w("/* End PBXResourcesBuildPhase section */")
w("")

# PBXSourcesBuildPhase
w("/* Begin PBXSourcesBuildPhase section */")
w(f"\t\t{APP_SOURCES_PHASE} /* Sources */ = {{")
w("\t\t\tisa = PBXSourcesBuildPhase;")
w("\t\t\tbuildActionMask = 2147483647;")
w("\t\t\tfiles = (")
for src in APP_SOURCES + CORE_SOURCES:
    w(f"\t\t\t\t{build_file(src, 'app-sources')} /* {Path(src).name} in Sources */,")
w("\t\t\t);")
w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
w("\t\t};")
w(f"\t\t{UI_SOURCES_PHASE} /* Sources */ = {{")
w("\t\t\tisa = PBXSourcesBuildPhase;")
w("\t\t\tbuildActionMask = 2147483647;")
w("\t\t\tfiles = (")
for src in UI_TEST_SOURCES:
    w(f"\t\t\t\t{build_file(src, 'ui-sources')} /* {Path(src).name} in Sources */,")
w("\t\t\t);")
w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
w("\t\t};")
w("/* End PBXSourcesBuildPhase section */")
w("")

# PBXTargetDependency
w("/* Begin PBXTargetDependency section */")
w(f"\t\t{DEPENDENCY} /* PBXTargetDependency */ = {{")
w("\t\t\tisa = PBXTargetDependency;")
w(f"\t\t\ttarget = {APP_TARGET} /* MacBox */;")
w(f"\t\t\ttargetProxy = {DEPENDENCY_PROXY} /* PBXContainerItemProxy */;")
w("\t\t};")
w("/* End PBXTargetDependency section */")
w("")


def emit_config(ident: str, name: str, settings: dict[str, str | list[str]]) -> None:
    w(f"\t\t{ident} /* {name} */ = {{")
    w("\t\t\tisa = XCBuildConfiguration;")
    w("\t\t\tbuildSettings = {")
    for key in sorted(settings):
        value = settings[key]
        if isinstance(value, list):
            w(f"\t\t\t\t{key} = (")
            for item in value:
                w(f"\t\t\t\t\t{q(item)},")
            w("\t\t\t\t);")
        else:
            w(f"\t\t\t\t{key} = {q(value)};")
    w("\t\t\t};")
    w(f"\t\t\tname = {name};")
    w("\t\t};")


PROJECT_COMMON = {
    "ALWAYS_SEARCH_USER_PATHS": "NO",
    "CLANG_ENABLE_MODULES": "YES",
    "CLANG_ENABLE_OBJC_ARC": "YES",
    "COPY_PHASE_STRIP": "NO",
    "ENABLE_STRICT_OBJC_MSGSEND": "YES",
    "GCC_C_LANGUAGE_STANDARD": "gnu17",
    "MACOSX_DEPLOYMENT_TARGET": "14.0",
    "SDKROOT": "macosx",
    "SWIFT_VERSION": "5.0",
}
PROJECT_DEBUG = {
    **PROJECT_COMMON,
    "DEBUG_INFORMATION_FORMAT": "dwarf",
    "ENABLE_TESTABILITY": "YES",
    "GCC_OPTIMIZATION_LEVEL": "0",
    "ONLY_ACTIVE_ARCH": "YES",
    "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG $(inherited)",
    "SWIFT_OPTIMIZATION_LEVEL": "-Onone",
}
PROJECT_RELEASE = {
    **PROJECT_COMMON,
    "DEBUG_INFORMATION_FORMAT": "dwarf-with-dsym",
    "ENABLE_NS_ASSERTIONS": "NO",
    "SWIFT_COMPILATION_MODE": "wholemodule",
    "SWIFT_OPTIMIZATION_LEVEL": "-O",
}
APP_SETTINGS = {
    "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
    "ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME": "AccentColor",
    "CODE_SIGN_IDENTITY": "-",
    "CODE_SIGN_STYLE": "Automatic",
    "COMBINE_HIDPI_IMAGES": "YES",
    "CURRENT_PROJECT_VERSION": "1",
    "DEVELOPMENT_TEAM": "",
    "ENABLE_APP_SANDBOX": "NO",
    "ENABLE_HARDENED_RUNTIME": "NO",
    "GENERATE_INFOPLIST_FILE": "NO",
    "INFOPLIST_FILE": "MacBox/Info.plist",
    "LD_RUNPATH_SEARCH_PATHS": ["$(inherited)", "@executable_path/../Frameworks"],
    "MARKETING_VERSION": "0.1.0",
    "PRODUCT_BUNDLE_IDENTIFIER": "dev.macbox.prototype",
    "PRODUCT_NAME": "$(TARGET_NAME)",
    "SWIFT_EMIT_LOC_STRINGS": "NO",
}
UI_SETTINGS = {
    "CODE_SIGN_IDENTITY": "-",
    "CODE_SIGN_STYLE": "Automatic",
    "CURRENT_PROJECT_VERSION": "1",
    "DEVELOPMENT_TEAM": "",
    "ENABLE_APP_SANDBOX": "NO",
    "GENERATE_INFOPLIST_FILE": "YES",
    "MARKETING_VERSION": "0.1.0",
    "PRODUCT_BUNDLE_IDENTIFIER": "dev.macbox.prototype.uitests",
    "PRODUCT_NAME": "$(TARGET_NAME)",
    "SWIFT_EMIT_LOC_STRINGS": "NO",
    "TEST_TARGET_NAME": "MacBox",
}

w("/* Begin XCBuildConfiguration section */")
emit_config(PROJ_DEBUG, "Debug", PROJECT_DEBUG)
emit_config(PROJ_RELEASE, "Release", PROJECT_RELEASE)
emit_config(APP_DEBUG, "Debug", APP_SETTINGS)
emit_config(APP_RELEASE, "Release", APP_SETTINGS)
emit_config(UI_DEBUG, "Debug", UI_SETTINGS)
emit_config(UI_RELEASE, "Release", UI_SETTINGS)
w("/* End XCBuildConfiguration section */")
w("")


def emit_config_list(ident: str, label: str, debug: str, release: str) -> None:
    w(f"\t\t{ident} /* {label} */ = {{")
    w("\t\t\tisa = XCConfigurationList;")
    w("\t\t\tbuildConfigurations = (")
    w(f"\t\t\t\t{debug} /* Debug */,")
    w(f"\t\t\t\t{release} /* Release */,")
    w("\t\t\t);")
    w("\t\t\tdefaultConfigurationIsVisible = 0;")
    w("\t\t\tdefaultConfigurationName = Release;")
    w("\t\t};")


w("/* Begin XCConfigurationList section */")
emit_config_list(PROJECT_CONFIG_LIST, 'Build configuration list for PBXProject "MacBox"', PROJ_DEBUG, PROJ_RELEASE)
emit_config_list(APP_CONFIG_LIST, 'Build configuration list for PBXNativeTarget "MacBox"', APP_DEBUG, APP_RELEASE)
emit_config_list(UI_CONFIG_LIST, 'Build configuration list for PBXNativeTarget "MacBoxUITests"', UI_DEBUG, UI_RELEASE)
w("/* End XCConfigurationList section */")
w("\t};")
w(f"\trootObject = {PROJECT_ID} /* Project object */;")
w("}")

PROJECT.mkdir(parents=True, exist_ok=True)
PBXPROJ.write_text("\n".join(lines) + "\n", encoding="utf-8")

scheme = f"""<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "2700"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "{APP_TARGET}"
               BuildableName = "MacBox.app"
               BlueprintName = "MacBox"
               ReferencedContainer = "container:MacBox.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "NO"
            buildForProfiling = "NO"
            buildForArchiving = "NO"
            buildForAnalyzing = "NO">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "{UITEST_TARGET}"
               BuildableName = "MacBoxUITests.xctest"
               BlueprintName = "MacBoxUITests"
               ReferencedContainer = "container:MacBox.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference
            skipped = "NO">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "{UITEST_TARGET}"
               BuildableName = "MacBoxUITests.xctest"
               BlueprintName = "MacBoxUITests"
               ReferencedContainer = "container:MacBox.xcodeproj">
            </BuildableReference>
         </TestableReference>
      </Testables>
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "{APP_TARGET}"
            BuildableName = "MacBox.app"
            BlueprintName = "MacBox"
            ReferencedContainer = "container:MacBox.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "{APP_TARGET}"
            BuildableName = "MacBox.app"
            BlueprintName = "MacBox"
            ReferencedContainer = "container:MacBox.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
"""
SCHEME.parent.mkdir(parents=True, exist_ok=True)
SCHEME.write_text(scheme, encoding="utf-8")
print(f"Wrote {PBXPROJ.relative_to(ROOT)} ({len(APP_SOURCES)} app, {len(CORE_SOURCES)} core, {len(UI_TEST_SOURCES)} UI test sources)")
