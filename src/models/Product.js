'use strict';

const mongoose = require('mongoose');

const colorShadeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    hex: { type: String, default: '#181715', trim: true, maxlength: 16 },
    sku: { type: String, default: '', trim: true, maxlength: 40 },
    stock: { type: Number, default: 0, min: 0 }
  },
  { _id: false }
);

const cutAdjustmentSchema = new mongoose.Schema(
  {
    cut: { type: String, required: true, trim: true, maxlength: 40 },
    adjustment: { type: Number, required: true, min: -5000, max: 50000 }
  },
  { _id: false }
);

const productSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 100
    },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    subtitle: { type: String, required: true, trim: true, maxlength: 160 },
    category: {
      type: String,
      required: true,
      enum: ['wash-wear', 'winter', 'cotton', 'boski']
    },
    categoryLabel: { type: String, required: true, trim: true },
    quality: {
      type: String,
      default: 'Premium Quality',
      enum: ['Premium Quality', 'Signature Quality', 'Value Quality']
    },
    badge: { type: String, default: '', trim: true, maxlength: 40 },
    badgeStyle: { type: String, default: 'primary', enum: ['primary', 'secondary'] },
    price: { type: Number, required: true, min: 1 },
    shortNote: { type: String, default: '', trim: true, maxlength: 120 },
    description: { type: String, default: '', trim: true, maxlength: 2000 },
    cuts: {
      type: [String],
      default: ['4.0 Metres', '4.5 Metres']
    },
    defaultCut: { type: String, default: '4.5 Metres', trim: true },
    cutPriceAdjustments: {
      type: [cutAdjustmentSchema],
      default: []
    },
    widthInches: { type: String, default: '56 inches', trim: true, maxlength: 40 },
    weightGsm: { type: String, default: '', trim: true, maxlength: 40 },
    packaging: { type: String, default: 'Libas Gallery presentation box', trim: true, maxlength: 160 },
    tailorNotes: { type: [String], default: [] },
    care: { type: [String], default: [] },
    colors: {
      type: [colorShadeSchema],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length > 0,
        message: 'At least one shade is required.'
      }
    },
    images: { type: [String], default: [] },
    isNewArrival: { type: Boolean, default: true },
    isBestSeller: { type: Boolean, default: false },
    isCuratorPick: { type: Boolean, default: false },
    isFeaturedSpotlight: { type: Boolean, default: false },
    status: { type: String, enum: ['published', 'draft'], default: 'published' }
  },
  { timestamps: true }
);

productSchema.virtual('totalStock').get(function () {
  return (this.colors || []).reduce((sum, c) => sum + (Number(c.stock) || 0), 0);
});

productSchema.set('toJSON', {
  virtuals: true,
  transform: (_, ret) => {
    ret.id = ret.slug;
    if (Array.isArray(ret.cutPriceAdjustments)) {
      const mapped = {};
      for (const entry of ret.cutPriceAdjustments) {
        if (entry && entry.cut) {
          mapped[entry.cut] = Number(entry.adjustment) || 0;
        }
      }
      ret.cutPriceAdjustments = mapped;
    } else if (ret.cutPriceAdjustments instanceof Map) {
      ret.cutPriceAdjustments = Object.fromEntries(ret.cutPriceAdjustments);
    } else if (!ret.cutPriceAdjustments) {
      ret.cutPriceAdjustments = {};
    }
    delete ret.__v;
    return ret;
  }
});

productSchema.index({ status: 1, category: 1, price: 1, createdAt: -1 });
productSchema.index(
  { title: 'text', subtitle: 'text', categoryLabel: 'text', quality: 'text', description: 'text' },
  { name: 'product_search_text' }
);

module.exports = mongoose.models.Product || mongoose.model('Product', productSchema);
