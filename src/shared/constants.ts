/** Wire protocol. Bump PROTOCOL_VERSION for any incompatible change. */
export const PROTOCOL_VERSION = '1'
export const UPGRADE_PROTOCOL = 'open-tunnel'

/** Gateway defaults. Every limit can be overridden through createGateway options. */
export const DEFAULT_GATEWAY_HOST = '127.0.0.1'
export const DEFAULT_GATEWAY_PORT = 8080
export const MIN_TOKEN_LENGTH = 32
export const MAX_TUNNELS_PER_TOKEN = 5
export const MAX_IDLE_SOCKETS_PER_TUNNEL = 10
export const MAX_ACTIVE_REQUESTS_PER_TUNNEL = 100
export const RATE_LIMIT_PER_MINUTE = 300
export const GRACE_PERIOD_MS = 30_000
export const SOCKET_WAIT_MS = 10_000
export const IDLE_DATA_SOCKET_MS = 5 * 60_000
export const UPSTREAM_IDLE_MS = 60_000
export const WEBSOCKET_IDLE_MS = 10 * 60_000
export const MAX_REGISTER_BODY_BYTES = 1024
export const RANDOM_NAME_ATTEMPTS = 20

/** Anonymous tunnels, only on a gateway started with --open. */
export const ANON_TTL_MS = 60 * 60_000
export const MAX_ANON_TUNNELS_PER_IP = 2
export const ANON_CREATES_PER_HOUR_PER_IP = 10
export const MAX_ANON_TUNNELS = 20
/** Traffic (both directions) one anonymous tunnel may relay before it is closed. */
export const ANON_MAX_BYTES = 500 * 1024 * 1024

/** Visitor warning page in front of anonymous tunnels. */
export const ACK_COOKIE = 'open_tunnel_ack'
export const ACK_MAX_AGE_SECONDS = 60 * 60
export const SKIP_WARNING_HEADER = 'open-tunnel-skip-warning'

/** Client defaults. */
export const DEFAULT_CLIENT_SOCKETS = 6
export const RECONNECT_MIN_MS = 500
export const RECONNECT_MAX_MS = 15_000
export const REQUEST_TIMEOUT_MS = 10_000
export const UNREGISTER_TIMEOUT_MS = 2_000
export const FIRST_SOCKET_TIMEOUT_MS = 10_000
export const LOCAL_CONNECT_TIMEOUT_MS = 5_000
export const KEEPALIVE_MS = 30_000
