/*
 * POSIX backend, shared by Linux and macOS: unprivileged SOCK_DGRAM ICMP sockets
 * with a SOCK_RAW fallback. The socket / packet helpers live in socket.c and icmp.c,
 * which also hold every platform difference (see icmp_v4_has_ip_header()).
 */

/*
 * Linux needs this for clock_gettime(). On Darwin it must NOT be defined: a POSIX
 * feature macro there hides the BSD types (u_char, u_short, ...) that <netinet/ip.h>
 * relies on, and the build breaks.
 */
#if !defined(__APPLE__)
#define _POSIX_C_SOURCE 200112L
#endif

#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <time.h>
#include "platform.h"
#include "socket.h"
#include "icmp.h"

#define RECV_BUF_SIZE 512
/* Consecutive unexplained recv() failures tolerated before a probe is abandoned. */
#define MAX_RECV_FAILURES 8

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

static int expected_echo_reply_type(int ip_version) {
    return (ip_version == IP_VERSION_6) ? ICMPV6_ECHO_REPLY : ICMPV4_ECHO_REPLY;
}

static void send_and_wait_one(int sock, int mode, const ping_params_t *p, int seq, probe_result_t *out) {
    memset(out, 0, sizeof(*out));
    out->ttl = -1;
    out->icmp_type = -1;
    out->icmp_code = -1;

    unsigned char packet[ICMP_PACKET_SIZE];
    icmp_build_packet(packet, p->ip_version, p->id, seq);

    double start = now_ms();

    if (icmp_socket_send(sock, p->ip_version, p->host, packet, ICMP_PACKET_SIZE) < 0) {
        snprintf(out->error_reason, sizeof(out->error_reason), "ERR_SEND_FAILED:%d", errno);
        return;
    }

    unsigned char recv_buf[RECV_BUF_SIZE];
    double deadline = start + (double)p->timeout_ms;
    int expected_type = expected_echo_reply_type(p->ip_version);
    int recv_failures = 0;

    while (1) {
        double remaining = deadline - now_ms();
        if (remaining <= 0) {
            break;
        }

        /* Rounded up: a timeout of 0 would mean "wait forever". */
        icmp_socket_set_timeout(sock, (int)remaining + 1);

        int out_ttl = -1;
        char from[sizeof(out->from)] = "";
        int received = icmp_socket_recv(sock, recv_buf, RECV_BUF_SIZE, &out_ttl, p->ip_version, mode,
                                        from, sizeof(from));
        if (received < 0) {
            int recv_errno = errno;
            int type = -1, code = -1;
            if (recv_errno == EAGAIN || recv_errno == EWOULDBLOCK) {
                break;
            }
            if (icmp_socket_recv_error(sock, p->ip_version, seq, &type, &code, out->from, sizeof(out->from)) != 0) {
                /*
                 * Nothing queued for this probe. A failure that keeps coming back (a dead socket, a
                 * downed interface) would otherwise spin here until the deadline and then be reported
                 * as a plain timeout, so give up after a few attempts and say what went wrong.
                 */
                if (++recv_failures >= MAX_RECV_FAILURES) {
                    snprintf(out->error_reason, sizeof(out->error_reason), "ERR_RECV_FAILED:%d", recv_errno);
                    return;
                }
                continue;
            }
            const char *queued = icmp_error_reason(p->ip_version, type, code);
            out->icmp_type = type;
            out->icmp_code = code;
            out->latency_ms = now_ms() - start;
            snprintf(out->error_reason, sizeof(out->error_reason), "%s", queued ? queued : "ERR_ICMP");
            return;
        }
        recv_failures = 0;

        icmp_reply_t reply;
        if (icmp_parse_reply(recv_buf, received, p->ip_version, mode, &reply) != 0) {
            continue;
        }

        /*
         * In SOCK_DGRAM mode the kernel may rewrite the echo id, so it cannot be matched there.
         * Replies are therefore also required to echo our payload: macOS hands every ICMP /
         * ICMPv6 message to every datagram socket, so the sequence number alone is a weak filter.
         */
        int id_ok = (mode == ICMP_SOCKET_MODE_DGRAM) || (reply.id == p->id);
        if (reply.type == expected_type && id_ok && reply.seq == seq && reply.payload_ok) {
            out->ok = 1;
            memcpy(out->from, from, sizeof(out->from));
            out->latency_ms = now_ms() - start;
            out->ttl = out_ttl;
            out->icmp_type = reply.type;
            out->icmp_code = reply.code;
            return;
        }

        const char *reason = icmp_error_reason(p->ip_version, reply.type, reply.code);
        if (reason != NULL) {
            /* An error only counts when it quotes the echo request we just sent. */
            int orig_id_ok = (mode == ICMP_SOCKET_MODE_DGRAM) || (reply.orig_id == p->id);
            if (!reply.orig_valid || reply.orig_seq != seq || !orig_id_ok) {
                continue;
            }

            out->ok = 0;
            memcpy(out->from, from, sizeof(out->from));
            /* A router that answers is still a measurable round trip (this is what traceroute shows). */
            out->latency_ms = now_ms() - start;
            out->ttl = out_ttl;
            out->icmp_type = reply.type;
            out->icmp_code = reply.code;
            snprintf(out->error_reason, sizeof(out->error_reason), "%s", reason);
            return;
        }
    }

    if (out->error_reason[0] == '\0') {
        snprintf(out->error_reason, sizeof(out->error_reason), "ERR_TIMEOUT");
    }
}

int platform_ping(const ping_params_t *p, probe_result_t *results, char *fatal, size_t fatal_len) {
    int mode = ICMP_SOCKET_MODE_RAW;
    int sock = icmp_socket_open(p->ip_version, &mode);
    if (sock < 0) {
        snprintf(fatal, fatal_len, "ERR_SOCKET_OPEN_FAILED:%d", errno);
        return -1;
    }

    icmp_socket_set_timeout(sock, p->timeout_ms);
    if (p->iface[0] != '\0' && icmp_socket_bind_interface(sock, p->ip_version, p->iface) != 0) {
        snprintf(fatal, fatal_len, "ERR_BIND_INTERFACE_FAILED:%d", errno);
        icmp_socket_close(sock);
        return -1;
    }
    if (p->ttl > 0) {
        icmp_socket_set_ttl(sock, p->ip_version, p->ttl);
        if (mode == ICMP_SOCKET_MODE_DGRAM) {
            icmp_socket_enable_errors(sock, p->ip_version);
        }
    }

    int count = p->count;
    if (count < 1) count = 1;
    if (count > PING_MAX_COUNT) count = PING_MAX_COUNT;

    for (int i = 0; i < count; i++) {
        send_and_wait_one(sock, mode, p, (p->seq_start + i) & 0xffff, &results[i]);
    }

    icmp_socket_close(sock);
    return count;
}
