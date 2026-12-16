'use strict';

const Product = require('../models/Product');
const PromoCode = require('../models/PromoCode');
const StoreSettings = require('../models/StoreSettings');

async function getStoreSettings() {
  const existing = await StoreSettings.findOne({ key: 'default' });
  if (existing) return existing;
  try {
    return await StoreSettings.findOneAndUpdate(
      { key: 'default' },
      {
        $setOnInsert: {
          key: 'default',
          brandName: 'Libas Gallery',
          freeDeliveryThreshold: 10000,
          flatDeliveryFee: 250,
          supportPhone: '',
          whatsappNumber: '',
          supportCity: 'Pakistan',
          defaultCourier: 'TCS Express Courier',
          estimatedDelivery: '2–4 Working Days'
        }
      },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (err) {
    if (err && err.code === 11000) {
      return StoreSettings.findOne({ key: 'default' });
    }
    throw err;
  }
}

function parseEnvBool(val, defaultVal) {
  if (val === undefined || val === null || String(val).trim() === '') return defaultVal;
  return String(val).trim().toLowerCase() !== 'false';
}

function resolvePaymentSettings(settingsDoc, envOverride) {
  const env = envOverride || process.env;
  const saved = (settingsDoc && settingsDoc.paymentSettings) || {};
  const useSaved = Boolean(saved.customized);

  const pickStr = (savedVal, envKey, maxLen) => {
    const fromDb = String(savedVal || '').trim();
    const fromEnv = String(env[envKey] || '').trim();
    return (useSaved ? fromDb : fromEnv).slice(0, maxLen || 120);
  };

  const codEnabled = useSaved
    ? saved.codEnabled !== false
    : parseEnvBool(env.PAYMENT_COD_ENABLED, true);
  const jazzcashEnabled = useSaved
    ? saved.jazzcashEnabled !== false
    : parseEnvBool(env.PAYMENT_JAZZCASH_ENABLED, true);
  const easypaisaEnabled = useSaved
    ? saved.easypaisaEnabled !== false
    : parseEnvBool(env.PAYMENT_EASYPAISA_ENABLED, true);
  const bankEnabled = useSaved
    ? saved.bankEnabled !== false
    : parseEnvBool(env.PAYMENT_BANK_ENABLED, true);

  const hasEnvDefaults = Boolean(
    env.PAYMENT_JAZZCASH_NUMBER ||
    env.PAYMENT_EASYPAISA_NUMBER ||
    env.PAYMENT_BANK_ACCOUNT ||
    env.PAYMENT_BANK_IBAN ||
    env.PAYMENT_INSTRUCTIONS ||
    env.PAYMENT_COD_ENABLED !== undefined ||
    env.PAYMENT_JAZZCASH_ENABLED !== undefined ||
    env.PAYMENT_EASYPAISA_ENABLED !== undefined ||
    env.PAYMENT_BANK_ENABLED !== undefined
  );

  return {
    source: useSaved ? 'admin' : (hasEnvDefaults ? 'env' : 'default'),
    codEnabled,
    jazzcashEnabled,
    jazzcashTitle: pickStr(saved.jazzcashTitle, 'PAYMENT_JAZZCASH_TITLE', 80),
    jazzcashNumber: pickStr(saved.jazzcashNumber, 'PAYMENT_JAZZCASH_NUMBER', 40),
    easypaisaEnabled,
    easypaisaTitle: pickStr(saved.easypaisaTitle, 'PAYMENT_EASYPAISA_TITLE', 80),
    easypaisaNumber: pickStr(saved.easypaisaNumber, 'PAYMENT_EASYPAISA_NUMBER', 40),
    bankEnabled,
    bankName: pickStr(saved.bankName, 'PAYMENT_BANK_NAME', 80),
    bankAccountTitle: pickStr(saved.bankAccountTitle, 'PAYMENT_BANK_TITLE', 80),
    bankAccountNumber: pickStr(saved.bankAccountNumber, 'PAYMENT_BANK_ACCOUNT', 60),
    bankIban: pickStr(saved.bankIban, 'PAYMENT_BANK_IBAN', 60),
    paymentInstructions: pickStr(saved.paymentInstructions, 'PAYMENT_INSTRUCTIONS', 400)
  };
}

function buildPublicPaymentOptions(resolved) {
  return {
    codEnabled: resolved.codEnabled,
    jazzcash: {
      enabled: resolved.jazzcashEnabled,
      title: resolved.jazzcashEnabled ? resolved.jazzcashTitle : '',
      number: resolved.jazzcashEnabled ? resolved.jazzcashNumber : ''
    },
    easypaisa: {
      enabled: resolved.easypaisaEnabled,
      title: resolved.easypaisaEnabled ? resolved.easypaisaTitle : '',
      number: resolved.easypaisaEnabled ? resolved.easypaisaNumber : ''
    },
    bankTransfer: {
      enabled: resolved.bankEnabled,
      bankName: resolved.bankEnabled ? resolved.bankName : '',
      accountTitle: resolved.bankEnabled ? resolved.bankAccountTitle : '',
      accountNumber: resolved.bankEnabled ? resolved.bankAccountNumber : '',
      iban: resolved.bankEnabled ? resolved.bankIban : ''
    },
    instructions: resolved.paymentInstructions || ''
  };
}

function isPromoUsable(promo, subtotal) {
  if (!promo || !promo.active) return false;
  if (promo.expiresAt && new Date(promo.expiresAt).getTime() < Date.now()) return false;
  if (Number(promo.maxUses) > 0 && Number(promo.usageCount || 0) >= Number(promo.maxUses)) return false;
  if (subtotal !== undefined && subtotal < (Number(promo.minSubtotal) || 0)) return false;
  return true;
}

function getUnitPriceForCut(product, cut) {
  const basePrice = Math.max(1, Number(product && product.price) || 0);
  const adj = product && product.cutPriceAdjustments;
  if (!adj || !cut) return basePrice;
  let delta = 0;
  if (Array.isArray(adj)) {
    const found = adj.find((entry) => entry && entry.cut === cut);
    delta = Number(found && found.adjustment) || 0;
  } else if (adj instanceof Map) {
    delta = Number(adj.get(cut)) || 0;
  } else if (typeof adj === 'object') {
    delta = Number(adj[cut]) || 0;
  }
  return Math.max(1, Math.round(basePrice + delta));
}

async function computeCartSummary(sessionDoc) {
  const settings = await getStoreSettings();
  const items = Array.isArray(sessionDoc.cart) ? sessionDoc.cart : [];

  const slugs = [...new Set(items.map((i) => i.slug))];
  const products = slugs.length
    ? await Product.find({ slug: { $in: slugs }, status: 'published' })
    : [];
  const bySlug = new Map(products.map((p) => [p.slug, p]));

  const verifiedItems = [];
  let dirty = false;

  for (const item of items) {
    const product = bySlug.get(item.slug);
    if (!product) {
      dirty = true;
      continue;
    }
    const shade = product.colors.find((c) => c.name === item.color);
    if (!shade || shade.stock <= 0) {
      dirty = true;
      continue;
    }
    const unitPrice = getUnitPriceForCut(product, item.cut);
    const clampedQty = Math.min(item.qty, shade.stock, 20);
    if (clampedQty !== item.qty || item.price !== unitPrice) {
      dirty = true;
    }
    verifiedItems.push({
      productId: product._id,
      slug: product.slug,
      title: product.title + ' — ' + product.subtitle,
      shortTitle: product.title,
      category: product.category,
      quality: product.quality,
      price: unitPrice,
      color: shade.name,
      cut: item.cut,
      qty: clampedQty,
      image: (product.images && product.images[0]) || ''
    });
  }

  if (dirty) {
    sessionDoc.cart = verifiedItems;
    await sessionDoc.save();
  }

  const subtotal = verifiedItems.reduce((sum, item) => sum + item.price * item.qty, 0);
  const threshold = Number(settings.freeDeliveryThreshold) || 0;
  const flatFee = Number(settings.flatDeliveryFee) || 0;
  const delivery = subtotal > 0 && (threshold <= 0 || subtotal < threshold) ? flatFee : 0;

  let promoCode = '';
  let discount = 0;

  if (sessionDoc.promoCode && subtotal > 0) {
    const promo = await PromoCode.findOne({ code: sessionDoc.promoCode.toUpperCase(), active: true });
    if (isPromoUsable(promo, subtotal)) {
      promoCode = promo.code;
      discount = Math.round((subtotal * promo.discountPercent) / 100);
    } else if (sessionDoc.promoCode) {
      sessionDoc.promoCode = '';
      await sessionDoc.save();
    }
  }

  const total = Math.max(0, subtotal + delivery - discount);
  const count = verifiedItems.reduce((sum, item) => sum + item.qty, 0);

  return {
    items: verifiedItems,
    subtotal,
    delivery,
    discount,
    promoCode,
    total,
    count,
    freeDeliveryThreshold: threshold,
    flatDeliveryFee: flatFee,
    note: sessionDoc.note || ''
  };
}

module.exports = {
  getStoreSettings,
  resolvePaymentSettings,
  buildPublicPaymentOptions,
  isPromoUsable,
  getUnitPriceForCut,
  computeCartSummary
};
