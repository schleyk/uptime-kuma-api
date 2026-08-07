"use strict";

/**
 * Central configuration, read from environment variables.
 * All Uptime-Kuma-facing settings map to how the API connects to the Kuma
 * Socket.IO server; API_TOKEN protects the REST API this service exposes.
 */

function requireEnv(name) {
    const value = process.env[name];
    if (!value) {
        throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
}

const config = {
    // The REST API this sidecar exposes
    port: parseInt(process.env.PORT || "3001", 10),
    // Bearer token that REST clients must send (Authorization: Bearer <token>).
    // If empty, the REST API is UNPROTECTED - only acceptable on a private network.
    apiToken: process.env.API_TOKEN || "",

    // Uptime Kuma connection (Socket.IO)
    kuma: {
        // e.g. http://uptime-kuma:3001 (the Kuma container name on the docker network)
        url: process.env.KUMA_URL || "http://uptime-kuma:3001",
        username: requireEnv("KUMA_USERNAME"),
        password: requireEnv("KUMA_PASSWORD"),
        // Optional TOTP token if 2FA is enabled on the Kuma account.
        // Note: 2FA tokens rotate; prefer a dedicated account without 2FA for automation.
        twoFAToken: process.env.KUMA_2FA_TOKEN || undefined,
        // Reject self-signed TLS certs when KUMA_URL is https. Default: reject.
        rejectUnauthorized: process.env.KUMA_TLS_INSECURE !== "true",
    },

    // Log level: "debug" | "info" | "warn" | "error"
    logLevel: process.env.LOG_LEVEL || "info",
};

module.exports = { config };
