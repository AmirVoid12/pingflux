#ifndef PINGFLUX_ICMP_H
#define PINGFLUX_ICMP_H

#include "socket.h"

#define ICMP_PACKET_SIZE 28
/* Bytes of probe payload that follow the 8 byte ICMP echo header. */
#define ICMP_PAYLOAD_LEN (ICMP_PACKET_SIZE - 8)

#define ICMPV4_ECHO_REQUEST 8
#define ICMPV4_ECHO_REPLY   0
#define ICMPV4_DEST_UNREACH 3
#define ICMPV4_TIME_EXCEEDED 11

#define ICMPV6_ECHO_REQUEST 128
#define ICMPV6_ECHO_REPLY   129
#define ICMPV6_DEST_UNREACH 1
#define ICMPV6_TIME_EXCEEDED 3

typedef struct {
    int type;
    int code;
    int id;
    int seq;

    /*
     * Echo replies: 1 when the payload is the one icmp_build_packet() sends.
     * A reply is only ours if it echoes our payload back. This is what keeps
     * foreign traffic out on sockets that do not demultiplex by identifier
     * (macOS delivers every ICMP / ICMPv6 message to every datagram socket).
     */
    int payload_ok;

    /*
     * Destination Unreachable / Time Exceeded: the router quotes the packet that
     * triggered the error. orig_valid is 1 when an echo request was found in
     * that quote, orig_id / orig_seq are its identifier and sequence number.
     */
    int orig_valid;
    int orig_id;
    int orig_seq;
} icmp_reply_t;

void icmp_build_packet(unsigned char *out, int ip_version, int id, int seq);

/*
 * Parse a received buffer. `mode` decides whether an IPv4 IP header precedes the
 * ICMP message (see icmp_v4_has_ip_header()). Returns 0 on success, -1 when the
 * buffer is too short or malformed. `reply` is always fully initialised.
 */
int icmp_parse_reply(const unsigned char *buf, int len, int ip_version, int mode, icmp_reply_t *reply);

const char *icmp_error_reason(int ip_version, int type, int code);

#endif
