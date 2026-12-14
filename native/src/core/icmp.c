#include "icmp.h"
#include <string.h>

#define IP_PROTO_ICMP   1
#define IP_PROTO_ICMPV6 58
#define IPV4_MIN_HEADER 20
#define IPV6_HEADER_LEN 40
#define ICMP_HEADER_LEN 8

static const char PAYLOAD[] = "pingflux-icmp-probe";

/* The payload must fill the packet exactly (header + payload == ICMP_PACKET_SIZE). */
typedef char icmp_payload_size_check[(sizeof(PAYLOAD) == ICMP_PAYLOAD_LEN) ? 1 : -1];

static unsigned short icmp_checksum(const unsigned char *buf, int len) {
    unsigned int sum = 0;
    int i;

    if (len <= 0) {
        return 0xffff;
    }

    for (i = 0; i < len - 1; i += 2) {
        sum += (buf[i] << 8) + buf[i + 1];
    }
    if (len % 2 != 0) {
        sum += buf[len - 1] << 8;
    }
    while (sum >> 16) {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    return (unsigned short)(~sum & 0xffff);
}

void icmp_build_packet(unsigned char *out, int ip_version, int id, int seq) {
    memset(out, 0, ICMP_PACKET_SIZE);

    out[0] = (ip_version == IP_VERSION_6) ? ICMPV6_ECHO_REQUEST : ICMPV4_ECHO_REQUEST;
    out[1] = 0;
    out[2] = 0;
    out[3] = 0;
    out[4] = (unsigned char)((id >> 8) & 0xff);
    out[5] = (unsigned char)(id & 0xff);
    out[6] = (unsigned char)((seq >> 8) & 0xff);
    out[7] = (unsigned char)(seq & 0xff);

    memcpy(out + ICMP_HEADER_LEN, PAYLOAD, ICMP_PAYLOAD_LEN);

    /*
     * ICMPv6 needs a pseudo-header checksum that includes the source address,
     * which only the kernel knows. It computes it for ICMPv6 sockets (RFC 3542,
     * section 3.1), so the field is left at zero for IPv6.
     */
    if (ip_version != IP_VERSION_6) {
        unsigned short cksum = icmp_checksum(out, ICMP_PACKET_SIZE);
        out[2] = (unsigned char)((cksum >> 8) & 0xff);
        out[3] = (unsigned char)(cksum & 0xff);
    }
}

/*
 * Dest Unreachable / Time Exceeded carry the start of the packet that caused
 * them. Pull the identifier / sequence out of the echo request quoted in there,
 * so an error can be matched to the probe that is currently in flight.
 */
static void parse_quoted_echo(const unsigned char *icmp, int icmp_len, int ip_version, icmp_reply_t *reply) {
    const unsigned char *quoted = icmp + ICMP_HEADER_LEN;
    const unsigned char *echo;
    int expected_type;

    if (ip_version == IP_VERSION_6) {
        if (icmp_len < ICMP_HEADER_LEN + IPV6_HEADER_LEN + ICMP_HEADER_LEN) {
            return;
        }
        /* Version 6 and next header ICMPv6 (extension headers are not followed). */
        if ((quoted[0] >> 4) != 6 || quoted[6] != IP_PROTO_ICMPV6) {
            return;
        }
        echo = quoted + IPV6_HEADER_LEN;
        expected_type = ICMPV6_ECHO_REQUEST;
    } else {
        int ihl;

        if (icmp_len < ICMP_HEADER_LEN + IPV4_MIN_HEADER + ICMP_HEADER_LEN) {
            return;
        }
        if ((quoted[0] >> 4) != 4) {
            return;
        }
        ihl = (quoted[0] & 0x0f) * 4;
        if (ihl < IPV4_MIN_HEADER || quoted[9] != IP_PROTO_ICMP ||
            icmp_len < ICMP_HEADER_LEN + ihl + ICMP_HEADER_LEN) {
            return;
        }
        echo = quoted + ihl;
        expected_type = ICMPV4_ECHO_REQUEST;
    }

    if (echo[0] != expected_type) {
        return;
    }

    reply->orig_valid = 1;
    reply->orig_id  = (echo[4] << 8) | echo[5];
    reply->orig_seq = (echo[6] << 8) | echo[7];
}

int icmp_parse_reply(const unsigned char *buf, int len, int ip_version, int mode, icmp_reply_t *reply) {
    const unsigned char *icmp;
    int icmp_len;

    memset(reply, 0, sizeof(*reply));

    if (ip_version != IP_VERSION_6 && icmp_v4_has_ip_header(mode)) {
        int ihl;

        if (len < IPV4_MIN_HEADER + ICMP_HEADER_LEN) {
            return -1;
        }
        if ((buf[0] >> 4) != 4) {
            return -1;
        }
        ihl = (buf[0] & 0x0f) * 4;
        if (ihl < IPV4_MIN_HEADER || len < ihl + ICMP_HEADER_LEN) {
            return -1;
        }
        icmp = buf + ihl;
        icmp_len = len - ihl;
    } else {
        if (len < ICMP_HEADER_LEN) {
            return -1;
        }
        icmp = buf;
        icmp_len = len;
    }

    reply->type = icmp[0];
    reply->code = icmp[1];
    reply->id   = (icmp[4] << 8) | icmp[5];
    reply->seq  = (icmp[6] << 8) | icmp[7];

    if (ip_version == IP_VERSION_6) {
        if (reply->type == ICMPV6_ECHO_REPLY) {
            reply->payload_ok = icmp_len >= ICMP_HEADER_LEN + ICMP_PAYLOAD_LEN &&
                                memcmp(icmp + ICMP_HEADER_LEN, PAYLOAD, ICMP_PAYLOAD_LEN) == 0;
        } else if (reply->type == ICMPV6_DEST_UNREACH || reply->type == ICMPV6_TIME_EXCEEDED) {
            parse_quoted_echo(icmp, icmp_len, ip_version, reply);
        }
    } else {
        if (reply->type == ICMPV4_ECHO_REPLY) {
            reply->payload_ok = icmp_len >= ICMP_HEADER_LEN + ICMP_PAYLOAD_LEN &&
                                memcmp(icmp + ICMP_HEADER_LEN, PAYLOAD, ICMP_PAYLOAD_LEN) == 0;
        } else if (reply->type == ICMPV4_DEST_UNREACH || reply->type == ICMPV4_TIME_EXCEEDED) {
            parse_quoted_echo(icmp, icmp_len, ip_version, reply);
        }
    }

    return 0;
}

const char *icmp_error_reason(int ip_version, int type, int code) {
    if (ip_version == IP_VERSION_6) {
        if (type == ICMPV6_DEST_UNREACH) {
            switch (code) {
                case 0: return "ERR6_NO_ROUTE";
                case 1: return "ERR6_ADMIN_PROHIBITED";
                case 2: return "ERR6_BEYOND_SCOPE";
                case 3: return "ERR6_ADDR_UNREACHABLE";
                case 4: return "ERR6_PORT_UNREACHABLE";
                case 5: return "ERR6_POLICY_FAIL";
                case 6: return "ERR6_REJECT_ROUTE";
                default: return "ERR6_DEST_UNREACHABLE";
            }
        }
        if (type == ICMPV6_TIME_EXCEEDED) {
            switch (code) {
                case 0: return "ERR6_HOPLIMIT_EXCEEDED";
                case 1: return "ERR6_REASSEMBLY_TIMEOUT";
                default: return "ERR6_TIME_EXCEEDED";
            }
        }
        return NULL;
    }

    if (type == ICMPV4_DEST_UNREACH) {
        switch (code) {
            case 0: return "ERR_NW_UNREACHABLE";
            case 1: return "ERR_HOST_UNREACHABLE";
            case 2: return "ERR_PROTO_UNREACHABLE";
            case 3: return "ERR_PORT_UNREACHABLE";
            case 4: return "ERR_FRAG_NEEDED";
            case 5: return "ERR_SRC_ROUTE_FAILED";
            case 9: return "ERR_ADMIN_PROHIBITED_NW";
            case 10: return "ERR_ADMIN_PROHIBITED_HOST";
            case 13: return "ERR_ADMIN_PROHIBITED_COMM";
            default: return "ERR_DEST_UNREACHABLE";
        }
    }
    if (type == ICMPV4_TIME_EXCEEDED) {
        switch (code) {
            case 0: return "ERR_TTL_EXCEEDED";
            case 1: return "ERR_REASSEMBLY_TIMEOUT";
            default: return "ERR_TIME_EXCEEDED";
        }
    }

    return NULL;
}
