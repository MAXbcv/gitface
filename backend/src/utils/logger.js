'use strict';

const { config } = require('../config');

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };
const currentLevel = LEVELS[config.logLevel] ?? LEVELS.info;

function write(level, scope, message, meta) {
  if ((LEVELS[level] ?? 0) > currentLevel) return;
  const line = {
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...(meta && typeof meta === 'object' ? meta : meta !== undefined ? { meta } : {}),
  };
  const text = JSON.stringify(line);
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
}

function createLogger(scope) {
  return {
    error: (message, meta) => write('error', scope, message, meta),
    warn: (message, meta) => write('warn', scope, message, meta),
    info: (message, meta) => write('info', scope, message, meta),
    debug: (message, meta) => write('debug', scope, message, meta),
  };
}

module.exports = { createLogger };
