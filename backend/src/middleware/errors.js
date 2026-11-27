'use strict';

const { createLogger } = require('../utils/logger');

const log = createLogger('http');

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function notFound(req, res) {
  res.status(404).json({ error: `Route introuvable : ${req.method} ${req.originalUrl}` });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) {
    log.error('Erreur serveur', { message: err.message, stack: err.stack, path: req.originalUrl });
  }
  res.status(status).json({
    error: status >= 500 ? 'Erreur interne du serveur.' : err.message,
    ...(err.details ? { details: err.details } : {}),
  });
}

module.exports = { asyncHandler, notFound, errorHandler };
