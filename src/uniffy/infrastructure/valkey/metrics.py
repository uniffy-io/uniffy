from prometheus_client import Counter, Gauge

PUBSUB_ACTIVE_SUBSCRIBERS = Gauge(
    "uniffy_pubsub_active_subscribers",
    "Number of active Pub/Sub subscriber streams",
    multiprocess_mode="livesum",
)

PUBSUB_OPEN_CONNECTIONS = Gauge(
    "uniffy_pubsub_shared_connections",
    "Open Valkey connections that carry the channel subscriptions of many streams",
    multiprocess_mode="livesum",
)

PUBSUB_SHARED_STREAMS = Gauge(
    "uniffy_pubsub_shared_streams",
    "Streams placed on the shared subscriber connections",
    multiprocess_mode="livesum",
)

PUBSUB_CONNECTION_DROPS_TOTAL = Counter(
    "uniffy_pubsub_shared_connection_drops_total",
    "Shared subscriber connections that dropped while they served streams",
)

PUBSUB_FULL_QUEUES_TOTAL = Counter(
    "uniffy_pubsub_full_queues_total",
    "Times a stream fell so far behind that its waiting messages were dropped",
)

CACHE_OP_TIMEOUT_TOTAL = Counter(
    "uniffy_cache_op_timeout_total",
    "Valkey ops-client calls that tripped the per-call deadline guard",
    ["namespace", "op"],
)
