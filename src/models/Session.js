'use strict';

const mongoose = require('mongoose');

const cartItemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    slug: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    shortTitle: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true },
    quality: { type: String, default: '', trim: true },
    price: { type: Number, required: true, min: 0 },
    color: { type: String, required: true, trim: true },
    cut: { type: String, required: true, trim: true },
    qty: { type: Number, required: true, min: 1, max: 20 },
    image: { type: String, default: '' }
  },
  { _id: false }
);

const sessionSchema = new mongoose.Schema(
  {
    sid: { type: String, required: true, unique: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cart: { type: [cartItemSchema], default: [] },
    promoCode: { type: String, default: '', trim: true, uppercase: true },
    note: { type: String, default: '', trim: true, maxlength: 300 },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      index: { expireAfterSeconds: 0 }
    }
  },
  { timestamps: true }
);

module.exports = mongoose.models.Session || mongoose.model('Session', sessionSchema);
