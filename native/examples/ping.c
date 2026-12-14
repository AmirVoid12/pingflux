/* Standalone use of the C API, no Node.js: ping <ip-address> [count] */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "platform.h"

int main(int argc, char **argv) {
    ping_params_t p;
    probe_result_t r[PING_MAX_COUNT];
    char fatal[128] = "";

    if (argc < 2) {
        fprintf(stderr, "usage: %s <ip-address> [count]\n", argv[0]);
        return 2;
    }
    memset(&p, 0, sizeof(p));
    snprintf(p.host, sizeof(p.host), "%s", argv[1]);
    p.ip_version = strchr(argv[1], ':') ? IP_VERSION_6 : IP_VERSION_4;
    p.id = 0x5046;
    p.seq_start = 1;
    p.timeout_ms = 2000;
    p.count = argc > 2 ? atoi(argv[2]) : 4;

    int n = platform_ping(&p, r, fatal, sizeof(fatal));
    if (n < 0) {
        fprintf(stderr, "%s\n", fatal);
        return 1;
    }
    int received = 0;
    for (int i = 0; i < n; i++) {
        if (r[i].ok) {
            received++;
            printf("reply from %s: %.2f ms\n", r[i].from, r[i].latency_ms);
        } else {
            printf("%s\n", r[i].error_reason);
        }
    }
    return received > 0 ? 0 : 1;
}
