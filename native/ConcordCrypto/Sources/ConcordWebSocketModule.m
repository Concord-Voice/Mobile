#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(ConcordWebSocketModule, RCTEventEmitter)

RCT_EXTERN_METHOD(connect:(NSString *)socketId
                  url:(NSString *)url
                  origin:(NSString *)origin)
RCT_EXTERN_METHOD(send:(NSString *)socketId
                  text:(NSString *)text)
RCT_EXTERN_METHOD(close:(NSString *)socketId
                  code:(NSInteger)code
                  reason:(NSString *)reason)

@end
