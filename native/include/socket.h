
#ifndef PINGFLUX_SOCKET_H
#define PINGFLUX_SOCKET_H

#include "platform.h"

#define ICMP_SOCKET_MODE_RAW  1
#define ICMP_SOCKET_MODE_DGRAM 2

/*
 * Does an IPv4 reply read from a SOCK_DGRAM ICMP socket start with the IP header?
 *
 *   Linux : no  - the kernel strips it, the data starts at the ICMP header.
 *   macOS : yes - the datagram socket behaves like a raw socket on receive and
 *           hands over the whole IP packet (verified against Apple's ping(8)
 *           behaviour and independent implementations).
 *
 * IPv6 never delivers the IPv6 header on either socket type, and an IPv4
 * SOCK_RAW socket always delivers the IPv4 header.
 *
 * The macro can be overridden on the compiler command line so that the reply
 * parser can be unit-tested for both layouts on any OS (see native/test).
 */
#ifndef ICMP_V4_DGRAM_HAS_IP_HEADER
#  if defined(__APPLE__)
#    define ICMP_V4_DGRAM_HAS_IP_HEADER 1
#  else
#    define ICMP_V4_DGRAM_HAS_IP_HEADER 0
#  endif
#endif

/* 1 when an IPv4 reply received on a socket opened in `mode` carries an IP header. */
static inline int icmp_v4_has_ip_header(int mode) {
    return mode == ICMP_SOCKET_MODE_RAW || ICMP_V4_DGRAM_HAS_IP_HEADER;
}

int icmp_socket_open(int ip_version, int *out_mode);
void icmp_socket_close(int sock);
int icmp_socket_set_timeout(int sock, int timeout_ms);
int icmp_socket_set_ttl(int sock, int ip_version, int ttl);

/*
 * Pin the socket to a network interface by name.
 *   macOS : IP_BOUND_IF / IPV6_BOUND_IF (Apple's per-socket interface scope, no root needed)
 *   Linux : SO_BINDTODEVICE (unprivileged since Linux 5.7, otherwise needs CAP_NET_RAW)
 * Returns 0 on success, -1 with errno set (ENXIO / ENODEV for an unknown interface).
 */
int icmp_socket_bind_interface(int sock, int ip_version, const char *iface);
int icmp_socket_send(int sock, int ip_version, const char *host, const unsigned char *packet, int packet_len);
int icmp_socket_recv(int sock, unsigned char *buf, int buf_len, int *out_ttl, int ip_version, int mode,
                     char *from_out, size_t from_len_out);

/*
 * Linux datagram ICMP sockets report Time Exceeded / Unreachable on the error queue instead of as
 * data. Enable it, then read it with icmp_socket_recv_error(). Both are no-ops elsewhere.
 */
void icmp_socket_enable_errors(int sock, int ip_version);
int icmp_socket_recv_error(int sock, int ip_version, int seq, int *type, int *code,
                           char *from_out, size_t from_len_out);

#endif
