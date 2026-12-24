package com.skybundle

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class SkyBundleModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SkyBundle"

  @ReactMethod
  fun getBootState(promise: Promise) {
    val state = SkyBundleBootLoader.loadState(reactContext)
    val map = Arguments.createMap().apply {
      putString("activeSlot", state.activeSlot)
      putString("activeUpdateId", state.activeUpdateId)
      putString("nativeFingerprint", state.nativeFingerprint)
      putString("rolledBackFrom", state.rolledBackFrom)
    }
    promise.resolve(map)
  }

  @ReactMethod
  fun markHealthy(promise: Promise) {
    SkyBundleBootLoader.markHealthy(reactContext)
    promise.resolve(null)
  }

  @ReactMethod
  fun stageBundle(
    bundlePath: String,
    updateId: String,
    nativeFingerprint: String,
    promise: Promise
  ) {
    val ok = SkyBundleBootLoader.stageBundle(
      reactContext,
      bundlePath,
      updateId,
      nativeFingerprint
    )
    promise.resolve(ok)
  }

  @ReactMethod
  fun verifyAndDownloadBundle(
    url: String,
    expectedSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String,
    promise: Promise
  ) {
    Thread {
      val ok = SkyBundleBootLoader.verifyAndDownloadBundle(
        reactContext,
        url,
        expectedSha256,
        updateId,
        nativeFingerprint,
        canonicalPayload,
        signature
      )
      promise.resolve(ok)
    }.start()
  }

  @ReactMethod
  fun verifyAndApplyUpdate(
    fullUrl: String,
    fullSha256: String,
    patchUrl: String,
    patchSha256: String,
    updateId: String,
    nativeFingerprint: String,
    canonicalPayload: String,
    signature: String,
    promise: Promise
  ) {
    Thread {
      val ok = SkyBundleBootLoader.verifyAndApplyUpdate(
        reactContext,
        fullUrl,
        fullSha256,
        patchUrl,
        patchSha256,
        updateId,
        nativeFingerprint,
        canonicalPayload,
        signature
      )
      promise.resolve(ok)
    }.start()
  }

  @ReactMethod
  fun clearUpdates(promise: Promise) {
    SkyBundleBootLoader.clearUpdates(reactContext)
    promise.resolve(null)
  }

  @ReactMethod
  fun reloadApp(promise: Promise) {
    val activity = reactContext.currentActivity
    if (activity == null) {
      promise.resolve(null)
      return
    }
    activity.runOnUiThread {
      activity.recreate()
      promise.resolve(null)
    }
  }
}
