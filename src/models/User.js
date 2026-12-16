'use strict';

const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 160
    },
    phone: {
      type: String,
      default: '',
      trim: true,
      maxlength: 32
    },
    address: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300
    },
    city: {
      type: String,
      default: '',
      trim: true,
      maxlength: 100
    },
    role: {
      type: String,
      enum: ['customer', 'admin'],
      default: 'customer'
    },
    passwordHash: {
      type: String,
      required: true,
      select: false
    }
  },
  { timestamps: true }
);

userSchema.methods.toPublic = function () {
  return {
    id: String(this._id),
    name: this.name,
    email: this.email,
    phone: this.phone,
    address: this.address,
    city: this.city,
    role: this.role,
    createdAt: this.createdAt
  };
};

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
