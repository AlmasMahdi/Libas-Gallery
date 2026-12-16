'use strict';

const mongoose = require('mongoose');

const storeSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    brandName: { type: String, default: 'Libas Gallery', trim: true },
    freeDeliveryThreshold: { type: Number, default: 10000, min: 0 },
    flatDeliveryFee: { type: Number, default: 250, min: 0 },
    supportPhone: { type: String, default: '', trim: true, maxlength: 32 },
    whatsappNumber: { type: String, default: '', trim: true, maxlength: 32 },
    supportCity: { type: String, default: 'Pakistan', trim: true, maxlength: 100 },
    defaultCourier: { type: String, default: 'TCS Express Courier', trim: true, maxlength: 80 },
    estimatedDelivery: { type: String, default: '2–4 Working Days', trim: true, maxlength: 80 },
    paymentSettings: {
      customized: { type: Boolean, default: false },
      codEnabled: { type: Boolean, default: true },
      jazzcashEnabled: { type: Boolean, default: true },
      jazzcashTitle: { type: String, default: '', trim: true, maxlength: 80 },
      jazzcashNumber: { type: String, default: '', trim: true, maxlength: 40 },
      easypaisaEnabled: { type: Boolean, default: true },
      easypaisaTitle: { type: String, default: '', trim: true, maxlength: 80 },
      easypaisaNumber: { type: String, default: '', trim: true, maxlength: 40 },
      bankEnabled: { type: Boolean, default: true },
      bankName: { type: String, default: '', trim: true, maxlength: 80 },
      bankAccountTitle: { type: String, default: '', trim: true, maxlength: 80 },
      bankAccountNumber: { type: String, default: '', trim: true, maxlength: 60 },
      bankIban: { type: String, default: '', trim: true, maxlength: 60 },
      paymentInstructions: { type: String, default: '', trim: true, maxlength: 400 }
    }
  },
  { timestamps: true }
);

module.exports = mongoose.models.StoreSettings || mongoose.model('StoreSettings', storeSettingsSchema);
