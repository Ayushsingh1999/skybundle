import Foundation
import CryptoKit

struct SkyBundleState: Codable {
  var activeSlot: String
  var activeUpdateId: String
  var confirmedSlot: String
  var confirmedUpdateId: String
  var pendingSlot: String?
  var pendingUpdateId: String?
  var bootAttempts: Int
  var nativeFingerprint: String
  var appVersion: String
  var blacklistedUpdateIds: [String]
  var rolledBackFrom: String

  static func initial(fingerprint: String, appVersion: String) -> SkyBundleState {
    return SkyBundleState(
      activeSlot: "embedded",
      activeUpdateId: "",
      confirmedSlot: "embedded",
      confirmedUpdateId: "",
      pendingSlot: nil,
      pendingUpdateId: nil,
      bootAttempts: 0,
      nativeFingerprint: fingerprint,
      appVersion: appVersion,
      blacklistedUpdateIds: [],
      rolledBackFrom: ""
    )
  }
}

@objc(SkyBundleBootLoader)
public final class SkyBundleBootLoader: NSObject {
  public static let shared = SkyBundleBootLoader()

  private let fileManager = FileManager.default
  private let maxBootAttempts = 2

  private var rootDir: URL {
    let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
    return appSupport.appendingPathComponent("skybundle", isDirectory: true)
  }

  private var stateURL: URL {
    rootDir.appendingPathComponent("state.json")
  }

  private func slotDir(_ slot: String) -> URL {
    rootDir.appendingPathComponent(slot, isDirectory: true)
  }

  private func currentFingerprint() -> String {
    Bundle.main.object(forInfoDictionaryKey: "SkyBundleNativeFingerprint") as? String ?? ""
  }

  private func currentPublicKeyPem() -> String {
    Bundle.main.object(forInfoDictionaryKey: "SkyBundlePublicKey") as? String ?? ""
  }

  public func verifyEd25519Signature(payload: String, signature: String) -> Bool {
    let pem = currentPublicKeyPem().trimmingCharacters(in: .whitespacesAndNewlines)
    if pem.isEmpty {
      return true
    }
    guard signature.hasPrefix("ed25519:") else { return false }
    let sigBase64 = String(signature.dropFirst("ed25519:".count))
    guard let sigData = Data(base64Encoded: sigBase64),
          let payloadData = payload.data(using: .utf8) else {
      return false
    }

    let stripped = pem
      .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
      .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
      .components(separatedBy: .whitespacesAndNewlines)
      .joined()
    guard let spkiData = Data(base64Encoded: stripped), spkiData.count >= 32 else {
      return false
    }
    let rawKey = spkiData.suffix(32)
    guard let pubKey = try? Curve25519.Signing.PublicKey(rawRepresentation: rawKey) else {
      return false
    }
    return pubKey.isValidSignature(sigData, for: payloadData)
  }

  public func verifyAndDownloadBundle(
    urlString: String,
    expectedSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String,
    completion: @escaping (Bool) -> Void
  ) {
    guard verifyEd25519Signature(payload: canonicalPayload, signature: signature),
          let url = URL(string: urlString) else {
      completion(false)
      return
    }

    let task = URLSession.shared.downloadTask(with: url) { [weak self] tempURL, response, error in
      guard let self = self,
            error == nil,
            let http = response as? HTTPURLResponse,
            (200...299).contains(http.statusCode),
            let tempURL = tempURL,
            let data = try? Data(contentsOf: tempURL) else {
        completion(false)
        return
      }

      let digest = SHA256.hash(data: data)
      let hex = digest.map { String(format: "%02x", $0) }.joined()
      guard hex.lowercased() == expectedSha256.lowercased() else {
        try? self.fileManager.removeItem(at: tempURL)
        completion(false)
        return
      }

      let ok = self.stageBundle(
        atPath: tempURL.path,
        updateId: updateId,
        nativeFingerprint: nativeFingerprint
      )
      try? self.fileManager.removeItem(at: tempURL)
      completion(ok)
    }
    task.resume()
  }

  private func readUInt32BE(_ data: Data, at offset: Int) -> Int {
    let b0 = Int(data[offset]) << 24
    let b1 = Int(data[offset + 1]) << 16
    let b2 = Int(data[offset + 2]) << 8
    let b3 = Int(data[offset + 3])
    return b0 | b1 | b2 | b3
  }

  public func applySkyPatch(oldData: Data, compressedPatch: Data) -> Data? {
    guard let patch = try? (compressedPatch as NSData).decompressed(using: .zlib) as Data else {
      return nil
    }
    let magic = Data("SKYPATCH1".utf8)
    guard patch.count >= magic.count + 4,
          patch.prefix(magic.count) == magic else {
      return nil
    }
    let targetLen = readUInt32BE(patch, at: magic.count)
    var out = Data(capacity: targetLen)
    var p = magic.count + 4

    while p < patch.count {
      let op = patch[p]
      p += 1
      if op == 0x01 {
        guard p + 8 <= patch.count else { return nil }
        let oldOffset = readUInt32BE(patch, at: p)
        let len = readUInt32BE(patch, at: p + 4)
        p += 8
        guard oldOffset + len <= oldData.count else { return nil }
        out.append(oldData[oldOffset..<(oldOffset + len)])
      } else if op == 0x02 {
        guard p + 4 <= patch.count else { return nil }
        let len = readUInt32BE(patch, at: p)
        p += 4
        guard p + len <= patch.count else { return nil }
        out.append(patch[p..<(p + len)])
        p += len
      } else {
        return nil
      }
    }
    return out.count == targetLen ? out : nil
  }

  private func downloadWithResume(
    urlString: String,
    destURL: URL,
    completion: @escaping (Bool) -> Void
  ) {
    guard let url = URL(string: urlString) else {
      completion(false)
      return
    }
    var req = URLRequest(url: url)
    let existingSize: Int64 = (try? fileManager.attributesOfItem(atPath: destURL.path)[.size] as? Int64) ?? 0
    if existingSize > 0 {
      req.setValue("bytes=\(existingSize)-", forHTTPHeaderField: "Range")
    }
    let task = URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
      guard let self = self,
            error == nil,
            let http = response as? HTTPURLResponse,
            let data = data else {
        completion(false)
        return
      }
      if http.statusCode == 206, existingSize > 0,
         let handle = try? FileHandle(forWritingTo: destURL) {
        handle.seekToEndOfFile()
        handle.write(data)
        try? handle.close()
        completion(true)
      } else if (200...299).contains(http.statusCode) {
        do {
          try data.write(to: destURL, options: .atomic)
          completion(true)
        } catch {
          completion(false)
        }
      } else {
        completion(false)
      }
    }
    task.resume()
  }

  public func verifyAndApplyUpdate(
    fullUrl: String,
    fullSha256: String,
    patchUrl: String,
    patchSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String,
    completion: @escaping (Bool) -> Void
  ) {
    guard verifyEd25519Signature(payload: canonicalPayload, signature: signature) else {
      completion(false)
      return
    }

    let state = loadState()
    let activeBundleURL: URL? = (state.activeSlot == "slot_a" || state.activeSlot == "slot_b")
      ? slotDir(state.activeSlot).appendingPathComponent("main.jsbundle")
      : nil

    let fallbackFull = { [weak self] in
      self?.verifyAndDownloadBundle(
        urlString: fullUrl,
        expectedSha256: fullSha256,
        updateId: updateId,
        nativeFingerprint: nativeFingerprint,
        canonicalPayload: canonicalPayload,
        signature: signature,
        completion: completion
      )
    }

    if !patchUrl.isEmpty,
       let baseURL = activeBundleURL,
       let baseData = try? Data(contentsOf: baseURL) {
      let patchFile = fileManager.temporaryDirectory.appendingPathComponent("skybundle_\(updateId).patch")
      downloadWithResume(urlString: patchUrl, destURL: patchFile) { [weak self] ok in
        guard let self = self, ok,
              let patchData = try? Data(contentsOf: patchFile) else {
          try? self?.fileManager.removeItem(at: patchFile)
          fallbackFull()
          return
        }
        try? self.fileManager.removeItem(at: patchFile)

        let patchDigest = SHA256.hash(data: patchData).map { String(format: "%02x", $0) }.joined()
        guard patchDigest.lowercased() == patchSha256.lowercased(),
              let patchedData = self.applySkyPatch(oldData: baseData, compressedPatch: patchData) else {
          fallbackFull()
          return
        }

        let fullDigest = SHA256.hash(data: patchedData).map { String(format: "%02x", $0) }.joined()
        guard fullDigest.lowercased() == fullSha256.lowercased() else {
          fallbackFull()
          return
        }

        let patchedFile = self.fileManager.temporaryDirectory.appendingPathComponent("skybundle_\(updateId).bundle")
        do {
          try patchedData.write(to: patchedFile, options: .atomic)
          let staged = self.stageBundle(
            atPath: patchedFile.path,
            updateId: updateId,
            nativeFingerprint: nativeFingerprint
          )
          try? self.fileManager.removeItem(at: patchedFile)
          completion(staged)
        } catch {
          fallbackFull()
        }
      }
      return
    }

    fallbackFull()
  }

  private func currentAppVersion() -> String {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
    return "\(short)+\(build)"
  }

  private func ensureRootDir() {
    if !fileManager.fileExists(atPath: rootDir.path) {
      try? fileManager.createDirectory(at: rootDir, withIntermediateDirectories: true)
    }
  }

  func loadState() -> SkyBundleState {
    let fp = currentFingerprint()
    let ver = currentAppVersion()
    guard let data = try? Data(contentsOf: stateURL),
          let decoded = try? JSONDecoder().decode(SkyBundleState.self, from: data) else {
      return SkyBundleState.initial(fingerprint: fp, appVersion: ver)
    }
    return decoded
  }

  func saveState(_ state: SkyBundleState) {
    ensureRootDir()
    if let data = try? JSONEncoder().encode(state) {
      try? data.write(to: stateURL, options: .atomic)
    }
  }

  /// Resolves the JS bundle URL before React Native initializes.
  /// Handles native fingerprint invalidation and crash-loop rollbacks.
  @objc public func resolveBundleURL(fallbackURL: URL?) -> URL? {
    let fp = currentFingerprint()
    let ver = currentAppVersion()
    var state = loadState()

    // 1. Native Store Upgrade Guard: purge stale OTA bundles if binary changed.
    if state.nativeFingerprint != fp || state.appVersion != ver {
      purgeAllSlots()
      state = SkyBundleState.initial(fingerprint: fp, appVersion: ver)
      saveState(state)
      return fallbackURL
    }

    // 2. Crash-Loop Watchdog: if pendingSlot failed to markHealthy() on prior boot.
    if let pending = state.pendingSlot, pending == state.activeSlot {
      state.bootAttempts += 1
      if state.bootAttempts >= maxBootAttempts {
        if let failedId = state.pendingUpdateId, !failedId.isEmpty {
          state.blacklistedUpdateIds.append(failedId)
          state.rolledBackFrom = failedId
        }
        state.activeSlot = state.confirmedSlot
        state.activeUpdateId = state.confirmedUpdateId
        state.pendingSlot = nil
        state.pendingUpdateId = nil
        state.bootAttempts = 0
      }
      saveState(state)
    }

    // 3. Return active OTA bundle if valid, otherwise embedded fallback.
    if state.activeSlot == "slot_a" || state.activeSlot == "slot_b" {
      let bundleURL = slotDir(state.activeSlot).appendingPathComponent("main.jsbundle")
      if fileManager.fileExists(atPath: bundleURL.path) {
        return bundleURL
      }
    }

    return fallbackURL
  }

  @objc public func markHealthy() {
    var state = loadState()
    state.confirmedSlot = state.activeSlot
    state.confirmedUpdateId = state.activeUpdateId
    state.pendingSlot = nil
    state.pendingUpdateId = nil
    state.bootAttempts = 0
    state.rolledBackFrom = ""
    saveState(state)
  }

  @objc public func stageBundle(atPath sourcePath: String, updateId: String, nativeFingerprint: String) -> Bool {
    let fp = currentFingerprint()
    guard nativeFingerprint == fp else {
      return false
    }

    var state = loadState()
    if state.blacklistedUpdateIds.contains(updateId) {
      return false
    }

    let targetSlot = state.activeSlot == "slot_a" ? "slot_b" : "slot_a"
    let targetDir = slotDir(targetSlot)
    let destBundle = targetDir.appendingPathComponent("main.jsbundle")

    do {
      if fileManager.fileExists(atPath: targetDir.path) {
        try fileManager.removeItem(at: targetDir)
      }
      try fileManager.createDirectory(at: targetDir, withIntermediateDirectories: true)

      let rawData = try Data(contentsOf: URL(fileURLWithPath: sourcePath))
      if let entries = extractSkyArchive(compressed: rawData) {
        for (relPath, fileData) in entries {
          if relPath.contains("..") { continue }
          let outURL = targetDir.appendingPathComponent(relPath)
          try fileManager.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)
          try fileData.write(to: outURL, options: .atomic)
        }
      } else {
        try fileManager.copyItem(atPath: sourcePath, toPath: destBundle.path)
      }

      state.activeSlot = targetSlot
      state.activeUpdateId = updateId
      state.pendingSlot = targetSlot
      state.pendingUpdateId = updateId
      state.bootAttempts = 0
      saveState(state)
      return true
    } catch {
      return false
    }
  }

  private func extractSkyArchive(compressed: Data) -> [(String, Data)]? {
    guard let raw = try? (compressed as NSData).decompressed(using: .zlib) as Data else {
      return nil
    }
    let magic = Data("SKYARC1".utf8)
    guard raw.count >= magic.count + 4, raw.prefix(magic.count) == magic else {
      return nil
    }
    let count = readUInt32BE(raw, at: magic.count)
    var pos = magic.count + 4
    var entries: [(String, Data)] = []
    for _ in 0..<count {
      guard pos + 2 <= raw.count else { return nil }
      let pathLen = (Int(raw[pos]) << 8) | Int(raw[pos + 1])
      pos += 2
      guard pos + pathLen + 4 <= raw.count,
            let relPath = String(data: raw[pos..<(pos + pathLen)], encoding: .utf8) else {
        return nil
      }
      pos += pathLen
      let dataLen = readUInt32BE(raw, at: pos)
      pos += 4
      guard pos + dataLen <= raw.count else { return nil }
      entries.append((relPath, raw[pos..<(pos + dataLen)]))
      pos += dataLen
    }
    return entries
  }

  @objc public func clearUpdates() {
    purgeAllSlots()
    let fresh = SkyBundleState.initial(fingerprint: currentFingerprint(), appVersion: currentAppVersion())
    saveState(fresh)
  }

  private func purgeAllSlots() {
    try? fileManager.removeItem(at: slotDir("slot_a"))
    try? fileManager.removeItem(at: slotDir("slot_b"))
  }
}
