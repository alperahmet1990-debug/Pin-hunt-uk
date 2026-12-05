// plugins/withSceneDelegate.js: the iOS 27 UIScene life cycle (prebuild).
const { addSceneDelegate, addSceneManifest } = require('../withSceneDelegate');

// The window code in the Expo SDK 57 template's AppDelegate.swift.
const SDK57_APP_DELEGATE = `internal import Expo
import React
import ReactAppDependencyProvider

@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

describe('withSceneDelegate (iOS 27 UIScene life cycle)', () => {
  it('moves window creation from the AppDelegate into a SceneDelegate', () => {
    const out = addSceneDelegate(SDK57_APP_DELEGATE);
    const [appDelegate, sceneDelegate] = out.split('class SceneDelegate');
    expect(appDelegate).not.toMatch(/UIWindow\(frame:/);
    expect(appDelegate).not.toMatch(/startReactNative/);
    expect(appDelegate).toMatch(/reactNativeFactory = factory/);
    expect(appDelegate).toMatch(/return super\.application\(application, didFinishLaunchingWithOptions/);
    expect(sceneDelegate).toMatch(/UIWindowSceneDelegate/);
    expect(sceneDelegate).toMatch(/UIWindow\(windowScene: windowScene\)/);
    expect(sceneDelegate).toMatch(/factory\.startReactNative\(\s*withModuleName: "main",\s*in: window,\s*launchOptions: Self\.launchOptions\(from: connectionOptions\)\)/);
  });

  it('forwards links to the AppDelegate and passes a cold-start link to React Native', () => {
    const out = addSceneDelegate(SDK57_APP_DELEGATE);
    expect(out).toMatch(/openURLContexts[\s\S]*appDelegate\.application\(UIApplication\.shared, open: context\.url/);
    expect(out).toMatch(/continue userActivity[\s\S]*appDelegate\.application\(UIApplication\.shared, continue: userActivity/);
    expect(out).toMatch(/return \[\.url: url\]/);
    // Expo Router reads the cold-start link from expo-linking, which only
    // hears it through the app delegate's open-URL method.
    const willConnect = out.slice(out.indexOf('willConnectTo session'), out.indexOf('factory.startReactNative('));
    expect(willConnect).toMatch(/open\(connectionOptions\.urlContexts, with: appDelegate\)/);
    expect(willConnect).toMatch(/connectionOptions\.userActivities[\s\S]*appDelegate\.application\(UIApplication\.shared, continue: activity/);
    expect(out).toMatch(/"UIApplicationLaunchOptionsUserActivityKey": activity/);
  });

  it('passes scene life-cycle events on to the AppDelegate', () => {
    const out = addSceneDelegate(SDK57_APP_DELEGATE);
    for (const [scene, app] of [
      ['sceneDidBecomeActive', 'applicationDidBecomeActive'],
      ['sceneWillResignActive', 'applicationWillResignActive'],
      ['sceneWillEnterForeground', 'applicationWillEnterForeground'],
      ['sceneDidEnterBackground', 'applicationDidEnterBackground'],
    ]) {
      expect(out).toMatch(new RegExp(`func ${scene}\\(_ scene: UIScene\\) \\{\\s*\\(UIApplication\\.shared\\.delegate as\\? AppDelegate\\)\\?\\.${app}\\(UIApplication\\.shared\\)`));
    }
  });

  it('changes nothing when the template already has a SceneDelegate (SDK 58+)', () => {
    const sdk58 = 'class AppDelegate: ExpoAppDelegate {}\nclass SceneDelegate: ExpoAppSceneDelegate {}\n';
    expect(addSceneDelegate(sdk58)).toBe(sdk58);
    expect(addSceneDelegate(addSceneDelegate(SDK57_APP_DELEGATE))).toBe(addSceneDelegate(SDK57_APP_DELEGATE));
  });

  it('fails the prebuild when the AppDelegate no longer matches', () => {
    expect(() => addSceneDelegate('class AppDelegate: ExpoAppDelegate {}\n')).toThrow(/remove this plugin/);
  });

  it('adds a single-scene manifest naming the SceneDelegate, and keeps an existing one', () => {
    const plist = addSceneManifest({ CFBundleName: 'PinHunt' });
    expect(plist.CFBundleName).toBe('PinHunt');
    expect(plist.UIApplicationSceneManifest.UIApplicationSupportsMultipleScenes).toBe(false);
    expect(plist.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication).toEqual([
      { UISceneConfigurationName: 'Default Configuration', UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate' },
    ]);
    const existing = { UIApplicationSceneManifest: { custom: true } };
    expect(addSceneManifest(existing)).toBe(existing);
  });
});
