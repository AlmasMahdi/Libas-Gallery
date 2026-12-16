'use strict';

const mongoose = require('mongoose');

const rateLimitHitSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    totalHits: {
      type: Number,
      default: 0,
      min: 0
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expireAfterSeconds: 0 }
    }
  },
  { timestamps: false }
);

module.exports =
  mongoose.models.RateLimitHit || mongoose.model('RateLimitHit', rateLimitHitSchema);
