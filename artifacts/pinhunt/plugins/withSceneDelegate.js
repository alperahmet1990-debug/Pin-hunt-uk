// iOS 27: adopt the UIScene life cycle.
//
// UIKit stops an app built with the iOS 27 SDK (Xcode 27) at launch unless it
// adopts the UIScene life cycle (EXC_BREAKPOINT in
// UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption). The Expo SDK 57
// native template creates its own UIWindow in the AppDelegate and has no scene
// manifest, so PinHunt crashes on launch on iOS 27.
//
// Expo SDK 58's template fixes this with a SceneDelegate. Until PinHunt moves to
// SDK 58, this plugin does the same at prebuild:
// - Info.plist gets a single-scene UIApplicationSceneManifest naming
//   `$(PRODUCT_MODULE_NAME).SceneDelegate`.
// - AppDelegate.swift no longer creates the window; a SceneDelegate class
//   (appended to the same file, so the Xcode project needs no new file) creates
//   it for the window scene and starts React Native with the AppDelegate's
//   factory. Links that open or arrive at the scene are handed to the
//   AppDelegate's existing URL and universal-link methods (Expo subscribers and
//   RCTLinkingManager). A link that cold-starts the app is handed to the same
//   methods, so expo-linking and Expo Router see it as the initial URL, and is
//   passed to React Native as launch options for Linking.getInitialURL(). Scene
//   life-cycle events (active, background, foreground) are passed on to the
//   AppDelegate, which hands them to Expo's subscribers.
//
// When the template already has a SceneDelegate (SDK 58 and later) the plugin
// changes nothing. If the AppDelegate no longer has the block it expects, the
// prebuild fails rather than leaving the app to crash: remove this plugin then.
const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

const WINDOW_BLOCK = /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\(\n\s*withModuleName: "main",\n\s*in: window,\n\s*launchOptions: launchOptions\)\n#endif\n/;

const WINDOW_NOTE = `
    // The window is created and React Native is started by \`SceneDelegate\`
    // (plugins/withSceneDelegate.js): iOS 27 requires the UIScene life cycle.
`;

const SCENE_DELEGATE = `
// Added by plugins/withSceneDelegate.js: iOS 27 requires the UIScene life cycle.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let factory = appDelegate.reactNativeFactory else { return }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.window = window

    // A link that cold-starts the app comes with the scene, not to the app
    // delegate. Hand it over as before: expo-linking (and so Expo Router)
    // records the first URL it is given as the initial URL.
    open(connectionOptions.urlContexts, with: appDelegate)
    for activity in connectionOptions.userActivities where activity.activityType == NSUserActivityTypeBrowsingWeb {
      _ = appDelegate.application(UIApplication.shared, continue: activity) { _ in }
    }

    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: Self.launchOptions(from: connectionOptions))
  }

  // Under the scene life cycle UIKit sends these to the scene, not the app
  // delegate. Pass them on so Expo's app-delegate subscribers still hear them,
  // as Expo SDK 58's ExpoAppSceneDelegate does.
  func sceneDidBecomeActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillEnterForeground(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidEnterBackground(UIApplication.shared)
  }

  func sceneDidDisconnect(_ scene: UIScene) {
    window = nil
  }

  // A link that opens the app while it runs.
  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    open(URLContexts, with: appDelegate)
  }

  private func open(_ URLContexts: Set<UIOpenURLContext>, with appDelegate: AppDelegate) {
    for context in URLContexts {
      var options: [UIApplication.OpenURLOptionsKey: Any] = [:]
      options[.sourceApplication] = context.options.sourceApplication
      options[.annotation] = context.options.annotation
      options[.openInPlace] = context.options.openInPlace
      _ = appDelegate.application(UIApplication.shared, open: context.url, options: options)
    }
  }

  // A universal link while the app runs.
  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    _ = appDelegate.application(UIApplication.shared, continue: userActivity) { _ in }
  }

  // A link that cold-starts the app, in the launch-options shape React Native
  // reads for Linking.getInitialURL().
  private static func launchOptions(
    from connectionOptions: UIScene.ConnectionOptions
  ) -> [UIApplication.LaunchOptionsKey: Any]? {
    if let url = connectionOptions.urlContexts.first?.url {
      return [.url: url]
    }
    if let activity = connectionOptions.userActivities.first(where: {
      $0.activityType == NSUserActivityTypeBrowsingWeb
    }) {
      return [.userActivityDictionary: [
        "UIApplicationLaunchOptionsUserActivityKey": activity,
        "UIApplicationLaunchOptionsUserActivityTypeKey": activity.activityType,
      ]]
    }
    return nil
  }
}
`;

function addSceneDelegate(contents) {
  if (/\bSceneDelegate\b/.test(contents)) return contents;
  if (!WINDOW_BLOCK.test(contents)) {
    throw new Error(
      'withSceneDelegate: AppDelegate.swift does not create the window the way the Expo SDK 57 ' +
        'template does. If the template now adopts the UIScene life cycle, remove this plugin.',
    );
  }
  return contents.replace(WINDOW_BLOCK, WINDOW_NOTE) + SCENE_DELEGATE;
}

function addSceneManifest(infoPlist) {
  if (infoPlist.UIApplicationSceneManifest) return infoPlist;
  return {
    ...infoPlist,
    UIApplicationSceneManifest: {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    },
  };
}

function withSceneDelegate(config) {
  config = withInfoPlist(config, cfg => {
    cfg.modResults = addSceneManifest(cfg.modResults);
    return cfg;
  });
  return withAppDelegate(config, cfg => {
    if (cfg.modResults.language !== 'swift') {
      throw new Error('withSceneDelegate: expected a Swift AppDelegate.');
    }
    cfg.modResults.contents = addSceneDelegate(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = withSceneDelegate;
module.exports.addSceneDelegate = addSceneDelegate;
module.exports.addSceneManifest = addSceneManifest;
