"use strict";

const { config } = require("./config");

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[config.logLevel] ?? LEVELS.info;

function emit(level, args) {
    if (LEVELS[level] < threshold) {
        return;
    }
    const ts = new Date().toISOString();
    const line = `[${ts}] [${level.toUpperCase()}]`;
    // eslint-disable-next-line no-console
    (level === "error" ? console.error : console.log)(line, ...args);
}

const log = {
    debug: (...a) => emit("debug", a),
    info: (...a) => emit("info", a),
    warn: (...a) => emit("warn", a),
    error: (...a) => emit("error", a),
};

module.exports = { log };
