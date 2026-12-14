#include <node_api.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
#include "platform.h"

#define DEFAULT_TIMEOUT_MS 2000
#define DEFAULT_COUNT 1
#define MAX_COUNT PING_MAX_COUNT

#define ASSUMED_TTL_64  64
#define ASSUMED_TTL_128 128
#define ASSUMED_TTL_255 255

typedef struct {
    napi_async_work work;
    napi_deferred deferred;

    char host[64];
    int ip_version;
    int id;
    int seq_start;
    int timeout_ms;
    int count;
    int ttl;
    char iface[PING_IFACE_LEN];

    probe_result_t results[MAX_COUNT];
    int result_count;

    char fatal_error[128];
} ping_task_t;

static int estimate_initial_ttl(int received_ttl) {
    if (received_ttl <= ASSUMED_TTL_64) return ASSUMED_TTL_64;
    if (received_ttl <= ASSUMED_TTL_128) return ASSUMED_TTL_128;
    return ASSUMED_TTL_255;
}

static void execute_ping(napi_env env, void *data) {
    (void)env;
    ping_task_t *task = (ping_task_t *)data;

    ping_params_t params;
    memset(&params, 0, sizeof(params));
    snprintf(params.host, sizeof(params.host), "%s", task->host);
    params.ip_version = task->ip_version;
    params.id = task->id;
    params.seq_start = task->seq_start;
    params.timeout_ms = task->timeout_ms;
    params.count = task->count;
    params.ttl = task->ttl;
    snprintf(params.iface, sizeof(params.iface), "%s", task->iface);

    int n = platform_ping(&params, task->results, task->fatal_error, sizeof(task->fatal_error));
    if (n < 0) {
        if (task->fatal_error[0] == '\0') {
            snprintf(task->fatal_error, sizeof(task->fatal_error), "ERR_BACKEND_FAILED");
        }
        return;
    }
    if (n == 0) {
        snprintf(task->fatal_error, sizeof(task->fatal_error), "ERR_NO_RESULT");
        return;
    }
    task->result_count = n;
}

static void set_int_or_null(napi_env env, napi_value obj, const char *key, int value, int has_value) {
    napi_value v;
    if (has_value) {
        napi_create_int32(env, value, &v);
    } else {
        napi_get_null(env, &v);
    }
    napi_set_named_property(env, obj, key, v);
}

static void complete_ping(napi_env env, napi_status status, void *data) {
    ping_task_t *task = (ping_task_t *)data;
    napi_value result;
    napi_create_object(env, &result);

    /*
     * The work can be cancelled before execute_ping() ran (environment teardown). Without this guard
     * result_count would still be 0 and `results[result_count - 1]` below would read out of bounds.
     */
    if (task->fatal_error[0] == '\0' && (status != napi_ok || task->result_count < 1)) {
        snprintf(task->fatal_error, sizeof(task->fatal_error), "ERR_CANCELLED");
    }

    if (task->fatal_error[0] != '\0') {
        napi_value ok_val, latency_null, err_val;
        napi_get_boolean(env, false, &ok_val);
        napi_set_named_property(env, result, "ok", ok_val);
        napi_get_null(env, &latency_null);
        napi_set_named_property(env, result, "latency", latency_null);
        napi_set_named_property(env, result, "rtt", latency_null);
        set_int_or_null(env, result, "ttl", 0, 0);
        set_int_or_null(env, result, "hops", 0, 0);
        set_int_or_null(env, result, "icmpType", 0, 0);
        set_int_or_null(env, result, "icmpCode", 0, 0);
        napi_create_string_utf8(env, task->fatal_error, NAPI_AUTO_LENGTH, &err_val);
        napi_set_named_property(env, result, "error", err_val);
        napi_set_named_property(env, result, "errorReason", err_val);
        napi_value stats_null;
        napi_get_null(env, &stats_null);
        napi_set_named_property(env, result, "stats", stats_null);

        napi_resolve_deferred(env, task->deferred, result);
        napi_delete_async_work(env, task->work);
        free(task);
        return;
    }

    probe_result_t *last = &task->results[task->result_count - 1];

    napi_value ok_val;
    napi_get_boolean(env, last->ok ? true : false, &ok_val);
    napi_set_named_property(env, result, "ok", ok_val);

    if (last->ok) {
        napi_value latency_val;
        napi_create_double(env, last->latency_ms, &latency_val);
        napi_set_named_property(env, result, "latency", latency_val);
    } else {
        napi_value latency_null;
        napi_get_null(env, &latency_null);
        napi_set_named_property(env, result, "latency", latency_null);
    }

    /*
     * `rtt` is the round trip of whatever answered, including a router's Time Exceeded / Unreachable,
     * which `latency` deliberately leaves out (it is null for every failed probe). A real round trip is
     * never exactly zero, so 0 means "nothing answered".
     */
    if (last->latency_ms > 0.0) {
        napi_value rtt_val;
        napi_create_double(env, last->latency_ms, &rtt_val);
        napi_set_named_property(env, result, "rtt", rtt_val);
    } else {
        napi_value rtt_null;
        napi_get_null(env, &rtt_null);
        napi_set_named_property(env, result, "rtt", rtt_null);
    }

    set_int_or_null(env, result, "ttl", last->ttl, last->ttl >= 0);
    if (last->ttl >= 0) {
        int hops = estimate_initial_ttl(last->ttl) - last->ttl;
        set_int_or_null(env, result, "hops", hops, 1);
    } else {
        set_int_or_null(env, result, "hops", 0, 0);
    }
    set_int_or_null(env, result, "icmpType", last->icmp_type, last->icmp_type >= 0);
    set_int_or_null(env, result, "icmpCode", last->icmp_code, last->icmp_code >= 0);

    if (!last->ok) {
        napi_value err_val;
        napi_create_string_utf8(env, last->error_reason, NAPI_AUTO_LENGTH, &err_val);
        napi_set_named_property(env, result, "error", err_val);
        napi_set_named_property(env, result, "errorReason", err_val);
    } else {
        napi_value null_val;
        napi_get_null(env, &null_val);
        napi_set_named_property(env, result, "errorReason", null_val);
    }

    napi_value from_val;
    if (last->from[0] != '\0') {
        napi_create_string_utf8(env, last->from, NAPI_AUTO_LENGTH, &from_val);
    } else {
        napi_get_null(env, &from_val);
    }
    napi_set_named_property(env, result, "from", from_val);

    if (task->count > 1) {
        int sent = task->result_count;
        int received = 0;
        double min_l = 0, max_l = 0, sum_l = 0, sum_sq_diff = 0;
        double latencies[MAX_COUNT];

        for (int i = 0; i < sent; i++) {
            if (task->results[i].ok) {
                double l = task->results[i].latency_ms;
                latencies[received] = l;
                if (received == 0 || l < min_l) min_l = l;
                if (received == 0 || l > max_l) max_l = l;
                sum_l += l;
                received++;
            }
        }

        napi_value stats;
        napi_create_object(env, &stats);

        napi_value sent_val, recv_val, loss_val;
        napi_create_int32(env, sent, &sent_val);
        napi_create_int32(env, received, &recv_val);
        double loss_percent = sent > 0 ? (100.0 * (double)(sent - received) / (double)sent) : 100.0;
        napi_create_double(env, loss_percent, &loss_val);
        napi_set_named_property(env, stats, "sent", sent_val);
        napi_set_named_property(env, stats, "received", recv_val);
        napi_set_named_property(env, stats, "lossPercent", loss_val);

        if (received > 0) {
            double avg = sum_l / received;
            for (int i = 0; i < received; i++) {
                double diff = latencies[i] - avg;
                sum_sq_diff += diff * diff;
            }
            double jitter = received > 1 ? sqrt(sum_sq_diff / received) : 0.0;

            napi_value min_val, max_val, avg_val, jitter_val;
            napi_create_double(env, min_l, &min_val);
            napi_create_double(env, max_l, &max_val);
            napi_create_double(env, avg, &avg_val);
            napi_create_double(env, jitter, &jitter_val);
            napi_set_named_property(env, stats, "min", min_val);
            napi_set_named_property(env, stats, "max", max_val);
            napi_set_named_property(env, stats, "avg", avg_val);
            napi_set_named_property(env, stats, "jitter", jitter_val);
        } else {
            napi_value null_val;
            napi_get_null(env, &null_val);
            napi_set_named_property(env, stats, "min", null_val);
            napi_set_named_property(env, stats, "max", null_val);
            napi_set_named_property(env, stats, "avg", null_val);
            napi_set_named_property(env, stats, "jitter", null_val);
        }

        napi_set_named_property(env, result, "stats", stats);
    } else {
        napi_value stats_null;
        napi_get_null(env, &stats_null);
        napi_set_named_property(env, result, "stats", stats_null);
    }

    napi_resolve_deferred(env, task->deferred, result);
    napi_delete_async_work(env, task->work);
    free(task);
}

static napi_value ping_icmp(napi_env env, napi_callback_info info) {
    size_t argc = 8;
    napi_value args[8];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 4) {
        napi_throw_type_error(env, NULL, "pingIcmp(host, ipVersion, id, seq[, timeoutMs, count, ttl, iface]) needs at least 4 arguments");
        return NULL;
    }

    ping_task_t *task = (ping_task_t *)calloc(1, sizeof(ping_task_t));
    if (task == NULL) {
        napi_throw_error(env, NULL, "pingIcmp: out of memory");
        return NULL;
    }

    size_t host_len = 0;
    int32_t ip_version_val = 0, id_val = 0, seq_val = 0;
    if (napi_get_value_string_utf8(env, args[0], task->host, sizeof(task->host), &host_len) != napi_ok ||
        napi_get_value_int32(env, args[1], &ip_version_val) != napi_ok ||
        napi_get_value_int32(env, args[2], &id_val) != napi_ok ||
        napi_get_value_int32(env, args[3], &seq_val) != napi_ok) {
        free(task);
        napi_throw_type_error(env, NULL, "pingIcmp: host must be a string, ipVersion / id / seq must be numbers");
        return NULL;
    }
    task->ip_version = (ip_version_val == IP_VERSION_6) ? IP_VERSION_6 : IP_VERSION_4;
    task->id = id_val & 0xffff;
    task->seq_start = seq_val & 0xffff;

    /* The remaining arguments are optional: anything that is not a number keeps its default. */
    task->timeout_ms = DEFAULT_TIMEOUT_MS;
    if (argc >= 5) {
        int32_t timeout_val;
        if (napi_get_value_int32(env, args[4], &timeout_val) == napi_ok) {
            task->timeout_ms = timeout_val;
        }
    }

    task->count = DEFAULT_COUNT;
    if (argc >= 6) {
        int32_t count_val;
        if (napi_get_value_int32(env, args[5], &count_val) == napi_ok) {
            if (count_val < 1) count_val = 1;
            if (count_val > MAX_COUNT) count_val = MAX_COUNT;
            task->count = count_val;
        }
    }

    task->ttl = 0;
    if (argc >= 7) {
        int32_t ttl_val;
        if (napi_get_value_int32(env, args[6], &ttl_val) == napi_ok) {
            task->ttl = ttl_val;
        }
    }

    task->iface[0] = '\0';
    if (argc >= 8) {
        napi_valuetype t;
        if (napi_typeof(env, args[7], &t) == napi_ok && t == napi_string) {
            size_t iface_len;
            napi_get_value_string_utf8(env, args[7], task->iface, sizeof(task->iface), &iface_len);
        }
    }

    napi_value promise;
    if (napi_create_promise(env, &task->deferred, &promise) != napi_ok) {
        free(task);
        napi_throw_error(env, NULL, "pingIcmp: could not create a promise");
        return NULL;
    }

    napi_value resource_name;
    napi_create_string_utf8(env, "pingflux_icmp_ping", NAPI_AUTO_LENGTH, &resource_name);

    int created = napi_create_async_work(env, NULL, resource_name, execute_ping, complete_ping, task, &task->work) == napi_ok;
    if (!created || napi_queue_async_work(env, task->work) != napi_ok) {
        /* Nothing was queued, so complete_ping() will never run: release the work and settle the promise here. */
        if (created) {
            napi_delete_async_work(env, task->work);
        }
        napi_value message, error;
        napi_create_string_utf8(env, "pingIcmp: could not schedule the probe", NAPI_AUTO_LENGTH, &message);
        napi_create_error(env, NULL, message, &error);
        napi_reject_deferred(env, task->deferred, error);
        free(task);
    }

    return promise;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    napi_create_function(env, "pingIcmp", NAPI_AUTO_LENGTH, ping_icmp, NULL, &fn);
    napi_set_named_property(env, exports, "pingIcmp", fn);

    napi_value ipv4_val, ipv6_val;
    napi_create_int32(env, IP_VERSION_4, &ipv4_val);
    napi_create_int32(env, IP_VERSION_6, &ipv6_val);
    napi_set_named_property(env, exports, "IP_VERSION_4", ipv4_val);
    napi_set_named_property(env, exports, "IP_VERSION_6", ipv6_val);

    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)