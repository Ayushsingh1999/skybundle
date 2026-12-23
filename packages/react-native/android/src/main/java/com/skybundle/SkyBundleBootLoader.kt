package com.skybundle

import android.content.Context
import android.content.pm.PackageManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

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
      File(sourcePath).copyTo(destBundle, overwrite = true)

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
