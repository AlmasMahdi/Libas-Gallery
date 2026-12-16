'use strict';

const crypto = require('crypto');
const express = require('express');
const Product = require('../models/Product');
const Order = require('../models/Order');
const User = require('../models/User');
const Session = require('../models/Session');
const PromoCode = require('../models/PromoCode');
const Subscriber = require('../models/Subscriber');
const PasswordResetToken = require('../models/PasswordResetToken');
const { POLICY_CONTENT } = require('../policies');
const {
  hashPassword,
  verifyPassword,
  generateResetToken,
  hashResetToken
} = require('../utils/crypto');
const {
  computeCartSummary,
  getStoreSettings,
  resolvePaymentSettings,
  buildPublicPaymentOptions,
  getUnitPriceForCut
} = require('../services/cartService');
const { sendPasswordResetEmail, sendOrderConfirmationEmail } = require('../services/emailService');
const {
  runWithOptionalTransaction,
  reserveOrderItems,
  restoreOrderItems
} = require('../services/inventoryService');
const { requireAuth } = require('../middleware/security');

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePhone10(phone) {
  const digits = String(phone || '').replace(/\D+/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

function maskStreetAddress(address) {
  const parts = String(address || '').trim().split(/\s+/);
  if (parts.length <= 1) return '***';
  return parts[0] + ' ' + parts.slice(1).map((p) => (p.length <= 2 ? '**' : p.slice(0, 2) + '***')).join(' ');
}

function formatDateLabel(date) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return String(date.getDate()).padStart(2, '0') + ' ' + months[date.getMonth()] + ' ' + date.getFullYear();
}

function canAccessOrder(order, req) {
  const isAdmin = req.user && req.user.role === 'admin';
  const isOwner =
    req.user &&
    ((order.userId && String(order.userId) === String(req.user._id)) ||
      (order.customerEmail && order.customerEmail === req.user.email));
  const isSameSession = order.sessionSid && order.sessionSid === req.sid;
  return Boolean(isAdmin || isOwner || isSameSession);
}

function createApiRouter(options) {
  const opts = options || {};
  const authLimiter = opts.authLimiter || ((req, res, next) => next());
  const onPasswordResetToken =
    typeof opts.onPasswordResetToken === 'function' ? opts.onPasswordResetToken : null;
  const onOrderEmail =
    typeof opts.onOrderEmail === 'function' ? opts.onOrderEmail : null;
  const paymentEnv = opts.paymentEnv;
  const router = express.Router();

  router.get('/health', (req, res) => {
    res.json({ status: 'ok', brand: 'Libas Gallery', timestamp: new Date().toISOString() });
  });

  router.get('/bootstrap', async (req, res, next) => {
    try {
      const [products, cart, settings] = await Promise.all([
        Product.find({ status: 'published' }).sort({ createdAt: -1 }),
        computeCartSummary(req.session),
        getStoreSettings()
      ]);

      res.json({
        products,
        cart,
        user: req.user ? req.user.toPublic() : null,
        policies: POLICY_CONTENT,
        settings: {
          brandName: settings.brandName,
          freeDeliveryThreshold: settings.freeDeliveryThreshold,
          flatDeliveryFee: settings.flatDeliveryFee,
          supportPhone: settings.supportPhone || '',
          whatsappNumber: settings.whatsappNumber || '',
          supportCity: settings.supportCity || 'Pakistan',
          defaultCourier: settings.defaultCourier || 'TCS Express Courier',
          estimatedDelivery: settings.estimatedDelivery || '2–4 Working Days',
          paymentAccounts: buildPublicPaymentOptions(resolvePaymentSettings(settings, paymentEnv))
        }
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/products', async (req, res, next) => {
    try {
      const category = String(req.query.category || 'all').trim().toLowerCase();
      const q = String(req.query.q || '').trim();
      const sort = String(req.query.sort || 'featured').trim().toLowerCase();
      const inStockOnly = req.query.inStock === '1' || req.query.inStock === 'true';

      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const rawLimit = String(req.query.limit || '24').toLowerCase();
      const limit = rawLimit === 'all' ? 100 : Math.max(1, Math.min(100, parseInt(rawLimit, 10) || 24));
      const skip = (page - 1) * limit;

      const filter = { status: 'published' };
      if (category && category !== 'all') {
        filter.category = category;
      }
      if (inStockOnly) {
        filter['colors.stock'] = { $gt: 0 };
      }
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        filter.$or = [
          { title: rx },
          { subtitle: rx },
          { categoryLabel: rx },
          { quality: rx },
          { description: rx },
          { 'colors.name': rx },
          { 'colors.sku': rx }
        ];
      }

      let sortObj = { createdAt: -1 };
      if (sort === 'price-asc') sortObj = { price: 1 };
      else if (sort === 'price-desc') sortObj = { price: -1 };
      else if (sort === 'name-asc') sortObj = { title: 1 };

      const [products, total, categoryAgg] = await Promise.all([
        Product.find(filter).sort(sortObj).skip(skip).limit(limit),
        Product.countDocuments(filter),
        Product.aggregate([
          { $match: { status: 'published' } },
          { $group: { _id: '$category', count: { $sum: 1 } } }
        ])
      ]);

      const counts = { all: 0, 'wash-wear': 0, winter: 0, cotton: 0, boski: 0 };
      for (const row of categoryAgg) {
        counts[row._id] = row.count;
        counts.all += row.count;
      }

      res.json({
        products,
        total,
        page,
        limit,
        pages: Math.max(1, Math.ceil(total / limit)),
        counts
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/products/:slug', async (req, res, next) => {
    try {
      const slug = String(req.params.slug || '').trim().toLowerCase();
      const product = await Product.findOne({ slug, status: 'published' });
      if (!product) {
        return res.status(404).json({ error: 'Fabric article not found.' });
      }
      const related = await Product.find({ status: 'published', _id: { $ne: product._id } })
        .sort({ createdAt: -1 })
        .limit(4);
      res.json({ product, related });
    } catch (err) {
      next(err);
    }
  });

  router.get('/policies/:topic', (req, res) => {
    const topic = String(req.params.topic || '').toLowerCase();
    const content = POLICY_CONTENT[topic];
    if (!content) {
      return res.status(404).json({ error: 'Policy topic not found.' });
    }
    res.json({ policy: content });
  });

  // Shopping Bag routes
  router.get('/cart', async (req, res, next) => {
    try {
      const cart = await computeCartSummary(req.session);
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  router.post('/cart/items', async (req, res, next) => {
    try {
      const body = req.body || {};
      const slug = String(body.id || body.slug || '').trim().toLowerCase();
      const product = await Product.findOne({ slug, status: 'published' });
      if (!product) {
        return res.status(404).json({ error: 'Fabric article not found.' });
      }

      const requestedColor = String(body.color || '').trim();
      const shade =
        product.colors.find((c) => c.name.toLowerCase() === requestedColor.toLowerCase()) ||
        product.colors.find((c) => c.stock > 0);

      if (!shade || shade.stock <= 0) {
        return res.status(409).json({ error: 'Selected shade is currently out of stock.' });
      }

      const requestedCut = String(body.cut || '').trim();
      const cut =
        product.cuts.find((c) => c.toLowerCase() === requestedCut.toLowerCase()) ||
        product.defaultCut ||
        product.cuts[0] ||
        '4.5 Metres';

      const qty = Math.max(1, Math.min(20, parseInt(body.qty, 10) || 1));

      const existing = req.session.cart.find(
        (item) => item.slug === product.slug && item.color === shade.name && item.cut === cut
      );
      const desiredQty = existing ? existing.qty + qty : qty;
      if (desiredQty > shade.stock) {
        return res.status(409).json({
          error: 'Only ' + shade.stock + ' available in ' + shade.name + '.'
        });
      }

      const unitPrice = getUnitPriceForCut(product, cut);

      if (existing) {
        existing.qty = Math.min(20, desiredQty);
        existing.price = unitPrice;
      } else {
        req.session.cart.push({
          productId: product._id,
          slug: product.slug,
          title: product.title + ' — ' + product.subtitle,
          shortTitle: product.title,
          category: product.category,
          quality: product.quality,
          price: unitPrice,
          color: shade.name,
          cut,
          qty,
          image: (product.images && product.images[0]) || ''
        });
      }

      await req.session.save();
      const cart = await computeCartSummary(req.session);
      res.status(201).json({
        added: { title: product.title, color: shade.name, cut, price: unitPrice, qty },
        cart
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/cart/items/:index', async (req, res, next) => {
    try {
      const idx = parseInt(req.params.index, 10);
      if (Number.isNaN(idx) || idx < 0 || idx >= req.session.cart.length) {
        return res.status(404).json({ error: 'Cart item not found.' });
      }

      const item = req.session.cart[idx];
      const body = req.body || {};
      const nextQty =
        body.qty !== undefined
          ? parseInt(body.qty, 10)
          : item.qty + (parseInt(body.delta, 10) || 0);

      if (Number.isNaN(nextQty) || nextQty <= 0) {
        req.session.cart.splice(idx, 1);
      } else {
        const product = await Product.findOne({ slug: item.slug, status: 'published' });
        const shade = product && product.colors.find((c) => c.name === item.color);
        if (!product || !shade || shade.stock <= 0) {
          req.session.cart.splice(idx, 1);
        } else if (nextQty > shade.stock) {
          return res.status(409).json({
            error: 'Only ' + shade.stock + ' available in ' + shade.name + '.'
          });
        } else {
          item.qty = Math.min(20, nextQty);
        }
      }

      await req.session.save();
      const cart = await computeCartSummary(req.session);
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart/items/:index', async (req, res, next) => {
    try {
      const idx = parseInt(req.params.index, 10);
      if (Number.isNaN(idx) || idx < 0 || idx >= req.session.cart.length) {
        return res.status(404).json({ error: 'Cart item not found.' });
      }
      req.session.cart.splice(idx, 1);
      await req.session.save();
      const cart = await computeCartSummary(req.session);
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  router.post('/cart/promo', async (req, res, next) => {
    try {
      const code = String((req.body && req.body.code) || '').trim().toUpperCase();
      if (!code) {
        return res.status(400).json({ error: 'Please enter a promo code.' });
      }
      const promo = await PromoCode.findOne({ code, active: true });
      if (!promo) {
        return res.status(400).json({ error: 'Promo code is invalid or paused.' });
      }
      if (promo.expiresAt && new Date(promo.expiresAt).getTime() < Date.now()) {
        return res.status(400).json({ error: 'This promo code has expired.' });
      }
      if (Number(promo.maxUses) > 0 && Number(promo.usageCount || 0) >= Number(promo.maxUses)) {
        return res.status(400).json({ error: 'This promo code has reached its usage limit.' });
      }

      const currentSummary = await computeCartSummary(req.session);
      if (currentSummary.subtotal < (Number(promo.minSubtotal) || 0)) {
        return res.status(400).json({
          error: 'Minimum order of PKR ' + promo.minSubtotal.toLocaleString('en-US') + ' required for ' + promo.code + '.'
        });
      }
      req.session.promoCode = promo.code;
      await req.session.save();
      const cart = await computeCartSummary(req.session);
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart/promo', async (req, res, next) => {
    try {
      req.session.promoCode = '';
      await req.session.save();
      const cart = await computeCartSummary(req.session);
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  router.put('/cart/note', async (req, res, next) => {
    try {
      req.session.note = String((req.body && req.body.note) || '').slice(0, 300);
      await req.session.save();
      const cart = await computeCartSummary(req.session);
      res.json({ cart });
    } catch (err) {
      next(err);
    }
  });

  // Order & Checkout routes (strict authorization & atomic stock reservation)
  router.get('/orders', requireAuth, async (req, res, next) => {
    try {
      const status = String(req.query.status || 'all').toLowerCase();
      const baseQuery = {
        $or: [{ userId: req.user._id }, { customerEmail: req.user.email }]
      };
      const allOrders = await Order.find(baseQuery).sort({ createdAt: -1 });
      const orders = status === 'all' ? allOrders : allOrders.filter((o) => o.status === status);
      const counts = {
        all: allOrders.length,
        pending: allOrders.filter((o) => o.status === 'pending' || o.status === 'dispatched').length,
        dispatched: allOrders.filter((o) => o.status === 'dispatched').length,
        delivered: allOrders.filter((o) => o.status === 'delivered').length,
        cancelled: allOrders.filter((o) => o.status === 'cancelled').length
      };
      res.json({ orders, counts });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/lookup', authLimiter, async (req, res, next) => {
    try {
      const orderNumber = String((req.body && req.body.orderNumber) || '')
        .trim()
        .replace(/^#/, '')
        .toUpperCase();
      const phone10 = normalizePhone10(req.body && req.body.phone);
      if (!orderNumber || !phone10) {
        return res.status(400).json({ error: 'Enter your Order ID and complete 10-digit phone number.' });
      }
      const order = await Order.findOne({ orderNumber });
      if (!order || normalizePhone10(order.phone) !== phone10) {
        return res.status(404).json({ error: 'No matching order found for that Order ID and phone number.' });
      }
      if (canAccessOrder(order, req)) {
        return res.json({ order });
      }
      const safeOrder = order.toJSON();
      safeOrder.address = maskStreetAddress(safeOrder.address);
      delete safeOrder.customerEmail;
      delete safeOrder.sessionSid;
      delete safeOrder.userId;
      res.json({ order: safeOrder });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id', async (req, res, next) => {
    try {
      const cleanId = String(req.params.id || '').replace(/^#/, '').toUpperCase();
      const order = await Order.findOne({ orderNumber: cleanId });
      if (!order) {
        return res.status(404).json({ error: 'Order not found.' });
      }
      if (!canAccessOrder(order, req)) {
        return res.status(403).json({ error: 'You are not authorized to view this order invoice.' });
      }
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders', async (req, res, next) => {
    try {
      const summary = await computeCartSummary(req.session);
      if (!summary.items || summary.items.length === 0) {
        return res.status(400).json({ error: 'Your shopping bag is empty.' });
      }

      const body = req.body || {};
      const name = String(body.name || '').trim();
      const phone = String(body.phone || '').trim();
      const address = String(body.address || '').trim();
      const city = String(body.city || '').trim();
      const settings = await getStoreSettings();
      const resolvedPay = resolvePaymentSettings(settings, paymentEnv);
      const enabledPayments = [];
      if (resolvedPay.codEnabled) enabledPayments.push('Cash on Delivery');
      if (resolvedPay.jazzcashEnabled) enabledPayments.push('JazzCash');
      if (resolvedPay.easypaisaEnabled) enabledPayments.push('Easypaisa');
      if (resolvedPay.bankEnabled) enabledPayments.push('Bank Transfer');

      const requestedPay = body.payment !== undefined ? String(body.payment || '').trim() : '';
      if (requestedPay && !enabledPayments.includes(requestedPay)) {
        return res.status(400).json({ error: 'Selected payment method is not currently available.' });
      }
      const paymentMethod = requestedPay || enabledPayments[0] || 'Cash on Delivery';
      const paymentReference = String(body.paymentReference || '').trim().slice(0, 80);
      const paymentStatus = paymentMethod === 'Cash on Delivery' ? 'cod_pending' : 'awaiting_verification';
      const note = String(body.note || req.session.note || '').trim().slice(0, 300);

      if (!name || phone.replace(/\D+/g, '').length < 10 || !address || !city) {
        return res.status(400).json({
          error: 'Please enter your full name, valid 10-digit phone number, street address, and city.'
        });
      }
      if (paymentMethod !== 'Cash on Delivery' && paymentReference.length < 4) {
        return res.status(400).json({
          error: 'Please provide your Transaction Reference / TID for ' + paymentMethod + '.'
        });
      }
      let digits;
      let orderNumber;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        digits = crypto.randomInt(1000, 9999);
        orderNumber = 'LG-' + new Date().getFullYear() + '-' + digits;
        const exists = await Order.exists({ orderNumber });
        if (!exists) break;
      }
      const invoiceNumber = 'INV-LG-' + digits;

      const createdOrder = await runWithOptionalTransaction(async (dbSession) => {
        await reserveOrderItems(summary.items, dbSession);

        if (summary.promoCode) {
          const promoOpts = dbSession ? { session: dbSession } : undefined;
          const now = new Date();
          const promoUpdate = await PromoCode.updateOne(
            {
              code: summary.promoCode,
              active: true,
              $and: [
                { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
                {
                  $or: [
                    { maxUses: 0 },
                    { maxUses: { $exists: false } },
                    { $expr: { $lt: ['$usageCount', '$maxUses'] } }
                  ]
                }
              ]
            },
            { $inc: { usageCount: 1 } },
            promoOpts
          );
          if (promoUpdate.modifiedCount === 0) {
            if (!dbSession) {
              await restoreOrderItems(summary.items, null);
            }
            throw Object.assign(
              new Error('Promo code is expired or has reached its redemption limit.'),
              { statusCode: 409 }
            );
          }
        }

        const createOpts = dbSession ? { session: dbSession } : undefined;
        const docs = await Order.create(
          [
            {
              orderNumber,
              invoiceNumber,
              dateLabel: formatDateLabel(new Date()),
              status: 'pending',
              statusLabel: 'Preparing for Dispatch',
              paymentMethod,
              paymentStatus,
              paymentReference,
              courier: settings.defaultCourier || 'TCS Express Courier',
              trackingNumber: '',
              estimatedDelivery: settings.estimatedDelivery || '2–4 Working Days',
              stockReserved: true,
              userId: req.user ? req.user._id : null,
              sessionSid: req.sid,
              customerEmail: req.user ? req.user.email : String(body.email || '').trim().toLowerCase(),
              customerName: name,
              phone,
              address,
              city: city.indexOf('Pakistan') !== -1 ? city : city + ' · Pakistan',
              note: note || 'Packed in Libas Gallery presentation boxes',
              items: summary.items,
              subtotal: summary.subtotal,
              delivery: summary.delivery,
              discount: summary.discount,
              promoCode: summary.promoCode,
              total: summary.total,
              trackingStep: 1
            }
          ],
          createOpts
        );
        return Array.isArray(docs) ? docs[0] : docs;
      });

      req.session.cart = [];
      req.session.promoCode = '';
      req.session.note = '';
      await req.session.save();

      if (createdOrder.customerEmail) {
        sendOrderConfirmationEmail({ to: createdOrder.customerEmail, order: createdOrder }).catch(() => {});
        if (onOrderEmail) {
          onOrderEmail({ to: createdOrder.customerEmail, orderNumber: createdOrder.orderNumber });
        }
      }

      res.status(201).json({ order: createdOrder });
    } catch (err) {
      if (err && err.statusCode) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      next(err);
    }
  });

  router.post('/orders/:id/cancel', async (req, res, next) => {
    try {
      const cleanId = String(req.params.id || '').replace(/^#/, '').toUpperCase();
      const order = await Order.findOne({ orderNumber: cleanId });
      if (!order) {
        return res.status(404).json({ error: 'Order not found.' });
      }
      if (!canAccessOrder(order, req)) {
        return res.status(403).json({ error: 'Not authorized to cancel this order.' });
      }
      if (order.status !== 'pending') {
        return res.status(409).json({ error: 'Only pending orders can be cancelled.' });
      }

      const updatedOrder = await runWithOptionalTransaction(async (dbSession) => {
        if (order.stockReserved !== false) {
          await restoreOrderItems(order.items, dbSession);
        }
        order.status = 'cancelled';
        order.statusLabel = 'Cancelled';
        order.trackingStep = 0;
        order.stockReserved = false;
        await order.save({ session: dbSession || undefined });
        return order;
      });

      res.json({ order: updatedOrder });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/reorder', async (req, res, next) => {
    try {
      const cleanId = String(req.params.id || '').replace(/^#/, '').toUpperCase();
      const order = await Order.findOne({ orderNumber: cleanId });
      if (!order) {
        return res.status(404).json({ error: 'Order not found.' });
      }
      if (!canAccessOrder(order, req)) {
        return res.status(403).json({ error: 'Not authorized to reorder this order.' });
      }

      let addedCount = 0;
      for (const item of order.items) {
        const product = await Product.findOne({ slug: item.slug, status: 'published' });
        if (!product) continue;
        const shade = product.colors.find((c) => c.name === item.color && c.stock > 0);
        if (!shade) continue;

        const existing = req.session.cart.find(
          (c) => c.slug === product.slug && c.color === shade.name && c.cut === item.cut
        );
        const nextQty = Math.min(shade.stock, (existing ? existing.qty : 0) + (item.qty || 1), 20);
        if (nextQty <= 0) continue;

        const unitPrice = getUnitPriceForCut(product, item.cut);
        if (existing) {
          existing.qty = nextQty;
          existing.price = unitPrice;
        } else {
          req.session.cart.push({
            productId: product._id,
            slug: product.slug,
            title: product.title + ' — ' + product.subtitle,
            shortTitle: product.title,
            category: product.category,
            quality: product.quality,
            price: unitPrice,
            color: shade.name,
            cut: item.cut,
            qty: nextQty,
            image: (product.images && product.images[0]) || ''
          });
        }
        addedCount += 1;
      }

      if (addedCount === 0) {
        return res.status(409).json({ error: 'Items from this order are currently unavailable.' });
      }

      await req.session.save();
      const cart = await computeCartSummary(req.session);
      res.status(201).json({ order, cart });
    } catch (err) {
      next(err);
    }
  });

  // Auth routes (brute-force rate limited & session rotation on login/setup)
  router.get('/auth/me', (req, res) => {
    res.json({ user: req.user ? req.user.toPublic() : null });
  });

  router.patch('/auth/profile', requireAuth, async (req, res, next) => {
    try {
      const body = req.body || {};
      const name = String(body.name || req.user.name || '').trim();
      const phone = String(body.phone || '').trim();
      const city = String(body.city || '').trim();
      const address = String(body.address || '').trim();

      if (!name || name.length < 2) {
        return res.status(400).json({ error: 'Please enter your full name.' });
      }
      if (phone && phone.length < 7) {
        return res.status(400).json({ error: 'Please enter a valid phone number.' });
      }

      req.user.name = name;
      req.user.phone = phone;
      req.user.city = city;
      req.user.address = address;
      await req.user.save();
      res.json({ user: req.user.toPublic() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/signup', authLimiter, async (req, res, next) => {
    try {
      const body = req.body || {};
      const name = String(body.name || '').trim();
      const phone = String(body.phone || '').trim();
      const city = String(body.city || '').trim();
      const address = String(body.address || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!name || name.length < 2) {
        return res.status(400).json({ error: 'Please enter your full name.' });
      }
      if (!phone || phone.length < 7) {
        return res.status(400).json({ error: 'Please enter a valid phone or WhatsApp number.' });
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      }

      const exists = await User.exists({ email });
      if (exists) {
        return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
      }

      const user = await User.create({
        name,
        phone,
        city,
        address,
        email,
        role: 'customer',
        passwordHash: hashPassword(password)
      });

      await req.rotateSession(user._id);
      res.status(201).json({ user: user.toPublic() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/signin', authLimiter, async (req, res, next) => {
    try {
      const email = String((req.body && req.body.email) || '').trim().toLowerCase();
      const password = String((req.body && req.body.password) || '');

      const user = await User.findOne({ email }).select('+passwordHash');
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      await req.rotateSession(user._id);
      res.json({ user: user.toPublic() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/signout', async (req, res, next) => {
    try {
      await req.rotateSession(null);
      res.json({ user: null });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/forgot-password', authLimiter, async (req, res, next) => {
    try {
      const email = String((req.body && req.body.email) || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }

      const user = await User.findOne({ email });
      if (user) {
        const token = generateResetToken();
        const tokenHash = hashResetToken(token);
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
        await PasswordResetToken.deleteMany({ userId: user._id });
        await PasswordResetToken.create({
          userId: user._id,
          email: user.email,
          tokenHash,
          expiresAt
        });

        const baseOrigin = req.protocol + '://' + req.get('host');
        const resetUrl = baseOrigin + '/signin?resetToken=' + encodeURIComponent(token);
        await sendPasswordResetEmail({ to: user.email, name: user.name, resetUrl }).catch(() => {});

        if (onPasswordResetToken) {
          onPasswordResetToken({ email: user.email, token, userId: String(user._id) });
        }
      }

      res.json({
        message: 'If an account matches ' + email + ', password reset instructions have been sent.'
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/reset-password', authLimiter, async (req, res, next) => {
    try {
      const token = String((req.body && req.body.token) || '').trim();
      const password = String((req.body && req.body.password) || '');
      if (!token) {
        return res.status(400).json({ error: 'Missing password reset token.' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      }

      const tokenHash = hashResetToken(token);
      const record = await PasswordResetToken.findOne({
        tokenHash,
        used: false,
        expiresAt: { $gt: new Date() }
      });
      if (!record) {
        return res.status(400).json({ error: 'Reset link is invalid or has expired.' });
      }

      const user = await User.findById(record.userId);
      if (!user) {
        return res.status(404).json({ error: 'Account not found.' });
      }

      user.passwordHash = hashPassword(password);
      await user.save();
      await PasswordResetToken.deleteMany({ userId: user._id });
      await Session.deleteMany({ userId: user._id, _id: { $ne: req.session._id } });
      await req.rotateSession(null);

      res.json({ message: 'Your password has been updated. Please sign in.' });
    } catch (err) {
      next(err);
    }
  });

  // Newsletter
  router.post('/newsletter', async (req, res, next) => {
    try {
      const email = String((req.body && req.body.email) || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      await Subscriber.updateOne({ email }, { $setOnInsert: { email } }, { upsert: true });

      const activePromo = await PromoCode.findOne({
        active: true,
        isNewsletterWelcome: true,
        $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }]
      }).sort({ createdAt: -1 });
      const promoUsable =
        activePromo &&
        (Number(activePromo.maxUses) === 0 || Number(activePromo.usageCount || 0) < Number(activePromo.maxUses));
      if (promoUsable && !req.session.promoCode) {
        req.session.promoCode = activePromo.code;
        await req.session.save();
      }
      const cart = await computeCartSummary(req.session);
      res.status(201).json({
        code: promoUsable ? activePromo.code : '',
        cart,
        message: promoUsable
          ? 'Subscribed! Use code ' + activePromo.code + ' for ' + activePromo.discountPercent + '% off.'
          : 'Subscribed to Libas Gallery new colour alerts.'
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createApiRouter };
