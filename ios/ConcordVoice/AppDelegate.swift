import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // GIFs load through Concord's proxy with the session headers, and a disk cache keeps
    // each request, headers included, in Cache.db past sign-out. Memory only, set before
    // React Native creates its URL session.
    URLCache.shared.removeAllCachedResponses()
    URLCache.shared = URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 0)
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    return true
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}

// iOS 27 terminates apps that have not adopted the scene lifecycle, so the
// window and React Native root are created per scene, not at launch.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  static let privacyScreenChangedNotification = Notification.Name(
    "ConcordPrivacyScreenPreferenceChanged")
  private static let privacyScreenKey = "com.concordvoice.security.privacyScreenEnabled"

  var window: UIWindow?
  // Dedicated non-key, non-interactive overlay window covers QLPreviewController and modals
  // in the App Switcher snapshot without stealing focus or blocking Face ID.
  private var privacyWindow: UIWindow?
  private var isShielded = false

  private var isPrivacyScreenEnabled: Bool {
    let defaults = UserDefaults.standard
    if defaults.object(forKey: Self.privacyScreenKey) == nil { return true }
    return defaults.bool(forKey: Self.privacyScreenKey)
  }

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
      let app = UIApplication.shared.delegate as? AppDelegate,
      let factory = app.reactNativeFactory else { return }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handlePrivacyPreferenceChanged),
      name: Self.privacyScreenChangedNotification,
      object: nil
    )
    factory.startReactNative(withModuleName: "ConcordVoice", in: window, launchOptions: nil)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    guard isPrivacyScreenEnabled else { return }
    showPrivacyShield(in: scene as? UIWindowScene)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    guard isPrivacyScreenEnabled else { return }
    showPrivacyShield(in: scene as? UIWindowScene)
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    hidePrivacyShield()
  }

  func sceneDidDisconnect(_ scene: UIScene) {
    NotificationCenter.default.removeObserver(self)
    privacyWindow?.isHidden = true
    privacyWindow = nil
    isShielded = false
  }

  @objc private func handlePrivacyPreferenceChanged() {
    DispatchQueue.main.async {
      if !self.isPrivacyScreenEnabled {
        self.hidePrivacyShield()
      }
    }
  }

  private func showPrivacyShield(in windowScene: UIWindowScene?) {
    guard let scene = windowScene ?? window?.windowScene else { return }
    isShielded = true
    if privacyWindow == nil {
      let overlay = UIWindow(windowScene: scene)
      overlay.windowLevel = .alert
      overlay.isUserInteractionEnabled = false
      let vc = UIViewController()
      vc.view.backgroundColor = UIColor(white: 0.08, alpha: 0.96)
      let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterialDark))
      blur.frame = vc.view.bounds
      blur.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      vc.view.addSubview(blur)
      overlay.rootViewController = vc
      privacyWindow = overlay
    }
    privacyWindow?.alpha = 1
    privacyWindow?.isHidden = false
    privacyWindow?.layoutIfNeeded()
    CATransaction.flush()
  }

  private func hidePrivacyShield() {
    isShielded = false
    privacyWindow?.isHidden = true
  }
}
