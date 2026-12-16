'use strict';

const mongoose = require('mongoose');
const RateLimitHit = require('../models/RateLimitHit');

class MongoRateLimitStore {
  constructor(prefix) {
    this.prefix = String(prefix || 'rl');
    this.windowMs = 15 * 60 * 1000;
    this.localKeys = false;
    this.fallbackCounts = new Map();
  }

  init(options) {
    if (options && Number(options.windowMs) > 0) {
      this.windowMs = Number(options.windowMs);
    }
  }

  _windowInfo() {
    const windowId = Math.floor(Date.now() / this.windowMs);
    const resetTime = new Date((windowId + 1) * this.windowMs);
    return { windowId, resetTime };
  }

  _buildKey(key, windowId) {
    return this.prefix + ':' + windowId + ':' + String(key);
  }

  async get(key) {
    const { windowId, resetTime } = this._windowInfo();
    const dbKey = this._buildKey(key, windowId);
    if (mongoose.connection.readyState !== 1) {
      const mem = this.fallbackCounts.get(dbKey);
      return mem ? { totalHits: mem.totalHits, resetTime: mem.resetTime } : undefined;
    }
    const doc = await RateLimitHit.findOne({ key: dbKey }).lean();
    if (!doc) return undefined;
    return { totalHits: doc.totalHits, resetTime: doc.expiresAt || resetTime };
  }

  async increment(key) {
    const { windowId, resetTime } = this._windowInfo();
    const dbKey = this._buildKey(key, windowId);

    if (mongoose.connection.readyState !== 1) {
      const existing = this.fallbackCounts.get(dbKey);
      const nextHits = existing ? existing.totalHits + 1 : 1;
      const entry = { totalHits: nextHits, resetTime };
      this.fallbackCounts.set(dbKey, entry);
      if (this.fallbackCounts.size > 5000) {
        this.fallbackCounts.clear();
      }
      return entry;
    }

    const doc = await RateLimitHit.findOneAndUpdate(
      { key: dbKey },
      {
        $inc: { totalHits: 1 },
        $setOnInsert: { key: dbKey, expiresAt: resetTime }
      },
      { upsert: true, returnDocument: 'after' }
    );
    return {
      totalHits: doc.totalHits,
      resetTime: doc.expiresAt || resetTime
    };
  }

  async decrement(key) {
    const { windowId } = this._windowInfo();
    const dbKey = this._buildKey(key, windowId);
    if (mongoose.connection.readyState !== 1) {
      const existing = this.fallbackCounts.get(dbKey);
      if (existing && existing.totalHits > 0) existing.totalHits -= 1;
      return;
    }
    await RateLimitHit.updateOne(
      { key: dbKey, totalHits: { $gt: 0 } },
      { $inc: { totalHits: -1 } }
    ).catch(() => {});
  }

  async resetKey(key) {
    const { windowId } = this._windowInfo();
    const dbKey = this._buildKey(key, windowId);
    this.fallbackCounts.delete(dbKey);
    if (mongoose.connection.readyState === 1) {
      await RateLimitHit.deleteOne({ key: dbKey }).catch(() => {});
    }
  }
}

module.exports = { MongoRateLimitStore };
