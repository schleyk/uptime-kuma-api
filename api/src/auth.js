"use strict";

const { config } = require("./config");
const { log } = require("./logger");

let warned = false;

/**
 * Express middleware enforcing a bearer token on the REST API.
 * If API_TOKEN is not configured, requests pass through (logged once as a warning).
 * @param {import("express").Request} req Request
 * @param {import("express").Response} res Response
 * @param {import("express").NextFunction} next Next handler
 * @returns {void}
 */
function requireToken(req, res, next) {
    if (!config.apiToken) {
        if (!warned) {
            warned = true;
            log.warn("auth", "API_TOKEN is not set - the REST API is UNPROTECTED.");
        }
        return next();
    }

    const header = req.headers["authorization"] || "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    const token = match ? match[1] : req.headers["x-api-key"];

    if (token && token === config.apiToken) {
        return next();
    }

    return res.status(401).json({ ok: false, error: "Unauthorized" });
}

module.exports = { requireToken };
