package com.skybundle

import android.content.Context
import android.content.pm.PackageManager
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.zip.Inflater

data class SkyBundleState(
  var activeSlot: String = "embedded",
  var activeUpdateId: String = "",
  var confirmedSlot: String = "embedded",
  var confirmedUpdateId: String = "",
  var pendingSlot: String? = null,
  var pendingUpdateId: String? = null,
  var bootAttempts: Int = 0,
  var nativeFingerprint: String = "",
  var appVersion: String = "",
  var blacklistedUpdateIds: MutableList<String> = mutableListOf(),
  var rolledBackFrom: String = ""
) {
  fun toJson(): JSONObject {
    val obj = JSONObject()
    obj.put("activeSlot", activeSlot)
    obj.put("activeUpdateId", activeUpdateId)
    obj.put("confirmedSlot", confirmedSlot)
    obj.put("confirmedUpdateId", confirmedUpdateId)
    obj.put("pendingSlot", pendingSlot ?: JSONObject.NULL)
    obj.put("pendingUpdateId", pendingUpdateId ?: JSONObject.NULL)
    obj.put("bootAttempts", bootAttempts)
    obj.put("nativeFingerprint", nativeFingerprint)
    obj.put("appVersion", appVersion)
    obj.put("blacklistedUpdateIds", JSONArray(blacklistedUpdateIds))
    obj.put("rolledBackFrom", rolledBackFrom)
    return obj
  }

  companion object {
    fun fromJson(obj: JSONObject): SkyBundleState {
      val list = mutableListOf<String>()
      val arr = obj.optJSONArray("blacklistedUpdateIds")
      if (arr != null) {
        for (i in 0 until arr.length()) {
          list.add(arr.getString(i))
        }
      }
      return SkyBundleState(
        activeSlot = obj.optString("activeSlot", "embedded"),
        activeUpdateId = obj.optString("activeUpdateId", ""),
        confirmedSlot = obj.optString("confirmedSlot", "embedded"),
        confirmedUpdateId = obj.optString("confirmedUpdateId", ""),
        pendingSlot = if (obj.isNull("pendingSlot")) null else obj.optString("pendingSlot"),
        pendingUpdateId = if (obj.isNull("pendingUpdateId")) null else obj.optString("pendingUpdateId"),
        bootAttempts = obj.optInt("bootAttempts", 0),
        nativeFingerprint = obj.optString("nativeFingerprint", ""),
        appVersion = obj.optString("appVersion", ""),
        blacklistedUpdateIds = list,
        rolledBackFrom = obj.optString("rolledBackFrom", "")
      )
    }
  }
}

object SkyBundleBootLoader {
  private const val MAX_BOOT_ATTEMPTS = 2

  private fun rootDir(context: Context): File {
    val dir = File(context.filesDir, "skybundle")
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  private fun stateFile(context: Context): File = File(rootDir(context), "state.json")

  private fun slotDir(context: Context, slot: String): File = File(rootDir(context), slot)

  private fun currentFingerprint(context: Context): String {
    return try {
      val appInfo = context.packageManager.getApplicationInfo(
        context.packageName,
        PackageManager.GET_META_DATA
      )
      appInfo.metaData?.getString("SkyBundleNativeFingerprint") ?: ""
    } catch (_: Exception) {
      ""
    }
  }

  private fun currentPublicKeyPem(context: Context): String {
    return try {
      val appInfo = context.packageManager.getApplicationInfo(
        context.packageName,
        PackageManager.GET_META_DATA
      )
      appInfo.metaData?.getString("SkyBundlePublicKey") ?: ""
    } catch (_: Exception) {
      ""
    }
  }

  fun verifyEd25519Signature(context: Context, payload: String, signature: String): Boolean {
    val pem = currentPublicKeyPem(context).trim()
    if (pem.isEmpty()) return true
    if (!signature.startsWith("ed25519:")) return false
    return try {
      val sigBytes = Base64.decode(signature.removePrefix("ed25519:"), Base64.DEFAULT)
      val stripped = pem
        .replace("-----BEGIN PUBLIC KEY-----", "")
        .replace("-----END PUBLIC KEY-----", "")
        .replace("\\s".toRegex(), "")
      val spkiBytes = Base64.decode(stripped, Base64.DEFAULT)
      val pubKey = KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(spkiBytes))
      val verifier = Signature.getInstance("Ed25519")
      verifier.initVerify(pubKey)
      verifier.update(payload.toByteArray(Charsets.UTF_8))
      verifier.verify(sigBytes)
    } catch (_: Exception) {
      false
    }
  }

  fun verifyAndDownloadBundle(
    context: Context,
    urlString: String,
    expectedSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String
  ): Boolean {
    if (!verifyEd25519Signature(context, canonicalPayload, signature)) {
      return false
    }
    val tmpFile = File(context.cacheDir, "skybundle_$updateId.tmp")
    return try {
      val conn = URL(urlString).openConnection() as HttpURLConnection
      conn.connectTimeout = 15_000
      conn.readTimeout = 30_000
      if (conn.responseCode !in 200..299) {
        return false
      }
      val digest = MessageDigest.getInstance("SHA-256")
      conn.inputStream.use { input ->
        tmpFile.outputStream().use { output ->
          val buf = ByteArray(8192)
          while (true) {
            val read = input.read(buf)
            if (read <= 0) break
            digest.update(buf, 0, read)
            output.write(buf, 0, read)
          }
        }
      }
      val actualHex = digest.digest().joinToString("") { "%02x".format(it) }
      if (!actualHex.equals(expectedSha256, ignoreCase = true)) {
        return false
      }
      stageBundle(context, tmpFile.absolutePath, updateId, nativeFingerprint)
    } catch (_: Exception) {
      false
    } finally {
      if (tmpFile.exists()) tmpFile.delete()
    }
  }

  private fun inflateRaw(compressed: ByteArray): ByteArray? {
    return try {
      val inflater = Inflater(true)
      inflater.setInput(compressed)
      val out = ByteArrayOutputStream()
      val buf = ByteArray(8192)
      while (!inflater.finished()) {
        val count = inflater.inflate(buf)
        if (count == 0 && inflater.needsInput()) break
        out.write(buf, 0, count)
      }
      inflater.end()
      out.toByteArray()
    } catch (_: Exception) {
      null
    }
  }

  fun applySkyPatch(oldData: ByteArray, compressedPatch: ByteArray): ByteArray? {
    val patch = inflateRaw(compressedPatch) ?: return null
    val magic = "SKYPATCH1".toByteArray(Charsets.US_ASCII)
    if (patch.size < magic.size + 4) return null
    for (i in magic.indices) {
      if (patch[i] != magic[i]) return null
    }
    val buf = ByteBuffer.wrap(patch)
    buf.position(magic.size)
    val targetLen = buf.int
    if (targetLen < 0) return null

    val out = ByteArray(targetLen)
    var outPos = 0

    while (buf.hasRemaining()) {
      val op = buf.get().toInt() and 0xFF
      if (op == 0x01) {
        if (buf.remaining() < 8) return null
        val oldOffset = buf.int
        val len = buf.int
        if (oldOffset < 0 || len < 0 || oldOffset + len > oldData.size || outPos + len > targetLen) {
          return null
        }
        System.arraycopy(oldData, oldOffset, out, outPos, len)
        outPos += len
      } else if (op == 0x02) {
        if (buf.remaining() < 4) return null
        val len = buf.int
        if (len < 0 || buf.remaining() < len || outPos + len > targetLen) {
          return null
        }
        buf.get(out, outPos, len)
        outPos += len
      } else {
        return null
      }
    }
    return if (outPos == targetLen) out else null
  }

  private fun downloadWithResume(urlString: String, destFile: File): Boolean {
    return try {
      val existingSize = if (destFile.exists()) destFile.length() else 0L
      val conn = URL(urlString).openConnection() as HttpURLConnection
      conn.connectTimeout = 15_000
      conn.readTimeout = 30_000
      if (existingSize > 0L) {
        conn.setRequestProperty("Range", "bytes=$existingSize-")
      }
      val code = conn.responseCode
      if (code == 206 && existingSize > 0L) {
        conn.inputStream.use { input ->
          FileOutputStream(destFile, true).use { output ->
            input.copyTo(output)
          }
        }
        true
      } else if (code in 200..299) {
        conn.inputStream.use { input ->
          destFile.outputStream().use { output ->
            input.copyTo(output)
          }
        }
        true
      } else {
        false
      }
    } catch (_: Exception) {
      false
    }
  }

  private fun sha256Hex(data: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(data)
    return digest.joinToString("") { "%02x".format(it) }
  }

  fun verifyAndApplyUpdate(
    context: Context,
    fullUrl: String,
    fullSha256: String,
    patchUrl: String,
    patchSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String
  ): Boolean {
    if (!verifyEd25519Signature(context, canonicalPayload, signature)) {
      return false
    }

    val state = loadState(context)
    val baseFile = if (state.activeSlot == "slot_a" || state.activeSlot == "slot_b") {
      File(slotDir(context, state.activeSlot), "index.android.bundle")
    } else {
      null
    }

    if (patchUrl.isNotEmpty() && baseFile != null && baseFile.exists()) {
      val patchFile = File(context.cacheDir, "skybundle_$updateId.patch")
      try {
        if (downloadWithResume(patchUrl, patchFile)) {
          val patchBytes = patchFile.readBytes()
          if (sha256Hex(patchBytes).equals(patchSha256, ignoreCase = true)) {
            val patchedBytes = applySkyPatch(baseFile.readBytes(), patchBytes)
            if (patchedBytes != null && sha256Hex(patchedBytes).equals(fullSha256, ignoreCase = true)) {
              val outFile = File(context.cacheDir, "skybundle_$updateId.bundle")
              outFile.writeBytes(patchedBytes)
              val staged = stageBundle(context, outFile.absolutePath, updateId, nativeFingerprint)
              outFile.delete()
              if (staged) return true
            }
          }
        }
      } catch (_: Exception) {
        // Fall through to full-bundle download
      } finally {
        if (patchFile.exists()) patchFile.delete()
      }
    }

    return verifyAndDownloadBundle(
      context,
      fullUrl,
      fullSha256,
      updateId,
      nativeFingerprint,
      canonicalPayload,
      signature
    )
  }

  private fun currentAppVersion(context: Context): String {
    return try {
      val pkg = context.packageManager.getPackageInfo(context.packageName, 0)
      "${pkg.versionName ?: "0.0.0"}+${pkg.longVersionCode}"
    } catch (_: Exception) {
      "0.0.0+0"
    }
  }

  fun loadState(context: Context): SkyBundleState {
    val fp = currentFingerprint(context)
    val ver = currentAppVersion(context)
    val file = stateFile(context)
    if (!file.exists()) {
      return SkyBundleState(nativeFingerprint = fp, appVersion = ver)
    }
    return try {
      SkyBundleState.fromJson(JSONObject(file.readText()))
    } catch (_: Exception) {
      SkyBundleState(nativeFingerprint = fp, appVersion = ver)
    }
  }

  private fun saveState(context: Context, state: SkyBundleState) {
    val target = stateFile(context)
    val tmp = File(rootDir(context), "state.json.tmp")
    tmp.writeText(state.toJson().toString())
    tmp.renameTo(target)
  }

  /**
   * Resolves the JS bundle file path before React Native initializes.
   * Returns null when the embedded asset bundle should be used.
   */
  @JvmStatic
  fun getJSBundleFile(context: Context): String? {
    val fp = currentFingerprint(context)
    val ver = currentAppVersion(context)
    var state = loadState(context)

    // 1. Native Store Upgrade Guard: purge stale OTA bundles if binary changed.
    if (state.nativeFingerprint != fp || state.appVersion != ver) {
      purgeAllSlots(context)
      state = SkyBundleState(nativeFingerprint = fp, appVersion = ver)
      saveState(context, state)
      return null
    }

    // 2. Crash-Loop Watchdog: revert if prior boot failed before markHealthy().
    if (state.pendingSlot != null && state.pendingSlot == state.activeSlot) {
      state.bootAttempts += 1
      if (state.bootAttempts >= MAX_BOOT_ATTEMPTS) {
        val failedId = state.pendingUpdateId
        if (!failedId.isNullOrEmpty()) {
          state.blacklistedUpdateIds.add(failedId)
          state.rolledBackFrom = failedId
        }
        state.activeSlot = state.confirmedSlot
        state.activeUpdateId = state.confirmedUpdateId
        state.pendingSlot = null
        state.pendingUpdateId = null
        state.bootAttempts = 0
      }
      saveState(context, state)
    }

    // 3. Return active OTA bundle path if present.
    if (state.activeSlot == "slot_a" || state.activeSlot == "slot_b") {
      val bundleFile = File(slotDir(context, state.activeSlot), "index.android.bundle")
      if (bundleFile.exists()) {
        return bundleFile.absolutePath
      }
    }
    return null
  }

  fun markHealthy(context: Context) {
    val state = loadState(context)
    state.confirmedSlot = state.activeSlot
    state.confirmedUpdateId = state.activeUpdateId
    state.pendingSlot = null
    state.pendingUpdateId = null
    state.bootAttempts = 0
    state.rolledBackFrom = ""
    saveState(context, state)
  }

  fun stageBundle(
    context: Context,
    sourcePath: String,
    updateId: String,
    nativeFingerprint: String
  ): Boolean {
    if (nativeFingerprint != currentFingerprint(context)) {
      return false
    }
    val state = loadState(context)
    if (state.blacklistedUpdateIds.contains(updateId)) {
      return false
    }

    val targetSlot = if (state.activeSlot == "slot_a") "slot_b" else "slot_a"
    val targetDir = slotDir(context, targetSlot)
    val destBundle = File(targetDir, "index.android.bundle")

    return try {
      if (targetDir.exists()) targetDir.deleteRecursively()
      targetDir.mkdirs()

      val rawData = File(sourcePath).readBytes()
      val archiveEntries = extractSkyArchive(rawData)
      if (archiveEntries != null) {
        for ((relPath, fileData) in archiveEntries) {
          if (relPath.contains("..")) continue
          val outFile = File(targetDir, relPath)
          outFile.parentFile?.mkdirs()
          outFile.writeBytes(fileData)
        }
      } else {
        File(sourcePath).copyTo(destBundle, overwrite = true)
      }

      state.activeSlot = targetSlot
      state.activeUpdateId = updateId
      state.pendingSlot = targetSlot
      state.pendingUpdateId = updateId
      state.bootAttempts = 0
      saveState(context, state)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun extractSkyArchive(compressed: ByteArray): List<Pair<String, ByteArray>>? {
    val raw = inflateRaw(compressed) ?: return null
    val magic = "SKYARC1".toByteArray(Charsets.US_ASCII)
    if (raw.size < magic.size + 4) return null
    for (i in magic.indices) {
      if (raw[i] != magic[i]) return null
    }
    val buf = ByteBuffer.wrap(raw)
    buf.position(magic.size)
    val count = buf.int
    if (count < 0) return null
    val entries = mutableListOf<Pair<String, ByteArray>>()
    for (i in 0 until count) {
      if (buf.remaining() < 2) return null
      val pathLen = buf.short.toInt() and 0xFFFF
      if (buf.remaining() < pathLen + 4) return null
      val pathBytes = ByteArray(pathLen)
      buf.get(pathBytes)
      val relPath = String(pathBytes, Charsets.UTF_8)
      val dataLen = buf.int
      if (dataLen < 0 || buf.remaining() < dataLen) return null
      val data = ByteArray(dataLen)
      buf.get(data)
      entries.add(relPath to data)
    }
    return entries
  }

  fun clearUpdates(context: Context) {
    purgeAllSlots(context)
    saveState(
      context,
      SkyBundleState(
        nativeFingerprint = currentFingerprint(context),
        appVersion = currentAppVersion(context)
      )
    )
  }

  private fun purgeAllSlots(context: Context) {
    slotDir(context, "slot_a").deleteRecursively()
    slotDir(context, "slot_b").deleteRecursively()
  }
}
