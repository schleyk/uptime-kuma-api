"use strict";

const express = require("express");
const { config } = require("./config");
const { log } = require("./logger");
const { KumaClient } = require("./kumaClient");
const { createRouter } = require("./routes");

function main() {
    const kuma = new KumaClient();
    kuma.start();

    const app = express();
    app.disable("x-powered-by");
    app.use(express.json({ limit: "1mb" }));

    app.use("/", createRouter(kuma));

    // 404
    app.use((req, res) => {
        res.status(404).json({ ok: false, error: "Not found" });
    });

    // Central error handler
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => {
        log.error("http", `${req.method} ${req.path} -> ${err.message}`);
        const status = /not connected|not logged in/i.test(err.message) ? 503 : 400;
        res.status(status).json({ ok: false, error: err.message });
    });

    const server = app.listen(config.port, "0.0.0.0", () => {
        log.info("http", `Uptime Kuma API listening on port ${config.port}`);
        if (!config.apiToken) {
            log.warn("http", "No API_TOKEN set - REST API is UNPROTECTED.");
        }
    });

    const shutdown = (signal) => {
        log.info("http", `Received ${signal}, shutting down...`);
        server.close(() => process.exit(0));
        // Force-exit if not closed in time
        setTimeout(() => process.exit(0), 5000).unref();
    };
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
}

main();
