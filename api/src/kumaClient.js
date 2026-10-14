"use strict";

const { io } = require("socket.io-client");
const { config } = require("./config");
const { log } = require("./logger");

/**
 * KumaClient wraps a Socket.IO connection to an Uptime Kuma server.
 *
 * Uptime Kuma has no full REST API: the web UI talks to the server over
 * Socket.IO. This client logs in with username/password (and an optional 2FA
 * token), then listens to the same events the UI receives and keeps an
 * in-memory snapshot of the current state (monitors, latest heartbeats,
 * uptime, average ping, server info).
 *
 * It also exposes an rpc() helper to invoke server-side actions (add, edit,
 * pause, resume, delete, getMonitorBeats, ...) using Socket.IO acknowledgements.
 */
class KumaClient {
    constructor() {
        this.socket = null;
        this.connected = false;
        this.loggedIn = false;
        this._loginInProgress = false;
        this.lastError = null;

        // Cached state, keyed by monitor id (as string).
        this.monitors = {}; // id -> monitor JSON (from monitorList / updateMonitorIntoList)
        this.heartbeats = {}; // id -> latest heartbeat
        this.heartbeatLists = {}; // id -> recent heartbeat array (from heartbeatList)
        this.importantHeartbeats = {}; // id -> important heartbeat array
        this.uptime = {}; // id -> { "24": n, "720": n, "1y": n }
        this.avgPing = {}; // id -> number|null
        this.info = {}; // server info
    }

    /** True when we have an authenticated, live connection. */
    isReady() {
        return this.connected && this.loggedIn;
    }

    status() {
        return {
            connected: this.connected,
            loggedIn: this.loggedIn,
            monitorCount: Object.keys(this.monitors).length,
            kumaUrl: config.kuma.url,
            lastError: this.lastError,
        };
    }

    /** Establish the connection and register all event listeners. */
    start() {
        log.info("kuma", `Connecting to Uptime Kuma at ${config.kuma.url}`);

        this.socket = io(config.kuma.url, {
            // Let Socket.IO negotiate: handshake via polling (always allowed by
            // the Kuma server), then upgrade to websocket. Forcing
            // ["websocket"] breaks in many Docker/proxy setups ("websocket error").
            transports: ["polling", "websocket"],
            rejectUnauthorized: config.kuma.rejectUnauthorized,
            reconnection: true,
            reconnectionDelay: 2000,
            reconnectionDelayMax: 15000,
            timeout: 20000,
        });

        this.socket.on("connect", () => {
            this.connected = true;
            this.lastError = null;
            log.info("kuma", "Socket connected, logging in...");
            this._login();
        });

        this.socket.on("disconnect", (reason) => {
            this.connected = false;
            this.loggedIn = false;
            this._loginInProgress = false;
            log.warn("kuma", `Socket disconnected: ${reason}`);
        });

        this.socket.on("connect_error", (err) => {
            this.lastError = err.message;
            log.error("kuma", `Connection error: ${err.message}`);
        });

        this._registerStateListeners();
    }

    _login() {
        if (this._loginInProgress) {
            return;
        }
        this._loginInProgress = true;

        const payload = {
            username: config.kuma.username,
            password: config.kuma.password,
        };
        if (config.kuma.twoFAToken) {
            payload.token = config.kuma.twoFAToken;
        }

        // Use an ack timeout so a lost/blocked login response does not leave us
        // stuck as "connected but not logged in" forever.
        this.socket.timeout(15000).emit("login", payload, (err, res) => {
            this._loginInProgress = false;

            if (err) {
                this.loggedIn = false;
                this.lastError = "login timed out (no response from Kuma)";
                log.error("kuma", this.lastError + " - retrying in 3s");
                // Retry while the socket is still up
                if (this.connected) {
                    setTimeout(() => this._login(), 3000);
                }
                return;
            }

            if (res && res.ok) {
                this.loggedIn = true;
                this.lastError = null;
                log.info("kuma", "Logged in to Uptime Kuma successfully");
            } else if (res && res.tokenRequired) {
                this.loggedIn = false;
                this.lastError = "2FA token required (set KUMA_2FA_TOKEN)";
                log.error("kuma", this.lastError);
            } else {
                this.loggedIn = false;
                this.lastError = (res && res.msg) || "login failed";
                log.error("kuma", `Login failed: ${this.lastError}`);
            }
        });
    }

    _registerStateListeners() {
        const s = this.socket;

        // Full monitor list (sent right after login)
        s.on("monitorList", (list) => {
            this.monitors = list || {};
            log.debug("kuma", `monitorList received: ${Object.keys(this.monitors).length} monitors`);
        });

        // Single monitor added/updated
        s.on("updateMonitorIntoList", (list) => {
            Object.assign(this.monitors, list || {});
        });

        // Monitor removed
        s.on("deleteMonitorFromList", (monitorID) => {
            delete this.monitors[String(monitorID)];
            delete this.heartbeats[String(monitorID)];
            delete this.heartbeatLists[String(monitorID)];
        });

        // Live single heartbeat
        s.on("heartbeat", (beat) => {
            if (!beat || beat.monitorID == null) {
                return;
            }
            const id = String(beat.monitorID);
            this.heartbeats[id] = beat;
            const list = this.heartbeatLists[id] || [];
            list.push(beat);
            // Keep the rolling window bounded
            if (list.length > 100) {
                list.shift();
            }
            this.heartbeatLists[id] = list;
        });

        // Recent heartbeat list (bulk) - (monitorID, array, overwrite)
        s.on("heartbeatList", (monitorID, list, overwrite) => {
            const id = String(monitorID);
            if (overwrite || !this.heartbeatLists[id]) {
                this.heartbeatLists[id] = list || [];
            } else {
                this.heartbeatLists[id] = (list || []).concat(this.heartbeatLists[id]);
            }
            const arr = this.heartbeatLists[id];
            if (arr.length) {
                this.heartbeats[id] = arr[arr.length - 1];
            }
        });

        s.on("importantHeartbeatList", (monitorID, list, overwrite) => {
            const id = String(monitorID);
            if (overwrite || !this.importantHeartbeats[id]) {
                this.importantHeartbeats[id] = list || [];
            } else {
                this.importantHeartbeats[id] = (list || []).concat(this.importantHeartbeats[id]);
            }
        });

        // Uptime: (monitorID, period, value) where period is 24 | 720 | "1y"
        s.on("uptime", (monitorID, period, value) => {
            const id = String(monitorID);
            this.uptime[id] = this.uptime[id] || {};
            this.uptime[id][String(period)] = value;
        });

        // Average ping (24h): (monitorID, value)
        s.on("avgPing", (monitorID, value) => {
            this.avgPing[String(monitorID)] = value;
        });

        s.on("info", (info) => {
            this.info = info || {};
        });
    }

    /**
     * Invoke a Socket.IO event that uses an acknowledgement callback and
     * resolve with the server's response. Rejects on timeout or {ok:false}.
     * @param {string} event Event name
     * @param {Array} args Arguments to pass before the ack callback
     * @param {number} timeoutMs Timeout in milliseconds
     * @returns {Promise<object>} Server acknowledgement payload
     */
    rpc(event, args = [], timeoutMs = 15000) {
        return new Promise((resolve, reject) => {
            if (!this.isReady()) {
                reject(new Error("Not connected / not logged in to Uptime Kuma"));
                return;
            }

            let settled = false;
            const timer = setTimeout(() => {
                if (settled) {
                    return;
                }
                settled = true;
                reject(new Error(`Timeout waiting for '${event}' response`));
            }, timeoutMs);

            const ack = (res) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                if (res && res.ok === false) {
                    reject(new Error(res.msg || `'${event}' failed`));
                } else {
                    resolve(res);
                }
            };

            this.socket.emit(event, ...args, ack);
        });
    }
}

module.exports = { KumaClient };
