/*
 * Apple hides the RFC 3542 advanced IPv6 API (IPV6_RECVHOPLIMIT, IPV6_HOPLIMIT, ...) in
 * <netinet6/in6.h> unless this macro is defined before the first system header.
 */
#if defined(__APPLE__) && !defined(__APPLE_USE_RFC_3542)
#define __APPLE_USE_RFC_3542 1
#endif

#include "socket.h"
#include <sys/socket.h>
#include <netinet/in.h>
#ifdef __linux__
#include <time.h>
#include <linux/errqueue.h>
#endif
#include <netinet/icmp6.h>
#include <arpa/inet.h>
#include <sys/time.h>
#include <net/if.h>
#include <unistd.h>
#include <stdio.h>
#include <string.h>
#include <errno.h>

int icmp_socket_open(int ip_version, int *out_mode) {
    int sock;

    if (ip_version == IP_VERSION_6) {
        sock = socket(AF_INET6, SOCK_DGRAM, IPPROTO_ICMPV6);
        if (sock >= 0) {
            int on = 1;
            setsockopt(sock, IPPROTO_IPV6, IPV6_RECVHOPLIMIT, &on, sizeof(on));
            if (out_mode) *out_mode = ICMP_SOCKET_MODE_DGRAM;
            return sock;
        }

        sock = socket(AF_INET6, SOCK_RAW, IPPROTO_ICMPV6);
        if (sock >= 0) {
            int on = 1;
            setsockopt(sock, IPPROTO_IPV6, IPV6_RECVHOPLIMIT, &on, sizeof(on));

#ifndef __APPLE__
            /*
             * The kernel computes the ICMPv6 checksum itself (RFC 3542, 3.1), and the RFC does
             * not allow IPV6_CHECKSUM on ICMPv6 sockets. Linux tolerates it, so it is kept there
             * to keep its behaviour unchanged; it is left unset on Apple's BSD-derived stack.
             */
            int csum_offset = 2;
            setsockopt(sock, IPPROTO_IPV6, IPV6_CHECKSUM, &csum_offset, sizeof(csum_offset));
#endif
        }
        if (out_mode) *out_mode = ICMP_SOCKET_MODE_RAW;
        return sock;
    }

    sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_ICMP);
    if (sock >= 0) {
#ifdef __linux__
        /* Linux strips the IP header from datagram replies, so ask for the TTL as ancillary data. */
        int on = 1;
        setsockopt(sock, IPPROTO_IP, IP_RECVTTL, &on, sizeof(on));
#endif
        if (out_mode) *out_mode = ICMP_SOCKET_MODE_DGRAM;
        return sock;
    }

    sock = socket(AF_INET, SOCK_RAW, IPPROTO_ICMP);
    if (out_mode) *out_mode = ICMP_SOCKET_MODE_RAW;
    return sock;
}

void icmp_socket_close(int sock) {
    if (sock >= 0) {
        close(sock);
    }
}

int icmp_socket_set_timeout(int sock, int timeout_ms) {
    if (timeout_ms < 0) {
        timeout_ms = 0;
    }
    struct timeval tv;
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    return setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
}

int icmp_socket_set_ttl(int sock, int ip_version, int ttl) {
    if (ip_version == IP_VERSION_6) {
        return setsockopt(sock, IPPROTO_IPV6, IPV6_UNICAST_HOPS, &ttl, sizeof(ttl));
    }
    return setsockopt(sock, IPPROTO_IP, IP_TTL, &ttl, sizeof(ttl));
}

int icmp_socket_bind_interface(int sock, int ip_version, const char *iface) {
#if defined(__APPLE__)
    unsigned int index = if_nametoindex(iface);
    if (index == 0) {
        errno = ENXIO;
        return -1;
    }
    if (ip_version == IP_VERSION_6) {
        return setsockopt(sock, IPPROTO_IPV6, IPV6_BOUND_IF, &index, sizeof(index));
    }
    return setsockopt(sock, IPPROTO_IP, IP_BOUND_IF, &index, sizeof(index));
#elif defined(SO_BINDTODEVICE)
    (void)ip_version;
    if (if_nametoindex(iface) == 0) {
        errno = ENODEV;
        return -1;
    }
    return setsockopt(sock, SOL_SOCKET, SO_BINDTODEVICE, iface, (socklen_t)strlen(iface) + 1);
#else
    (void)sock; (void)ip_version; (void)iface;
    errno = ENOTSUP;
    return -1;
#endif
}

int icmp_socket_send(int sock, int ip_version, const char *host, const unsigned char *packet, int packet_len) {
    if (ip_version == IP_VERSION_6) {
        struct sockaddr_in6 addr6;
        memset(&addr6, 0, sizeof(addr6));
        addr6.sin6_family = AF_INET6;
#ifdef __APPLE__
        addr6.sin6_len = sizeof(addr6);
#endif
        /* "fe80::1%en0": the zone names the interface of a link-local address. */
        char address[64];
        snprintf(address, sizeof(address), "%s", host);
        char *zone = strchr(address, '%');
        if (zone != NULL) {
            *zone++ = '\0';
            addr6.sin6_scope_id = if_nametoindex(zone);
        }
        if (inet_pton(AF_INET6, address, &addr6.sin6_addr) != 1) {
            errno = EINVAL;
            return -1;
        }

        return (int)sendto(sock, packet, (size_t)packet_len, 0,
                            (struct sockaddr *)&addr6, sizeof(addr6));
    }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
#ifdef __APPLE__
    addr.sin_len = sizeof(addr);
#endif

    if (inet_pton(AF_INET, host, &addr.sin_addr) != 1) {
        errno = EINVAL;
        return -1;
    }

    return (int)sendto(sock, packet, (size_t)packet_len, 0, (struct sockaddr *)&addr, sizeof(addr));
}

int icmp_socket_recv(int sock, unsigned char *buf, int buf_len, int *out_ttl, int ip_version, int mode,
                     char *from_out, size_t from_len_out) {
    if (out_ttl) {
        *out_ttl = -1;
    }

    if (ip_version == IP_VERSION_6) {
        struct sockaddr_in6 from;
        struct iovec iov;
        struct msghdr msg;
        /* A union keeps the buffer aligned for struct cmsghdr (a plain char array is not guaranteed to be). */
        union { char buf[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; } control;
        struct cmsghdr *cmsg;
        int received;

        iov.iov_base = buf;
        iov.iov_len = (size_t)buf_len;

        do {
            /* recvmsg() overwrites the length fields, so every attempt (also after EINTR) starts clean. */
            memset(&msg, 0, sizeof(msg));
            msg.msg_name = &from;
            msg.msg_namelen = sizeof(from);
            msg.msg_iov = &iov;
            msg.msg_iovlen = 1;
            msg.msg_control = control.buf;
            msg.msg_controllen = sizeof(control.buf);
            received = (int)recvmsg(sock, &msg, 0);
        } while (received < 0 && errno == EINTR);

        if (received < 0) {
            return received;
        }

        if (from_out) {
            inet_ntop(AF_INET6, &from.sin6_addr, from_out, (socklen_t)from_len_out);
        }

        if (out_ttl) {
            for (cmsg = CMSG_FIRSTHDR(&msg); cmsg != NULL; cmsg = CMSG_NXTHDR(&msg, cmsg)) {
                if (cmsg->cmsg_level == IPPROTO_IPV6 && cmsg->cmsg_type == IPV6_HOPLIMIT &&
                    cmsg->cmsg_len >= CMSG_LEN(sizeof(int))) {
                    int hops;
                    memcpy(&hops, CMSG_DATA(cmsg), sizeof(hops));
                    *out_ttl = hops;
                    break;
                }
            }
        }

        return received;
    }

    struct sockaddr_in from;
    struct iovec iov;
    struct msghdr msg;
    union { char buf[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; } control;
    int received;

    iov.iov_base = buf;
    iov.iov_len = (size_t)buf_len;

    do {
        memset(&msg, 0, sizeof(msg));
        msg.msg_name = &from;
        msg.msg_namelen = sizeof(from);
        msg.msg_iov = &iov;
        msg.msg_iovlen = 1;
        msg.msg_control = control.buf;
        msg.msg_controllen = sizeof(control.buf);
        received = (int)recvmsg(sock, &msg, 0);
    } while (received < 0 && errno == EINTR);

    if (received >= 0 && from_out) {
        inet_ntop(AF_INET, &from.sin_addr, from_out, (socklen_t)from_len_out);
    }

    if (received >= 0 && out_ttl) {
        if (icmp_v4_has_ip_header(mode)) {
            /* TTL is byte 8 of the IPv4 header, which is present on raw sockets and, on macOS, on datagram sockets too. */
            if (received >= 20) {
                int ihl = (buf[0] & 0x0f) * 4;
                if (ihl >= 20 && received >= ihl) {
                    *out_ttl = buf[8];
                }
            }
        } else {
            /* Linux datagram sockets: the TTL arrives as ancillary data (IP_RECVTTL, see icmp_socket_open). */
            struct cmsghdr *cmsg;
            for (cmsg = CMSG_FIRSTHDR(&msg); cmsg != NULL; cmsg = CMSG_NXTHDR(&msg, cmsg)) {
                if (cmsg->cmsg_level == IPPROTO_IP && cmsg->cmsg_type == IP_TTL &&
                    cmsg->cmsg_len >= CMSG_LEN(sizeof(int))) {
                    int ttl;
                    memcpy(&ttl, CMSG_DATA(cmsg), sizeof(ttl));
                    *out_ttl = ttl;
                    break;
                }
            }
        }
    }

    return received;
}

void icmp_socket_enable_errors(int sock, int ip_version) {
#ifdef __linux__
    int on = 1;
    if (ip_version == IP_VERSION_6) {
        setsockopt(sock, IPPROTO_IPV6, IPV6_RECVERR, &on, sizeof(on));
    } else {
        setsockopt(sock, IPPROTO_IP, IP_RECVERR, &on, sizeof(on));
    }
#else
    (void)sock; (void)ip_version;
#endif
}

int icmp_socket_recv_error(int sock, int ip_version, int seq, int *type, int *code,
                           char *from_out, size_t from_len_out) {
#ifdef __linux__
    unsigned char data[64];
    union { char buf[512]; struct cmsghdr align; } control;
    struct iovec iov = { data, sizeof(data) };
    struct msghdr msg;
    struct cmsghdr *cmsg;

    memset(&msg, 0, sizeof(msg));
    msg.msg_iov = &iov;
    msg.msg_iovlen = 1;
    msg.msg_control = control.buf;
    msg.msg_controllen = sizeof(control.buf);

    /* The queued data is the echo request we sent: bytes 6-7 are its sequence number. */
    ssize_t n = recvmsg(sock, &msg, MSG_ERRQUEUE | MSG_DONTWAIT);
    if (n < 8 || ((data[6] << 8) | data[7]) != seq) {
        return -1;
    }

    for (cmsg = CMSG_FIRSTHDR(&msg); cmsg != NULL; cmsg = CMSG_NXTHDR(&msg, cmsg)) {
        int v4 = cmsg->cmsg_level == IPPROTO_IP && cmsg->cmsg_type == IP_RECVERR;
        int v6 = cmsg->cmsg_level == IPPROTO_IPV6 && cmsg->cmsg_type == IPV6_RECVERR;
        if (!v4 && !v6) continue;

        struct sock_extended_err *err = (struct sock_extended_err *)CMSG_DATA(cmsg);
        if (err->ee_origin != SO_EE_ORIGIN_ICMP && err->ee_origin != SO_EE_ORIGIN_ICMP6) return -1;
        *type = err->ee_type;
        *code = err->ee_code;
        if (ip_version == IP_VERSION_6) {
            struct sockaddr_in6 *a = (struct sockaddr_in6 *)SO_EE_OFFENDER(err);
            inet_ntop(AF_INET6, &a->sin6_addr, from_out, (socklen_t)from_len_out);
        } else {
            struct sockaddr_in *a = (struct sockaddr_in *)SO_EE_OFFENDER(err);
            inet_ntop(AF_INET, &a->sin_addr, from_out, (socklen_t)from_len_out);
        }
        return 0;
    }
    return -1;
#else
    (void)sock; (void)ip_version; (void)seq; (void)type; (void)code; (void)from_out; (void)from_len_out;
    return -1;
#endif
}
