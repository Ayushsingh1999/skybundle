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

  @objc func verifyAndDownloadBundle(
    _ url: String,
    expectedSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String,
    resolver resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    SkyBundleBootLoader.shared.verifyAndDownloadBundle(
      urlString: url,
      expectedSha256: expectedSha256,
      updateId: updateId,
      nativeFingerprint: nativeFingerprint,
      canonicalPayload: canonicalPayload,
      signature: signature
    ) { ok in
      resolve(ok)
    }
  }

  @objc func verifyAndApplyUpdate(
    _ fullUrl: String,
    fullSha256: String,
    patchUrl: String,
    patchSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String,
    resolver resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    SkyBundleBootLoader.shared.verifyAndApplyUpdate(
      fullUrl: fullUrl,
      fullSha256: fullSha256,
      patchUrl: patchUrl,
      patchSha256: patchSha256,
      updateId: updateId,
      nativeFingerprint: nativeFingerprint,
      canonicalPayload: canonicalPayload,
      signature: signature
    ) { ok in
      resolve(ok)
    }
  }

  @objc func clearUpdates(
    _ resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    SkyBundleBootLoader.shared.clearUpdates()
    resolve(nil)
  }

  @objc func reloadApp(
    _ resolve: @escaping (Any?) -> Void,
    rejecter reject: @escaping (String, String, Error?) -> Void
  ) {
    DispatchQueue.main.async {
      NotificationCenter.default.post(
        name: NSNotification.Name("RCTTriggerReloadCommandNotification"),
        object: nil
      )
      resolve(nil)
    }
  }
}
