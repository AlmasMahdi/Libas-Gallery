'use strict';

const crypto = require('crypto');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const Session = require('../models/Session');
const User = require('../models/User');
const { MongoRateLimitStore } = require('./mongoRateLimitStore');
const { signSessionId, verifySessionToken } = require('../utils/crypto');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_RENEW_THRESHOLD_MS = 20 * 24 * 60 * 60 * 1000;

function buildHelmetMiddleware() {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"]
      }
    },
    crossOriginEmbedderPolicy: false
  });
}

function sanitizeInPlace(target, parentKey) {
  if (!target || typeof target !== 'object') return target;
  if (Array.isArray(target)) {
    for (let i = 0; i < target.length; i += 1) {
      sanitizeInPlace(target[i], parentKey);
    }
    return target;
  }
  const allowCutMapKey = parentKey === 'cutPriceAdjustments';
  const keys = Object.keys(target);
  for (const key of keys) {
    const val = target[key];
    const isSafeCutKey =
      allowCutMapKey &&
      /^[a-zA-Z0-9 ._-]{1,40}$/.test(key) &&
      (typeof val === 'number' || typeof val === 'string');

    if (
      key.startsWith('$') ||
      (key.indexOf('.') !== -1 && !isSafeCutKey) ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      delete target[key];
      continue;
    }
    if (val && typeof val === 'object') {
      sanitizeInPlace(val, key);
    }
  }
  return target;
}

function sanitizeInput(req, res, next) {
  if (req.body && typeof req.body === 'object') sanitizeInPlace(req.body);
  if (req.query && typeof req.query === 'object') sanitizeInPlace(req.query);
  if (req.params && typeof req.params === 'object') sanitizeInPlace(req.params);
  next();
}

function parseAllowedOrigins() {
  return String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function requireSameOriginForMutations(req, res, next) {
  const origin = req.headers.origin;
  const allowlist = parseAllowedOrigins();
  if (origin && allowlist.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }

  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== req.headers.host && !allowlist.includes(origin)) {
        return res.status(403).json({ error: 'Cross-origin mutation blocked.' });
      }
    } catch (e) {
      return res.status(403).json({ error: 'Invalid Origin header.' });
    }
  }
  return next();
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (e) {
      cookies[key] = val;
    }
  });
  return cookies;
}

function setSignedSessionCookie(res, sid, secret) {
  const signedToken = signSessionId(sid, secret);
  res.cookie('lg_sid', signedToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_TTL_MS
  });
}

function createSessionMiddleware(sessionSecret) {
  const rawSecret = sessionSecret || process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === 'production' && (!rawSecret || String(rawSecret).length < 32)) {
    throw new Error('SESSION_SECRET must be set to at least 32 characters in production.');
  }
  const secret = rawSecret || crypto.randomBytes(32).toString('hex');

  return async function attachSession(req, res, next) {
    try {
      const cookies = parseCookies(req.headers.cookie);
      let sid = verifySessionToken(cookies.lg_sid, secret);
      let sessionDoc = sid ? await Session.findOne({ sid }) : null;

      if (!sessionDoc) {
        sid = crypto.randomBytes(24).toString('hex');
        sessionDoc = await Session.create({
          sid,
          userId: null,
          cart: [],
          promoCode: '',
          note: '',
          expiresAt: new Date(Date.now() + SESSION_TTL_MS)
        });
        setSignedSessionCookie(res, sid, secret);
      } else if (
        !sessionDoc.expiresAt ||
        sessionDoc.expiresAt.getTime() - Date.now() < SESSION_RENEW_THRESHOLD_MS
      ) {
        sessionDoc.expiresAt = new Date(Date.now() + SESSION_TTL_MS);
        await sessionDoc.save();
        setSignedSessionCookie(res, sid, secret);
      }

      req.sid = sid;
      req.session = sessionDoc;
      req.user = sessionDoc.userId ? await User.findById(sessionDoc.userId) : null;

      req.rotateSession = async function rotateSession(nextUserId) {
        const newSid = crypto.randomBytes(24).toString('hex');
        sessionDoc.sid = newSid;
        if (nextUserId !== undefined) {
          sessionDoc.userId = nextUserId;
        }
        sessionDoc.expiresAt = new Date(Date.now() + SESSION_TTL_MS);
        await sessionDoc.save();
        req.sid = newSid;
        setSignedSessionCookie(res, newSid, secret);
        return newSid;
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Admin authentication required.' });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin privileges required.' });
  }
  next();
}

function createRateLimiters(options) {
  const opts = options || {};
  const authWindowMs = 15 * 60 * 1000;
  const apiWindowMs = 15 * 60 * 1000;
  const authStore = new MongoRateLimitStore('auth');
  const apiStore = new MongoRateLimitStore('api');

  const authLimiter = rateLimit({
    windowMs: authWindowMs,
    max: opts.authMax || 25,
    standardHeaders: true,
    legacyHeaders: false,
    store: authStore,
    passOnStoreError: true,
    message: { error: 'Too many authentication attempts. Please try again later.' }
  });

  const apiLimiter = rateLimit({
    windowMs: apiWindowMs,
    max: opts.apiMax || 600,
    standardHeaders: true,
    legacyHeaders: false,
    store: apiStore,
    passOnStoreError: true,
    message: { error: 'Too many requests. Please slow down.' }
  });

  return { authLimiter, apiLimiter };
}

module.exports = {
  buildHelmetMiddleware,
  sanitizeInput,
  requireSameOriginForMutations,
  createSessionMiddleware,
  requireAuth,
  requireAdmin,
  createRateLimiters
};
