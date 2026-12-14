/*
 * Windows backend for pingflux, built on the IP Helper ICMP API (iphlpapi).
 *
 *   IPv4: IcmpCreateFile  / IcmpSendEcho
 *   IPv6: Icmp6CreateFile / Icmp6SendEcho2
 *
 * Unlike the Linux backend this does not use sockets at all, so it works for
 * normal users: no Administrator rights, no raw-socket privileges. The OS
 * builds the ICMP packet and matches the reply, which is why the echo id and
 * sequence number from ping_params_t are not used here.
 *
 * Error codes are translated to the same ERR_* / ERR6_* strings the Linux
 * backend (icmp.c) produces, so the JavaScript side is identical on both OSes.
 */
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <icmpapi.h>
#include <stdio.h>
#include <string.h>
#include "platform.h"

#ifdef _MSC_VER
#pragma comment(lib, "iphlpapi.lib")
#pragma comment(lib, "ws2_32.lib")
#endif

/* IP_STATUS values (ipexport.h), spelled out so we do not depend on which
 * of them a given SDK / MinGW header set happens to define. */
#define WIN_IPST_NET_UNREACHABLE   11002
#define WIN_IPST_HOST_UNREACHABLE  11003
#define WIN_IPST_PROT_UNREACHABLE  11004
#define WIN_IPST_PORT_UNREACHABLE  11005
#define WIN_IPST_PACKET_TOO_BIG    11009
#define WIN_IPST_REQ_TIMED_OUT     11010
#define WIN_IPST_TTL_EXPIRED       11013
#define WIN_IPST_REASSEMBLY_EXPIRED 11014
#define WIN_IPST_DEST_UNREACHABLE  11040
#define WIN_IPST_TIME_EXCEEDED     11041

#define WIN_DEFAULT_TIMEOUT_MS 2000

static char PAYLOAD[] = "pingflux-icmp-probe";

static void set_error_from_status(probe_result_t *out, int v6, unsigned long status) {
    int type = -1;
    int code = -1;
    const char *reason = NULL;

    switch (status) {
        case WIN_IPST_NET_UNREACHABLE:
            type = v6 ? 1 : 3; code = 0;
            reason = v6 ? "ERR6_NO_ROUTE" : "ERR_NW_UNREACHABLE";
            break;
        case WIN_IPST_HOST_UNREACHABLE:
            type = v6 ? 1 : 3; code = v6 ? 3 : 1;
            reason = v6 ? "ERR6_ADDR_UNREACHABLE" : "ERR_HOST_UNREACHABLE";
            break;
        case WIN_IPST_PROT_UNREACHABLE:
            type = v6 ? 1 : 3; code = v6 ? 1 : 2;
            reason = v6 ? "ERR6_ADMIN_PROHIBITED" : "ERR_PROTO_UNREACHABLE";
            break;
        case WIN_IPST_PORT_UNREACHABLE:
            type = v6 ? 1 : 3; code = v6 ? 4 : 3;
            reason = v6 ? "ERR6_PORT_UNREACHABLE" : "ERR_PORT_UNREACHABLE";
            break;
        case WIN_IPST_PACKET_TOO_BIG:
            type = v6 ? 2 : 3; code = v6 ? 0 : 4;
            reason = v6 ? "ERR6_PACKET_TOO_BIG" : "ERR_FRAG_NEEDED";
            break;
        case WIN_IPST_TTL_EXPIRED:
            type = v6 ? 3 : 11; code = 0;
            reason = v6 ? "ERR6_HOPLIMIT_EXCEEDED" : "ERR_TTL_EXCEEDED";
            break;
        case WIN_IPST_REASSEMBLY_EXPIRED:
            type = v6 ? 3 : 11; code = 1;
            reason = v6 ? "ERR6_REASSEMBLY_TIMEOUT" : "ERR_REASSEMBLY_TIMEOUT";
            break;
        case WIN_IPST_DEST_UNREACHABLE:
            type = v6 ? 1 : 3;
            reason = v6 ? "ERR6_DEST_UNREACHABLE" : "ERR_DEST_UNREACHABLE";
            break;
        case WIN_IPST_TIME_EXCEEDED:
            type = v6 ? 3 : 11;
            reason = v6 ? "ERR6_TIME_EXCEEDED" : "ERR_TIME_EXCEEDED";
            break;
        default:
            break;
    }

    out->ok = 0;
    out->icmp_type = type;
    out->icmp_code = code;
    if (reason != NULL) {
        snprintf(out->error_reason, sizeof(out->error_reason), "%s", reason);
    } else {
        snprintf(out->error_reason, sizeof(out->error_reason), "ERR_ICMP_STATUS:%lu", status);
    }
}

static void ping_once(HANDLE handle, const ping_params_t *p, int v6,
                      const struct in_addr *dst4, const struct sockaddr_in6 *dst6,
                      LARGE_INTEGER freq, probe_result_t *out) {
    /* DWORD array => correctly aligned for ICMP_ECHO_REPLY / ICMPV6_ECHO_REPLY.
     * 512 bytes covers the reply struct, our 20 byte payload, the 8 extra bytes
     * documented for ICMP errors and the IO_STATUS_BLOCK. */
    DWORD reply_buf[128];
    IP_OPTION_INFORMATION opts;
    LARGE_INTEGER t0, t1;
    DWORD replies;
    DWORD timeout = (p->timeout_ms > 0) ? (DWORD)p->timeout_ms : WIN_DEFAULT_TIMEOUT_MS;

    memset(out, 0, sizeof(*out));
    out->ttl = -1;
    out->icmp_type = -1;
    out->icmp_code = -1;

    memset(&opts, 0, sizeof(opts));
    if (p->ttl > 0) {
        opts.Ttl = (UCHAR)p->ttl;
    }

    QueryPerformanceCounter(&t0);

    if (v6) {
        struct sockaddr_in6 src;
        struct sockaddr_in6 dst = *dst6;
        memset(&src, 0, sizeof(src));
        src.sin6_family = AF_INET6;

        replies = Icmp6SendEcho2(handle, NULL, NULL, NULL, &src, &dst,
                                 PAYLOAD, (WORD)sizeof(PAYLOAD),
                                 (p->ttl > 0) ? &opts : NULL,
                                 reply_buf, (DWORD)sizeof(reply_buf), timeout);
    } else {
        replies = IcmpSendEcho(handle, dst4->s_addr,
                               PAYLOAD, (WORD)sizeof(PAYLOAD),
                               (p->ttl > 0) ? &opts : NULL,
                               reply_buf, (DWORD)sizeof(reply_buf), timeout);
    }

    QueryPerformanceCounter(&t1);

    if (replies == 0) {
        DWORD err = GetLastError();
        if (err == WIN_IPST_REQ_TIMED_OUT) {
            snprintf(out->error_reason, sizeof(out->error_reason), "ERR_TIMEOUT");
        } else if (err >= 11000 && err < 11100) {
            set_error_from_status(out, v6, (unsigned long)err);
        } else {
            snprintf(out->error_reason, sizeof(out->error_reason), "ERR_SEND_FAILED:%lu", (unsigned long)err);
        }
        return;
    }

    unsigned long status;
    if (v6) {
        ICMPV6_ECHO_REPLY *reply = (ICMPV6_ECHO_REPLY *)reply_buf;
        status = (unsigned long)reply->Status;
        inet_ntop(AF_INET6, (void *)reply->Address.sin6_addr, out->from, sizeof(out->from));
        /* The IPv6 reply carries no hop limit, so ttl stays unknown (-1). */
    } else {
        ICMP_ECHO_REPLY *reply = (ICMP_ECHO_REPLY *)reply_buf;
        status = (unsigned long)reply->Status;
        out->ttl = (int)reply->Options.Ttl;
        inet_ntop(AF_INET, (void *)&reply->Address, out->from, sizeof(out->from));
    }

    if (status == 0) {
        /* QueryPerformanceCounter gives sub-millisecond resolution; the
         * RoundTripTime field of the reply is whole milliseconds only. */
        out->ok = 1;
        out->latency_ms = (double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart;
        out->icmp_type = v6 ? 129 : 0;
        out->icmp_code = 0;
        return;
    }

    if (status == WIN_IPST_REQ_TIMED_OUT) {
        out->ttl = -1;
        out->from[0] = '\0';
        snprintf(out->error_reason, sizeof(out->error_reason), "ERR_TIMEOUT");
        return;
    }

    /* A router that answered (Time Exceeded, Unreachable) is still a measurable round trip. */
    out->latency_ms = (double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart;
    set_error_from_status(out, v6, status);
}

int platform_ping(const ping_params_t *p, probe_result_t *results, char *fatal, size_t fatal_len) {
    WSADATA wsa;
    HANDLE handle;
    LARGE_INTEGER freq;
    struct in_addr dst4;
    struct sockaddr_in6 dst6;
    int v6 = (p->ip_version == IP_VERSION_6);
    int count = p->count;

    if (count < 1) count = 1;
    if (count > PING_MAX_COUNT) count = PING_MAX_COUNT;

    if (p->iface[0] != '\0') {
        snprintf(fatal, fatal_len, "ERR_INTERFACE_UNSUPPORTED");
        return -1;
    }

    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        snprintf(fatal, fatal_len, "ERR_SOCKET_OPEN_FAILED:%d", WSAGetLastError());
        return -1;
    }

    memset(&dst4, 0, sizeof(dst4));
    memset(&dst6, 0, sizeof(dst6));
    dst6.sin6_family = AF_INET6;

    if (v6) {
        if (inet_pton(AF_INET6, p->host, &dst6.sin6_addr) != 1) {
            snprintf(fatal, fatal_len, "ERR_INVALID_ADDRESS");
            WSACleanup();
            return -1;
        }
        handle = Icmp6CreateFile();
    } else {
        if (inet_pton(AF_INET, p->host, &dst4) != 1) {
            snprintf(fatal, fatal_len, "ERR_INVALID_ADDRESS");
            WSACleanup();
            return -1;
        }
        handle = IcmpCreateFile();
    }

    if (handle == INVALID_HANDLE_VALUE) {
        snprintf(fatal, fatal_len, "ERR_SOCKET_OPEN_FAILED:%lu", (unsigned long)GetLastError());
        WSACleanup();
        return -1;
    }

    QueryPerformanceFrequency(&freq);

    for (int i = 0; i < count; i++) {
        ping_once(handle, p, v6, &dst4, &dst6, freq, &results[i]);
    }

    IcmpCloseHandle(handle);
    WSACleanup();
    return count;
}
