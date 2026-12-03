/*
 * Unit tests for the ICMP packet builder / reply parser (native/src/icmp.c).
 *
 * The parser does not touch any socket, so it is tested on every OS. The only platform
 * difference it has - whether an IPv4 SOCK_DGRAM reply starts with an IP header (macOS) or
 * not (Linux) - is a compile-time switch, so scripts/native-tests.js builds this file twice:
 *
 *   -DICMP_V4_DGRAM_HAS_IP_HEADER=0   Linux layout
 *   -DICMP_V4_DGRAM_HAS_IP_HEADER=1   macOS layout
 */
#include <stdio.h>
#include <string.h>
#include "../src/icmp.h"

static int checks = 0;
static int failures = 0;

#define CHECK(cond)                                                              \
    do {                                                                         \
        checks++;                                                                \
        if (!(cond)) {                                                           \
            failures++;                                                          \
            fprintf(stderr, "  FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);    \
        }                                                                        \
    } while (0)

/* Recompute the Internet checksum over a buffer (a valid packet sums to 0). */
static unsigned short checksum(const unsigned char *buf, int len) {
    unsigned int sum = 0;
    int i;
    for (i = 0; i + 1 < len; i += 2) sum += (buf[i] << 8) + buf[i + 1];
    if (len % 2) sum += buf[len - 1] << 8;
    while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
    return (unsigned short)(~sum & 0xffff);
}

/* Prefix `icmp` with a minimal IPv4 header (ihl words) and return the total length. */
static int with_ipv4_header(unsigned char *out, int ihl_words, int ttl, int proto,
                            const unsigned char *icmp, int icmp_len) {
    int hlen = ihl_words * 4;
    memset(out, 0, (size_t)hlen);
    out[0] = (unsigned char)(0x40 | ihl_words);
    out[8] = (unsigned char)ttl;
    out[9] = (unsigned char)proto;
    memcpy(out + hlen, icmp, (size_t)icmp_len);
    return hlen + icmp_len;
}

/* What recvfrom() returns for an IPv4 ICMP message on a socket in `mode`. */
static int ipv4_wire(unsigned char *out, int mode, const unsigned char *icmp, int icmp_len) {
    if (icmp_v4_has_ip_header(mode)) {
        return with_ipv4_header(out, 5, 57, 1, icmp, icmp_len);
    }
    memcpy(out, icmp, (size_t)icmp_len);
    return icmp_len;
}

static void make_reply(unsigned char *pkt, int ip_version, int id, int seq) {
    icmp_build_packet(pkt, ip_version, id, seq);
    pkt[0] = (ip_version == IP_VERSION_6) ? ICMPV6_ECHO_REPLY : ICMPV4_ECHO_REPLY;
}

static void test_build_packet(void) {
    unsigned char pkt[ICMP_PACKET_SIZE];

    icmp_build_packet(pkt, IP_VERSION_4, 0x1234, 0xabcd);
    CHECK(pkt[0] == ICMPV4_ECHO_REQUEST);
    CHECK(pkt[1] == 0);
    CHECK(((pkt[4] << 8) | pkt[5]) == 0x1234);
    CHECK(((pkt[6] << 8) | pkt[7]) == 0xabcd);
    CHECK(checksum(pkt, ICMP_PACKET_SIZE) == 0);

    icmp_build_packet(pkt, IP_VERSION_6, 0x0102, 0x0304);
    CHECK(pkt[0] == ICMPV6_ECHO_REQUEST);
    CHECK(((pkt[4] << 8) | pkt[5]) == 0x0102);
    CHECK(((pkt[6] << 8) | pkt[7]) == 0x0304);
    /* The kernel fills the ICMPv6 checksum in, userspace leaves it zero. */
    CHECK(pkt[2] == 0 && pkt[3] == 0);
}

static void test_echo_reply_v4(void) {
    unsigned char icmp[ICMP_PACKET_SIZE], wire[128];
    icmp_reply_t r;
    int modes[2] = { ICMP_SOCKET_MODE_RAW, ICMP_SOCKET_MODE_DGRAM };
    int m, len;

    make_reply(icmp, IP_VERSION_4, 0x00aa, 0x0007);

    for (m = 0; m < 2; m++) {
        len = ipv4_wire(wire, modes[m], icmp, ICMP_PACKET_SIZE);
        CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, modes[m], &r) == 0);
        CHECK(r.type == ICMPV4_ECHO_REPLY);
        CHECK(r.code == 0);
        CHECK(r.id == 0x00aa);
        CHECK(r.seq == 0x0007);
        CHECK(r.payload_ok == 1);
        CHECK(r.orig_valid == 0);
    }

    /* A raw reply with IP options (ihl = 6 words) is skipped correctly. */
    len = with_ipv4_header(wire, 6, 64, 1, icmp, ICMP_PACKET_SIZE);
    CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, ICMP_SOCKET_MODE_RAW, &r) == 0);
    CHECK(r.seq == 0x0007 && r.payload_ok == 1);

    /* Foreign echo reply: right type and seq, but somebody else's payload. */
    {
        unsigned char foreign[ICMP_PACKET_SIZE];
        memcpy(foreign, icmp, sizeof(foreign));
        foreign[ICMP_PACKET_SIZE - 1] ^= 0xff;
        len = ipv4_wire(wire, ICMP_SOCKET_MODE_DGRAM, foreign, ICMP_PACKET_SIZE);
        CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, ICMP_SOCKET_MODE_DGRAM, &r) == 0);
        CHECK(r.payload_ok == 0);
    }

    /* A reply that echoes less than our payload does not match either. */
    len = ipv4_wire(wire, ICMP_SOCKET_MODE_DGRAM, icmp, ICMP_PACKET_SIZE - 4);
    CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, ICMP_SOCKET_MODE_DGRAM, &r) == 0);
    CHECK(r.payload_ok == 0);
}

static void test_echo_reply_v6(void) {
    unsigned char icmp[ICMP_PACKET_SIZE];
    icmp_reply_t r;
    int modes[2] = { ICMP_SOCKET_MODE_RAW, ICMP_SOCKET_MODE_DGRAM };
    int m;

    make_reply(icmp, IP_VERSION_6, 0x0bad, 0x00f0);

    /* IPv6 sockets never deliver the IPv6 header, whatever the mode or platform. */
    for (m = 0; m < 2; m++) {
        CHECK(icmp_parse_reply(icmp, ICMP_PACKET_SIZE, IP_VERSION_6, modes[m], &r) == 0);
        CHECK(r.type == ICMPV6_ECHO_REPLY);
        CHECK(r.id == 0x0bad);
        CHECK(r.seq == 0x00f0);
        CHECK(r.payload_ok == 1);
    }

    icmp[10] ^= 0x01;
    CHECK(icmp_parse_reply(icmp, ICMP_PACKET_SIZE, IP_VERSION_6, ICMP_SOCKET_MODE_DGRAM, &r) == 0);
    CHECK(r.payload_ok == 0);
}

static void test_malformed(void) {
    unsigned char buf[64];
    icmp_reply_t r;

    memset(buf, 0, sizeof(buf));

    CHECK(icmp_parse_reply(buf, 0, IP_VERSION_6, ICMP_SOCKET_MODE_DGRAM, &r) == -1);
    CHECK(icmp_parse_reply(buf, 7, IP_VERSION_6, ICMP_SOCKET_MODE_DGRAM, &r) == -1);

    /* Raw IPv4: too short for IP header + ICMP header. */
    CHECK(icmp_parse_reply(buf, 27, IP_VERSION_4, ICMP_SOCKET_MODE_RAW, &r) == -1);

    /* Raw IPv4: not an IPv4 packet (version nibble 6). */
    buf[0] = 0x65;
    CHECK(icmp_parse_reply(buf, 40, IP_VERSION_4, ICMP_SOCKET_MODE_RAW, &r) == -1);

    /* Raw IPv4: header length below the 20 byte minimum. */
    buf[0] = 0x44;
    CHECK(icmp_parse_reply(buf, 40, IP_VERSION_4, ICMP_SOCKET_MODE_RAW, &r) == -1);

    /* Raw IPv4: header claims 60 bytes but the buffer ends before the ICMP header. */
    buf[0] = 0x4f;
    CHECK(icmp_parse_reply(buf, 40, IP_VERSION_4, ICMP_SOCKET_MODE_RAW, &r) == -1);

    /* Datagram IPv4: on the macOS layout the same rules apply, on Linux 7 bytes is just short. */
    CHECK(icmp_parse_reply(buf, 7, IP_VERSION_4, ICMP_SOCKET_MODE_DGRAM, &r) == -1);
}

/* IPv4 error: [IP hdr] [icmp err 8] [quoted IP hdr 20] [first N bytes of the quoted echo request]. */
static int build_v4_error(unsigned char *wire, int mode, int type, int code,
                          int quoted_proto, int quoted_echo_len, int id, int seq) {
    unsigned char icmp[8 + 20 + ICMP_PACKET_SIZE];
    unsigned char echo[ICMP_PACKET_SIZE];

    icmp_build_packet(echo, IP_VERSION_4, id, seq);

    memset(icmp, 0, sizeof(icmp));
    icmp[0] = (unsigned char)type;
    icmp[1] = (unsigned char)code;
    icmp[8] = 0x45;
    icmp[8 + 9] = (unsigned char)quoted_proto;
    memcpy(icmp + 8 + 20, echo, (size_t)quoted_echo_len);

    return ipv4_wire(wire, mode, icmp, 8 + 20 + quoted_echo_len);
}

static void test_error_v4(void) {
    unsigned char wire[256];
    icmp_reply_t r;
    int modes[2] = { ICMP_SOCKET_MODE_RAW, ICMP_SOCKET_MODE_DGRAM };
    int m, len;

    for (m = 0; m < 2; m++) {
        /* Time Exceeded quoting our request (full echo, 28 bytes). */
        len = build_v4_error(wire, modes[m], ICMPV4_TIME_EXCEEDED, 0, 1, ICMP_PACKET_SIZE, 0x4242, 0x0011);
        CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, modes[m], &r) == 0);
        CHECK(r.type == ICMPV4_TIME_EXCEEDED && r.code == 0);
        CHECK(r.orig_valid == 1);
        CHECK(r.orig_id == 0x4242);
        CHECK(r.orig_seq == 0x0011);
        CHECK(icmp_error_reason(IP_VERSION_4, r.type, r.code) != NULL);

        /* Routers must quote at least 8 bytes of the original ICMP header, no more. */
        len = build_v4_error(wire, modes[m], ICMPV4_DEST_UNREACH, 1, 1, 8, 0x0001, 0x0002);
        CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, modes[m], &r) == 0);
        CHECK(r.orig_valid == 1 && r.orig_seq == 0x0002);

        /* Quoted packet is not ICMP (e.g. a UDP datagram): not ours. */
        len = build_v4_error(wire, modes[m], ICMPV4_DEST_UNREACH, 3, 17, ICMP_PACKET_SIZE, 0x0001, 0x0002);
        CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, modes[m], &r) == 0);
        CHECK(r.orig_valid == 0);

        /* Quote cut short: cannot be matched. */
        len = build_v4_error(wire, modes[m], ICMPV4_DEST_UNREACH, 1, 1, 4, 0x0001, 0x0002);
        CHECK(icmp_parse_reply(wire, len, IP_VERSION_4, modes[m], &r) == 0);
        CHECK(r.orig_valid == 0);
    }
}

static void test_error_v6(void) {
    unsigned char icmp[8 + 40 + ICMP_PACKET_SIZE];
    unsigned char echo[ICMP_PACKET_SIZE];
    icmp_reply_t r;

    icmp_build_packet(echo, IP_VERSION_6, 0x7777, 0x0abc);

    memset(icmp, 0, sizeof(icmp));
    icmp[0] = ICMPV6_TIME_EXCEEDED;
    icmp[1] = 0;
    icmp[8] = 0x60;          /* version 6 */
    icmp[8 + 6] = 58;        /* next header: ICMPv6 */
    memcpy(icmp + 8 + 40, echo, ICMP_PACKET_SIZE);

    CHECK(icmp_parse_reply(icmp, sizeof(icmp), IP_VERSION_6, ICMP_SOCKET_MODE_DGRAM, &r) == 0);
    CHECK(r.type == ICMPV6_TIME_EXCEEDED);
    CHECK(r.orig_valid == 1);
    CHECK(r.orig_id == 0x7777);
    CHECK(r.orig_seq == 0x0abc);
    CHECK(strcmp(icmp_error_reason(IP_VERSION_6, r.type, r.code), "ERR6_HOPLIMIT_EXCEEDED") == 0);

    /* Quoted packet is TCP (next header 6): not ours. */
    icmp[8 + 6] = 6;
    CHECK(icmp_parse_reply(icmp, sizeof(icmp), IP_VERSION_6, ICMP_SOCKET_MODE_DGRAM, &r) == 0);
    CHECK(r.orig_valid == 0);

    /* Destination Unreachable, no route. */
    icmp[0] = ICMPV6_DEST_UNREACH;
    icmp[8 + 6] = 58;
    CHECK(icmp_parse_reply(icmp, sizeof(icmp), IP_VERSION_6, ICMP_SOCKET_MODE_DGRAM, &r) == 0);
    CHECK(r.orig_valid == 1);
    CHECK(strcmp(icmp_error_reason(IP_VERSION_6, r.type, r.code), "ERR6_NO_ROUTE") == 0);

    /* Truncated quote. */
    CHECK(icmp_parse_reply(icmp, 8 + 40 + 4, IP_VERSION_6, ICMP_SOCKET_MODE_DGRAM, &r) == 0);
    CHECK(r.orig_valid == 0);
}

static void test_error_reasons(void) {
    CHECK(icmp_error_reason(IP_VERSION_4, ICMPV4_ECHO_REPLY, 0) == NULL);
    CHECK(icmp_error_reason(IP_VERSION_4, ICMPV4_ECHO_REQUEST, 0) == NULL);
    CHECK(strcmp(icmp_error_reason(IP_VERSION_4, ICMPV4_DEST_UNREACH, 1), "ERR_HOST_UNREACHABLE") == 0);
    CHECK(strcmp(icmp_error_reason(IP_VERSION_4, ICMPV4_DEST_UNREACH, 13), "ERR_ADMIN_PROHIBITED_COMM") == 0);
    CHECK(strcmp(icmp_error_reason(IP_VERSION_4, ICMPV4_TIME_EXCEEDED, 0), "ERR_TTL_EXCEEDED") == 0);
    CHECK(icmp_error_reason(IP_VERSION_6, ICMPV6_ECHO_REPLY, 0) == NULL);
    CHECK(strcmp(icmp_error_reason(IP_VERSION_6, ICMPV6_DEST_UNREACH, 3), "ERR6_ADDR_UNREACHABLE") == 0);
}

int main(void) {
    printf("icmp parser tests (IPv4 datagram replies %s an IP header)\n",
           ICMP_V4_DGRAM_HAS_IP_HEADER ? "carry" : "do not carry");

    test_build_packet();
    test_echo_reply_v4();
    test_echo_reply_v6();
    test_malformed();
    test_error_v4();
    test_error_v6();
    test_error_reasons();

    printf("  %d checks, %d failed\n", checks, failures);
    return failures == 0 ? 0 : 1;
}
