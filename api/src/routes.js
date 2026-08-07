"use strict";

const express = require("express");
const { requireToken } = require("./auth");

/** Status code -> human readable name, matching Uptime Kuma's constants. */
const STATUS_NAMES = { 0: "down", 1: "up", 2: "pending", 3: "maintenance" };

/**
 * Build a combined view of a monitor merging cached monitor config with its
 * latest heartbeat, uptime and average ping.
 * @param {import("./kumaClient").KumaClient} kuma Client holding cached state
 * @param {string} id Monitor id
 * @returns {object|null} Combined monitor view or null if unknown
 */
function buildMonitorView(kuma, id) {
    const monitor = kuma.monitors[id];
    if (!monitor) {
        return null;
    }
    const beat = kuma.heartbeats[id] || null;
    const uptime = kuma.uptime[id] || {};
    return {
        id: monitor.id,
        name: monitor.name,
        type: monitor.type,
        url: monitor.url,
        hostname: monitor.hostname,
        port: monitor.port,
        interval: monitor.interval,
        active: monitor.active,
        parent: monitor.parent,
        tags: monitor.tags,
        status: beat ? beat.status : null,
        statusName: beat ? STATUS_NAMES[beat.status] : null,
        lastHeartbeat: beat,
        ping: beat ? beat.ping : null,
        avgPing: kuma.avgPing[id] ?? null,
        uptime: {
            "24h": uptime["24"] ?? null,
            "30d": uptime["720"] ?? null,
            "1y": uptime["1y"] ?? null,
        },
    };
}

/**
 * Create the Express router exposing the REST API.
 * @param {import("./kumaClient").KumaClient} kuma Connected Kuma client
 * @returns {import("express").Router} Configured router
 */
function createRouter(kuma) {
    const router = express.Router();

    // --- Health (no auth, for container/orchestrator probes) ---
    router.get("/health", (req, res) => {
        const ready = kuma.isReady();
        res.status(ready ? 200 : 503).json({ ok: ready, ...kuma.status() });
    });

    // Everything below requires the API token
    router.use(requireToken);

    // --- Server info ---
    router.get("/api/info", (req, res) => {
        res.json({ ok: true, info: kuma.info });
    });

    // --- Aggregate status summary ---
    router.get("/api/status", (req, res) => {
        const summary = { total: 0, up: 0, down: 0, pending: 0, maintenance: 0, unknown: 0 };
        for (const id of Object.keys(kuma.monitors)) {
            summary.total++;
            const beat = kuma.heartbeats[id];
            const name = beat ? STATUS_NAMES[beat.status] : null;
            if (name && summary[name] !== undefined) {
                summary[name]++;
            } else {
                summary.unknown++;
            }
        }
        res.json({ ok: true, summary });
    });

    // --- List monitors ---
    router.get("/api/monitors", (req, res) => {
        const monitors = Object.keys(kuma.monitors).map((id) => buildMonitorView(kuma, id));
        res.json({ ok: true, count: monitors.length, monitors });
    });

    // --- Single monitor ---
    router.get("/api/monitors/:id", (req, res) => {
        const view = buildMonitorView(kuma, req.params.id);
        if (!view) {
            return res.status(404).json({ ok: false, error: "Monitor not found" });
        }
        res.json({ ok: true, monitor: view });
    });

    // --- Full monitor config (live fetch from Kuma, includes sensitive fields) ---
    router.get("/api/monitors/:id/config", async (req, res, next) => {
        try {
            const result = await kuma.rpc("getMonitor", [Number(req.params.id)]);
            res.json({ ok: true, monitor: result.monitor });
        } catch (err) {
            next(err);
        }
    });

    // --- Heartbeat history: ?period=<hours> (default 24) ---
    router.get("/api/monitors/:id/beats", async (req, res, next) => {
        try {
            const period = parseInt(req.query.period || "24", 10);
            const result = await kuma.rpc("getMonitorBeats", [Number(req.params.id), period]);
            res.json({ ok: true, period, beats: result.data || [] });
        } catch (err) {
            next(err);
        }
    });

    // --- Cached recent heartbeats + important events (no round-trip) ---
    router.get("/api/monitors/:id/heartbeats", (req, res) => {
        const id = req.params.id;
        if (!kuma.monitors[id]) {
            return res.status(404).json({ ok: false, error: "Monitor not found" });
        }
        res.json({
            ok: true,
            recent: kuma.heartbeatLists[id] || [],
            important: kuma.importantHeartbeats[id] || [],
        });
    });

    // --- Pause / resume ---
    router.post("/api/monitors/:id/pause", async (req, res, next) => {
        try {
            await kuma.rpc("pauseMonitor", [Number(req.params.id)]);
            res.json({ ok: true, msg: "paused" });
        } catch (err) {
            next(err);
        }
    });

    router.post("/api/monitors/:id/resume", async (req, res, next) => {
        try {
            await kuma.rpc("resumeMonitor", [Number(req.params.id)]);
            res.json({ ok: true, msg: "resumed" });
        } catch (err) {
            next(err);
        }
    });

    // --- Create a monitor ---
    // Body is passed to Kuma's "add"; sensible defaults fill required fields.
    // Optional "tags": [tagId, ...] or [{ tagId, value }, ...] are assigned
    // after creation (Kuma's "add" itself does not handle tags).
    router.post("/api/monitors", async (req, res, next) => {
        try {
            const body = req.body || {};
            const tags = Array.isArray(body.tags) ? body.tags : [];
            delete body.tags;

            const monitor = withMonitorDefaults(body);
            const result = await kuma.rpc("add", [monitor]);
            const monitorID = result.monitorID;

            const assignedTags = [];
            for (const t of tags) {
                const tagId = typeof t === "object" ? t.tagId : t;
                const value = typeof t === "object" ? t.value ?? "" : "";
                if (tagId == null) {
                    continue;
                }
                await kuma.rpc("addMonitorTag", [Number(tagId), monitorID, value]);
                assignedTags.push({ tagId: Number(tagId), value });
            }

            res.status(201).json({ ok: true, monitorID, tags: assignedTags });
        } catch (err) {
            next(err);
        }
    });

    // --- Edit a monitor (partial): merges patch onto current config ---
    router.patch("/api/monitors/:id", async (req, res, next) => {
        try {
            const id = Number(req.params.id);
            const current = await kuma.rpc("getMonitor", [id]);
            const merged = { ...current.monitor, ...(req.body || {}), id };
            if (!Array.isArray(merged.accepted_statuscodes)) {
                merged.accepted_statuscodes = ["200-299"];
            }
            merged.accepted_statuscodes = merged.accepted_statuscodes.map(String);
            await kuma.rpc("editMonitor", [merged]);
            res.json({ ok: true, monitorID: id });
        } catch (err) {
            next(err);
        }
    });

    // --- Delete a monitor: ?deleteChildren=true to cascade groups ---
    router.delete("/api/monitors/:id", async (req, res, next) => {
        try {
            const deleteChildren = req.query.deleteChildren === "true";
            await kuma.rpc("deleteMonitor", [Number(req.params.id), deleteChildren]);
            res.json({ ok: true, msg: "deleted" });
        } catch (err) {
            next(err);
        }
    });

    // --- Tags: list all tag definitions ---
    router.get("/api/tags", async (req, res, next) => {
        try {
            const result = await kuma.rpc("getTags", []);
            res.json({ ok: true, tags: result.tags || [] });
        } catch (err) {
            next(err);
        }
    });

    // --- Tags: create a tag definition ({ name, color }) ---
    router.post("/api/tags", async (req, res, next) => {
        try {
            const { name, color } = req.body || {};
            if (!name) {
                return res.status(400).json({ ok: false, error: "name is required" });
            }
            const result = await kuma.rpc("addTag", [{ name, color: color || "#4B5563" }]);
            res.status(201).json({ ok: true, tag: result.tag });
        } catch (err) {
            next(err);
        }
    });

    // --- Tags: delete a tag definition (removes it from all monitors) ---
    router.delete("/api/tags/:tagId", async (req, res, next) => {
        try {
            await kuma.rpc("deleteTag", [Number(req.params.tagId)]);
            res.json({ ok: true, msg: "deleted" });
        } catch (err) {
            next(err);
        }
    });

    // --- Assign an existing tag to a monitor ({ tagId, value? }) ---
    router.post("/api/monitors/:id/tags", async (req, res, next) => {
        try {
            const monitorID = Number(req.params.id);
            const { tagId, value } = req.body || {};
            if (tagId == null) {
                return res.status(400).json({ ok: false, error: "tagId is required" });
            }
            await kuma.rpc("addMonitorTag", [Number(tagId), monitorID, value ?? ""]);
            res.status(201).json({ ok: true, msg: "tag added to monitor" });
        } catch (err) {
            next(err);
        }
    });

    // --- Remove a tag from a monitor (value must match, defaults to "") ---
    router.delete("/api/monitors/:id/tags/:tagId", async (req, res, next) => {
        try {
            const monitorID = Number(req.params.id);
            const tagID = Number(req.params.tagId);
            const value = req.query.value ?? "";
            await kuma.rpc("deleteMonitorTag", [tagID, monitorID, value]);
            res.json({ ok: true, msg: "tag removed from monitor" });
        } catch (err) {
            next(err);
        }
    });

    // --- Prometheus-style metrics of monitor status (bonus) ---
    router.get("/metrics", (req, res) => {
        const lines = [
            "# HELP uptime_kuma_monitor_status Monitor status (0=down 1=up 2=pending 3=maintenance)",
            "# TYPE uptime_kuma_monitor_status gauge",
        ];
        for (const id of Object.keys(kuma.monitors)) {
            const m = kuma.monitors[id];
            const beat = kuma.heartbeats[id];
            const status = beat ? beat.status : -1;
            const name = (m.name || "").replace(/"/g, '\\"');
            lines.push(`uptime_kuma_monitor_status{monitor_id="${id}",monitor_name="${name}"} ${status}`);
            if (beat && beat.ping != null) {
                lines.push(`uptime_kuma_monitor_ping{monitor_id="${id}",monitor_name="${name}"} ${beat.ping}`);
            }
        }
        res.type("text/plain").send(lines.join("\n") + "\n");
    });

    return router;
}

/**
 * Fill in the fields Uptime Kuma's "add" handler requires so a minimal body
 * (e.g. { name, url }) works without throwing server-side.
 * @param {object} body User-supplied monitor fields
 * @returns {object} Monitor object with defaults applied
 */
function withMonitorDefaults(body) {
    return {
        type: "http",
        name: "New Monitor",
        interval: 60,
        retryInterval: 60,
        resendInterval: 0,
        maxretries: 1,
        timeout: 48,
        method: "GET",
        accepted_statuscodes: ["200-299"],
        notificationIDList: {},
        conditions: [],
        kafkaProducerBrokers: [],
        kafkaProducerSaslOptions: {},
        rabbitmqNodes: [],
        active: true,
        ...body,
        // Kuma expects string status code ranges
        ...(body.accepted_statuscodes
            ? { accepted_statuscodes: body.accepted_statuscodes.map(String) }
            : {}),
    };
}

module.exports = { createRouter };
