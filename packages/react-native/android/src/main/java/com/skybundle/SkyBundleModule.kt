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
  fun clearUpdates(promise: Promise) {
    SkyBundleBootLoader.clearUpdates(reactContext)
    promise.resolve(null)
  }
}
