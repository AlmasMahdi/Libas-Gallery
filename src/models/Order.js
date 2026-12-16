'use strict';

const mongoose = require('mongoose');

const orderItemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    slug: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    shortTitle: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true },
    quality: { type: String, default: '', trim: true },
    cut: { type: String, required: true, trim: true },
    color: { type: String, required: true, trim: true },
    qty: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true, min: 0 },
    image: { type: String, default: '' }
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, unique: true, trim: true },
    invoiceNumber: { type: String, required: true, unique: true, trim: true },
    dateLabel: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ['pending', 'dispatched', 'delivered', 'cancelled'],
      default: 'pending'
    },
    statusLabel: { type: String, default: 'Preparing for Dispatch', trim: true },
    paymentMethod: {
      type: String,
      enum: ['Cash on Delivery', 'JazzCash', 'Easypaisa', 'Bank Transfer', 'Visa / Mastercard'],
      default: 'Cash on Delivery'
    },
    paymentStatus: {
      type: String,
      enum: ['cod_pending', 'awaiting_verification', 'paid'],
      default: 'cod_pending'
    },
    paymentReference: { type: String, default: '', trim: true, maxlength: 80 },
    courier: { type: String, default: 'TCS Express Courier', trim: true, maxlength: 80 },
    trackingNumber: { type: String, default: '', trim: true, maxlength: 80 },
    estimatedDelivery: { type: String, default: '2–4 Working Days', trim: true, maxlength: 80 },
    stockReserved: { type: Boolean, default: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    sessionSid: { type: String, default: '' },
    customerEmail: { type: String, default: '', trim: true, lowercase: true },
    customerName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, required: true, trim: true, maxlength: 32 },
    address: { type: String, required: true, trim: true, maxlength: 300 },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    note: { type: String, default: '', trim: true, maxlength: 300 },
    items: { type: [orderItemSchema], required: true },
    subtotal: { type: Number, required: true, min: 0 },
    delivery: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    promoCode: { type: String, default: '', trim: true },
    total: { type: Number, required: true, min: 0 },
    trackingStep: { type: Number, default: 1, min: 0, max: 3 }
  },
  { timestamps: true }
);

orderSchema.set('toJSON', {
  transform: (_, ret) => {
    ret.id = ret.orderNumber;
    ret.invoiceId = ret.invoiceNumber;
    ret.date = ret.dateLabel;
    ret.payment = ret.paymentMethod;
    delete ret.__v;
    return ret;
  }
});

module.exports = mongoose.models.Order || mongoose.model('Order', orderSchema);
