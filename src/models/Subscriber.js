'use strict';

const mongoose = require('mongoose');

const subscriberSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 160
    }
  },
  { timestamps: true }
);

module.exports = mongoose.models.Subscriber || mongoose.model('Subscriber', subscriberSchema);
