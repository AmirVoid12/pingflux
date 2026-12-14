#ifndef PINGFLUX_PLATFORM_H
#define PINGFLUX_PLATFORM_H

/*
 * Platform abstraction for the ICMP backend.
 *
 * addon.c (N-API glue, result objects, statistics) is platform independent and
 * only talks to the backend through platform_ping(). Each supported OS provides
 * exactly one implementation:
 *
 *   Linux   -> ping_posix.c  (SOCK_DGRAM / SOCK_RAW ICMP sockets)
 *   macOS   -> ping_posix.c  (same file: SOCK_DGRAM / SOCK_RAW ICMP sockets; the
 *                             Apple differences are isolated in socket.c / icmp.c)
 *   Windows -> ping_win.c    (IcmpSendEcho / Icmp6SendEcho2 from iphlpapi)
 */

#include <stddef.h>

#define IP_VERSION_4 4
#define IP_VERSION_6 6

#define PING_MAX_COUNT 64
#define PING_ERR_LEN   96
#define PING_IFACE_LEN 32

/* Outcome of a single echo request. -1 means "unknown" for ttl / icmp_*. */
typedef struct {
    int ok;
    double latency_ms;
    int ttl;
    int icmp_type;
    int icmp_code;
    /* Address that answered (target or router); empty when nothing answered. */
    char from[46];
    char error_reason[PING_ERR_LEN];
} probe_result_t;

typedef struct {
    char host[64];
    int ip_version;
    int id;
    int seq_start;
    int timeout_ms;
    int count;
    int ttl;
    /* Network interface to send through ("en0", "eth0"); empty = let the routing table decide. */
    char iface[32];
} ping_params_t;

/*
 * Send params->count echo requests (1..PING_MAX_COUNT), one after the other,
 * and fill results[0..count-1].
 *
 * Returns the number of results written (>= 1), or -1 on a fatal error
 * (e.g. the socket / ICMP handle could not be opened). On -1 a machine
 * readable code such as "ERR_SOCKET_OPEN_FAILED:<os error>" is written to
 * `fatal`.
 */
int platform_ping(const ping_params_t *params, probe_result_t *results,
                  char *fatal, size_t fatal_len);

#endif
