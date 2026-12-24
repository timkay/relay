#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>
#import <arpa/inet.h>
#import <ifaddrs.h>
#import <netdb.h>

// Only data crosses this provider's polling interface. Bonjour delegates run
// on the main loop; blocking DNS runs on a serial queue and never enters JS.
@interface RelayDiscovery : NSObject <NSNetServiceBrowserDelegate, NSNetServiceDelegate>
@property(nonatomic, strong) NSMutableArray<NSNetServiceBrowser *> *browsers;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSNetService *> *services;
@property(nonatomic, strong) NSMutableArray<NSDictionary *> *events;
@property(nonatomic, strong) dispatch_queue_t resolver;
@property(nonatomic) NSUInteger generation;
@property(nonatomic) BOOL closed;
@end

@implementation RelayDiscovery
- (instancetype)init {
    if ((self = [super init])) {
        _browsers = [NSMutableArray new];
        _services = [NSMutableDictionary new];
        _events = [NSMutableArray new];
        _resolver = dispatch_queue_create("com.thingcontrol.relay.dns", DISPATCH_QUEUE_SERIAL);
    }
    return self;
}
- (void)emit:(NSDictionary *)event {
    if (self.closed) return;
    if (self.events.count >= 512) [self.events removeObjectAtIndex:0];
    [self.events addObject:event];
}
- (NSString *)drain {
    NSData *data = [NSJSONSerialization dataWithJSONObject:self.events options:0 error:nil];
    [self.events removeAllObjects];
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"[]";
}
- (NSString *)key:(NSNetService *)service {
    return [NSString stringWithFormat:@"%@|%@|%@", service.name, service.type, service.domain];
}
- (void)stopBrowsing {
    for (NSNetServiceBrowser *browser in self.browsers) { browser.delegate = nil; [browser stop]; }
    for (NSNetService *service in self.services.allValues) { service.delegate = nil; [service stop]; }
    [self.browsers removeAllObjects]; [self.services removeAllObjects];
}
- (void)start {
    if (self.closed) return;
    [self stopBrowsing];
    for (NSString *type in @[@"_rfb._tcp.", @"_rdp._tcp."]) {
        NSNetServiceBrowser *browser = [NSNetServiceBrowser new];
        browser.delegate = self; [self.browsers addObject:browser];
        [browser searchForServicesOfType:type inDomain:@"local."];
    }
}
- (void)netServiceBrowser:(NSNetServiceBrowser *)browser didFindService:(NSNetService *)service moreComing:(BOOL)more {
    if (self.closed || self.services.count >= 256) return;
    NSString *key = [self key:service];
    NSNetService *old = self.services[key]; old.delegate = nil; [old stop];
    self.services[key] = service; service.delegate = self;
    [service resolveWithTimeout:10];
}
- (void)netServiceBrowser:(NSNetServiceBrowser *)browser didRemoveService:(NSNetService *)service moreComing:(BOOL)more {
    NSString *key = [self key:service];
    NSNetService *old = self.services[key]; old.delegate = nil; [old stop];
    [self.services removeObjectForKey:key]; [self emit:@{@"lost":key}];
}
- (void)netServiceBrowser:(NSNetServiceBrowser *)browser didNotSearch:(NSDictionary *)error {
    [self emit:@{@"error":@"Discovery could not start. Check Relay's Local Network access in Settings."}];
}
- (void)netServiceDidResolveAddress:(NSNetService *)service {
    if (self.closed || self.services[[self key:service]] != service) return;
    for (NSData *data in service.addresses) {
        if (data.length < sizeof(struct sockaddr_in)) continue;
        const struct sockaddr_in *address = data.bytes;
        if (address->sin_family != AF_INET) continue;
        char text[INET_ADDRSTRLEN];
        if (!inet_ntop(AF_INET, &address->sin_addr, text, sizeof(text))) continue;
        NSString *host = [NSString stringWithUTF8String:text];
        NSString *backend = [service.type containsString:@"_rdp"] ? @"rdp" : @"vnc";
        NSDictionary *txt = service.TXTRecordData ? [NSNetService dictionaryFromTXTRecordData:service.TXTRecordData] : @{};
        NSString *connection = [[NSString alloc] initWithData:txt[@"connection"] ?: [NSData data] encoding:NSUTF8StringEncoding];
        if ([connection isEqualToString:@"apple"]) backend = @"apple";
        [self emit:@{@"discovered":@YES, @"service":[self key:service], @"name":service.name,
                     @"host":host, @"address":host, @"port":@(service.port), @"backend":backend}];
        return;
    }
}
- (void)netService:(NSNetService *)service didNotResolve:(NSDictionary *)error {
    service.delegate = nil; [service stop];
    [self.services removeObjectForKey:[self key:service]];
}
- (void)resolve:(NSString *)request host:(NSString *)host {
    if (self.closed) return;
    NSUInteger generation = self.generation;
    dispatch_async(self.resolver, ^{
        struct addrinfo hints = {0}, *result = NULL;
        hints.ai_family = AF_INET; hints.ai_socktype = SOCK_STREAM;
        NSString *address = nil;
        if (!getaddrinfo(host.UTF8String, NULL, &hints, &result)) {
            for (struct addrinfo *item = result; item; item = item->ai_next) {
                char text[INET_ADDRSTRLEN];
                if (item->ai_family == AF_INET && inet_ntop(AF_INET,
                    &((struct sockaddr_in *)item->ai_addr)->sin_addr, text, sizeof(text))) {
                    address = [NSString stringWithUTF8String:text]; break;
                }
            }
            freeaddrinfo(result);
        }
        NSDictionary *event = address ? @{@"resolved":request, @"address":address}
            : @{@"resolved":request, @"error":@"Cannot resolve an IPv4 address for this host"};
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self.closed && generation == self.generation) [self emit:event];
        });
    });
}
- (BOOL)isLocalAddress:(NSString *)host {
    struct in_addr address;
    if (inet_pton(AF_INET, host.UTF8String, &address) != 1) return NO;
    if ((ntohl(address.s_addr) >> 24) == 127) return YES;
    struct ifaddrs *interfaces = NULL;
    if (getifaddrs(&interfaces)) return NO;
    BOOL found = NO;
    for (struct ifaddrs *item = interfaces; item; item = item->ifa_next) {
        if (item->ifa_addr && item->ifa_addr->sa_family == AF_INET &&
            ((struct sockaddr_in *)item->ifa_addr)->sin_addr.s_addr == address.s_addr) { found = YES; break; }
    }
    freeifaddrs(interfaces); return found;
}
- (void)close {
    self.closed = YES; self.generation++;
    [self stopBrowsing]; [self.events removeAllObjects];
}
@end
