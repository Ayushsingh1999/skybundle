import Foundation

@objc(SkyBundleModule)
final class SkyBundleModule: NSObject {

  @objc static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc func getBootState(
    _ resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    let state = SkyBundleBootLoader.shared.loadState()
    resolve([
      "activeSlot": state.activeSlot,
      "activeUpdateId": state.activeUpdateId,
      "nativeFingerprint": state.nativeFingerprint,
      "rolledBackFrom": state.rolledBackFrom
    ])
  }

  @objc func markHealthy(
    _ resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    SkyBundleBootLoader.shared.markHealthy()
    resolve(nil)
  }

  @objc func stageBundle(
    _ bundlePath: String,
    updateId: String,
    nativeFingerprint: String,
    resolver resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    let ok = SkyBundleBootLoader.shared.stageBundle(
      atPath: bundlePath,
      updateId: updateId,
      nativeFingerprint: nativeFingerprint
    )
    resolve(ok)
  }

  @objc func clearUpdates(
    _ resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    SkyBundleBootLoader.shared.clearUpdates()
    resolve(nil)
  }
}
