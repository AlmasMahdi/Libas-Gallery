'use strict';

const mongoose = require('mongoose');

const promoCodeSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      maxlength: 30
    },
    discountPercent: {
      type: Number,
      required: true,
      min: 1,
      max: 90
    },
    minSubtotal: {
      type: Number,
      default: 0,
      min: 0
    },
    active: {
      type: Boolean,
      default: true
    },
    usageCount: {
      type: Number,
      default: 0,
      min: 0
    },
    maxUses: {
      type: Number,
      default: 0,
      min: 0
    },
    expiresAt: {
      type: Date,
      default: null
    },
    isNewsletterWelcome: {
      type: Boolean,
      default: false
    }
  },
  { timestamps: true }
);

module.exports = mongoose.models.PromoCode || mongoose.model('PromoCode', promoCodeSchema);
