#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_REMAP_MODULE(SkyBundle, SkyBundleModule, NSObject)

RCT_EXTERN_METHOD(getBootState:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(markHealthy:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(stageBundle:(NSString *)bundlePath
                  updateId:(NSString *)updateId
                  nativeFingerprint:(NSString *)nativeFingerprint
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(verifyAndDownloadBundle:(NSString *)url
                  expectedSha256:(NSString *)expectedSha256
                  updateId:(NSString *)updateId
                  nativeFingerprint:(NSString *)nativeFingerprint
                  canonicalPayload:(NSString *)canonicalPayload
                  signature:(NSString *)signature
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(verifyAndApplyUpdate:(NSString *)fullUrl
                  fullSha256:(NSString *)fullSha256
                  patchUrl:(NSString *)patchUrl
                  patchSha256:(NSString *)patchSha256
                  updateId:(NSString *)updateId
                  nativeFingerprint:(NSString *)nativeFingerprint
                  canonicalPayload:(NSString *)canonicalPayload
                  signature:(NSString *)signature
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(clearUpdates:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(reloadApp:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end
