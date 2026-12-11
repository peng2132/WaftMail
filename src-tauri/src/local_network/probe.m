#import <Foundation/Foundation.h>
#import <Network/Network.h>

// Asks macOS whether Waft may reach a device on the local network (macOS 15 and later).
//
// Waft's own connections use BSD sockets, and macOS does not reliably pair those with its local
// network prompt: the connection just fails with "no route to host". A Network framework
// connection to the same address shows the prompt, reports while access is denied, and connects
// by itself once the person allows it. The probe only opens a TCP connection and sends nothing.

enum {
    WaftProbePending = 0,
    WaftProbeReady = 1,
    WaftProbeDenied = 2,
    WaftProbeUnreachable = 3,
};

@interface WaftLocalNetworkProbe : NSObject
@property(atomic) int state;
@property(atomic, strong) nw_connection_t connection;
@end

@implementation WaftLocalNetworkProbe
@end

void *waft_local_network_probe_start(const char *host, uint16_t port) {
    if (@available(macOS 15.0, *)) {
        char service[8];
        snprintf(service, sizeof service, "%u", port);
        nw_endpoint_t endpoint = nw_endpoint_create_host(host, service);
        if (!endpoint) return NULL;
        nw_parameters_t parameters = nw_parameters_create_secure_tcp(
            NW_PARAMETERS_DISABLE_PROTOCOL, NW_PARAMETERS_DEFAULT_CONFIGURATION);
        nw_connection_t connection = nw_connection_create(endpoint, parameters);
        if (!connection) return NULL;
        WaftLocalNetworkProbe *probe = [WaftLocalNetworkProbe new];
        probe.connection = connection;
        nw_connection_set_queue(connection, dispatch_queue_create("app.waftmail.local-network", DISPATCH_QUEUE_SERIAL));
        // The handler holds the probe, not the connection; the probe lets go of the connection
        // once it is cancelled, which releases the handler in turn.
        nw_connection_set_state_changed_handler(connection, ^(nw_connection_state_t state, __unused nw_error_t error) {
            switch (state) {
            case nw_connection_state_ready:
                probe.state = WaftProbeReady;
                break;
            case nw_connection_state_waiting: {
                nw_connection_t current = probe.connection;
                nw_path_t path = current ? nw_connection_copy_current_path(current) : nil;
                BOOL denied = path && nw_path_get_unsatisfied_reason(path) == nw_path_unsatisfied_reason_local_network_denied;
                probe.state = denied ? WaftProbeDenied : WaftProbeUnreachable;
                break;
            }
            case nw_connection_state_failed:
                probe.state = WaftProbeUnreachable;
                break;
            case nw_connection_state_cancelled:
                probe.connection = nil;
                break;
            default:
                break;
            }
        });
        nw_connection_start(connection);
        return (__bridge_retained void *)probe;
    }
    return NULL;
}

int waft_local_network_probe_state(void *handle) {
    return ((__bridge WaftLocalNetworkProbe *)handle).state;
}

void waft_local_network_probe_finish(void *handle) {
    WaftLocalNetworkProbe *probe = (__bridge_transfer WaftLocalNetworkProbe *)handle;
    nw_connection_t connection = probe.connection;
    if (connection) nw_connection_cancel(connection);
}
