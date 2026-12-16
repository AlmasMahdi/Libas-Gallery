'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const Product = require('../models/Product');
const Order = require('../models/Order');
const User = require('../models/User');
const PromoCode = require('../models/PromoCode');
const Subscriber = require('../models/Subscriber');
const StoreSettings = require('../models/StoreSettings');
const { hashPassword, verifyPassword } = require('../utils/crypto');
const { requireAdmin } = require('../middleware/security');
const { getStoreSettings, resolvePaymentSettings } = require('../services/cartService');
const {
  runWithOptionalTransaction,
  reserveOrderItems,
  restoreOrderItems
} = require('../services/inventoryService');

const CATEGORY_LABELS = {
  'wash-wear': 'Wash & Wear',
  winter: 'Winter',
  cotton: 'Cotton & Latha',
  boski: 'Boski'
};

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function sanitizeCutAdjustments(raw) {
  const byCut = new Map();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const cleanKey = String(item.cut || '').trim().slice(0, 40);
      if (!cleanKey) continue;
      const val = Math.round(Number(item.adjustment) || 0);
      if (val >= -5000 && val <= 50000 && val !== 0) {
        byCut.set(cleanKey, val);
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const key of Object.keys(raw)) {
      const cleanKey = String(key || '').trim().slice(0, 40);
      if (!cleanKey) continue;
      const val = Math.round(Number(raw[key]) || 0);
      if (val >= -5000 && val <= 50000 && val !== 0) {
        byCut.set(cleanKey, val);
      }
    }
  }
  return Array.from(byCut.entries()).map(([cut, adjustment]) => ({ cut, adjustment }));
}

function isValidImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // WEBP: RIFF....WEBP
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return true;
  return false;
}

async function cleanupUnusedUploads(candidateUrls, uploadDir) {
  for (const url of candidateUrls || []) {
    if (typeof url !== 'string' || !url.startsWith('/uploads/')) continue;
    const filename = path.basename(url);
    if (!filename || filename === '.' || filename === '..') continue;
    const stillUsed = await Product.exists({ images: url });
    if (stillUsed) continue;
    const target = path.join(uploadDir, filename);
    if (target.startsWith(path.resolve(uploadDir))) {
      await fs.promises.unlink(target).catch(() => {});
    }
  }
}

function createUploadMiddleware() {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const allowed = ['image/jpeg', 'image/png', 'image/webp'];
      if (!allowed.includes(file.mimetype)) {
        return cb(new Error('Only JPG, PNG, and WebP images are permitted.'));
      }
      cb(null, true);
    }
  });
}

function createAdminRouter(options) {
  const opts = options || {};
  const authLimiter = opts.authLimiter || ((req, res, next) => next());
  const paymentEnv = opts.paymentEnv;
  const uploadDir = path.resolve(opts.uploadDir || path.join(__dirname, '..', '..', 'public', 'uploads'));
  const upload = createUploadMiddleware();
  const router = express.Router();

  // Admin auth status & one-time first-run setup
  router.get('/status', async (req, res, next) => {
    try {
      const adminCount = await User.countDocuments({ role: 'admin' });
      const isAdmin = Boolean(req.user && req.user.role === 'admin');
      res.json({
        needsSetup: adminCount === 0,
        authenticated: isAdmin,
        admin: isAdmin ? req.user.toPublic() : null
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/setup', authLimiter, async (req, res, next) => {
    try {
      const existingAdmins = await User.countDocuments({ role: 'admin' });
      if (existingAdmins > 0) {
        return res.status(403).json({ error: 'Admin account is already configured. Please sign in.' });
      }

      const body = req.body || {};
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!name || name.length < 2) {
        return res.status(400).json({ error: 'Please enter the administrator name.' });
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid administrator email.' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      }

      const existingEmail = await User.findOne({ email });
      let adminUser;
      if (existingEmail) {
        existingEmail.role = 'admin';
        existingEmail.name = name;
        existingEmail.passwordHash = hashPassword(password);
        await existingEmail.save();
        adminUser = existingEmail;
      } else {
        adminUser = await User.create({
          name,
          email,
          role: 'admin',
          passwordHash: hashPassword(password)
        });
      }

      await req.rotateSession(adminUser._id);
      res.status(201).json({ admin: adminUser.toPublic() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/signin', authLimiter, async (req, res, next) => {
    try {
      const email = String((req.body && req.body.email) || '').trim().toLowerCase();
      const password = String((req.body && req.body.password) || '');

      const user = await User.findOne({ email }).select('+passwordHash');
      if (!user || user.role !== 'admin' || !verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ error: 'Invalid administrator credentials.' });
      }

      await req.rotateSession(user._id);
      res.json({ admin: user.toPublic() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/signout', async (req, res, next) => {
    try {
      await req.rotateSession(null);
      res.json({ admin: null });
    } catch (err) {
      next(err);
    }
  });

  // All routes below require authenticated Admin role
  router.use(requireAdmin);

  router.get('/dashboard', async (req, res, next) => {
    try {
      const [orders, products, customers, promos, subscribers, settings] = await Promise.all([
        Order.find().sort({ createdAt: -1 }),
        Product.find().sort({ createdAt: -1 }),
        User.find({ role: 'customer' }).sort({ createdAt: -1 }),
        PromoCode.find().sort({ createdAt: -1 }),
        Subscriber.find().sort({ createdAt: -1 }),
        getStoreSettings()
      ]);

      const activeOrders = orders.filter((o) => o.status !== 'cancelled');
      const totalRevenue = activeOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      const pendingOrders = orders.filter((o) => o.status === 'pending').length;
      const dispatchedOrders = orders.filter((o) => o.status === 'dispatched').length;
      const avgOrderValue = activeOrders.length > 0 ? Math.round(totalRevenue / activeOrders.length) : 0;
      const totalSuitsSold = activeOrders.reduce(
        (sum, o) => sum + o.items.reduce((s, i) => s + (Number(i.qty) || 0), 0),
        0
      );
      const avgSuitsPerOrder = activeOrders.length > 0 ? (totalSuitsSold / activeOrders.length).toFixed(1) : '0.0';

      const stockAlerts = [];
      for (const p of products) {
        for (const c of p.colors || []) {
          stockAlerts.push({
            productSlug: p.slug,
            productTitle: p.title,
            shade: c.name,
            sku: c.sku || '',
            stock: Number(c.stock) || 0
          });
        }
      }
      stockAlerts.sort((a, b) => a.stock - b.stock);
      const lowStockCount = stockAlerts.filter((s) => s.stock <= 5).length;

      const categoryCounts = { 'wash-wear': 0, winter: 0, cotton: 0, boski: 0 };
      let mixTotal = 0;
      for (const o of activeOrders) {
        for (const item of o.items) {
          const cat = item.category || 'wash-wear';
          const qty = Number(item.qty) || 0;
          if (Object.prototype.hasOwnProperty.call(categoryCounts, cat)) {
            categoryCounts[cat] += qty;
            mixTotal += qty;
          }
        }
      }
      const salesMix = Object.keys(CATEGORY_LABELS).map((cat) => ({
        category: cat,
        label: CATEGORY_LABELS[cat],
        count: categoryCounts[cat],
        percent: mixTotal > 0 ? Math.round((categoryCounts[cat] / mixTotal) * 100) : 0
      }));

      const orderStatsByEmail = new Map();
      for (const o of activeOrders) {
        const key = o.customerEmail || String(o.userId || '');
        if (!key) continue;
        const curr = orderStatsByEmail.get(key) || { orders: 0, spent: 0 };
        curr.orders += 1;
        curr.spent += Number(o.total) || 0;
        orderStatsByEmail.set(key, curr);
      }
      const customerList = customers.map((u) => {
        const pub = u.toPublic();
        const st = orderStatsByEmail.get(u.email) || orderStatsByEmail.get(String(u._id)) || { orders: 0, spent: 0 };
        return Object.assign(pub, { orderCount: st.orders, totalSpent: st.spent });
      });

      const ordersPage = Math.max(1, parseInt(req.query.ordersPage, 10) || 1);
      const ordersLimit = Math.max(10, Math.min(200, parseInt(req.query.ordersLimit, 10) || 50));
      const pagedOrders = orders.slice((ordersPage - 1) * ordersLimit, ordersPage * ordersLimit);

      const settingsObj = settings && typeof settings.toJSON === 'function' ? settings.toJSON() : Object.assign({}, settings);
      settingsObj.paymentSettings = resolvePaymentSettings(settings, paymentEnv);

      res.json({
        kpis: {
          totalRevenue,
          pendingOrders,
          dispatchedOrders,
          totalOrders: orders.length,
          avgOrderValue,
          avgSuitsPerOrder,
          lowStockCount,
          publishedProducts: products.filter((p) => p.status === 'published').length,
          totalCustomers: customers.length
        },
        orders: pagedOrders,
        ordersPagination: {
          page: ordersPage,
          limit: ordersLimit,
          total: orders.length,
          pages: Math.max(1, Math.ceil(orders.length / ordersLimit))
        },
        products,
        stockAlerts,
        salesMix,
        customers: customerList,
        promos,
        subscribers,
        settings: settingsObj
      });
    } catch (err) {
      next(err);
    }
  });

  // Update order status (with automatic stock restoration on cancel & tracking metadata)
  router.patch('/orders/:orderNumber/status', async (req, res, next) => {
    try {
      const orderNumber = String(req.params.orderNumber || '').replace(/^#/, '').toUpperCase();
      const body = req.body || {};
      const statusConfig = {
        pending: { label: 'Preparing for Dispatch', trackingStep: 1 },
        dispatched: { label: 'Dispatched', trackingStep: 2 },
        delivered: { label: 'Delivered', trackingStep: 3 },
        cancelled: { label: 'Cancelled', trackingStep: 0 }
      };
      const hasStatus = body.status !== undefined && String(body.status).trim() !== '';
      const requestedStatus = hasStatus ? String(body.status).trim().toLowerCase() : '';
      if (hasStatus && !statusConfig[requestedStatus]) {
        return res.status(400).json({ error: 'Invalid order status.' });
      }
      const allowedPayStatuses = ['cod_pending', 'awaiting_verification', 'paid'];
      const hasPayStatus = body.paymentStatus !== undefined && String(body.paymentStatus).trim() !== '';
      if (hasPayStatus && !allowedPayStatuses.includes(body.paymentStatus)) {
        return res.status(400).json({ error: 'Invalid payment status.' });
      }
      if (!hasStatus && !hasPayStatus && body.trackingNumber === undefined && body.courier === undefined) {
        return res.status(400).json({ error: 'Provide an order status, payment status, or courier update.' });
      }

      const order = await Order.findOne({ orderNumber });
      if (!order) {
        return res.status(404).json({ error: 'Order not found.' });
      }

      const status = requestedStatus || order.status;
      if (!statusConfig[status]) {
        return res.status(400).json({ error: 'Invalid order status.' });
      }

      const updatedOrder = await runWithOptionalTransaction(async (dbSession) => {
        const wasReserved = order.stockReserved !== false && order.status !== 'cancelled';

        if (status === 'cancelled' && wasReserved) {
          await restoreOrderItems(order.items, dbSession);
          order.stockReserved = false;
        } else if (status !== 'cancelled' && order.status === 'cancelled' && order.stockReserved === false) {
          await reserveOrderItems(order.items, dbSession);
          order.stockReserved = true;
        }

        order.status = status;
        order.statusLabel = statusConfig[status].label;
        order.trackingStep = statusConfig[status].trackingStep;
        if (hasPayStatus) {
          order.paymentStatus = body.paymentStatus;
        } else if (status === 'delivered' && order.paymentStatus === 'cod_pending') {
          order.paymentStatus = 'paid';
        }
        if (body.trackingNumber !== undefined) {
          order.trackingNumber = String(body.trackingNumber || '').trim().slice(0, 80);
        }
        if (body.courier !== undefined && String(body.courier).trim()) {
          order.courier = String(body.courier).trim().slice(0, 80);
        }
        if (body.estimatedDelivery !== undefined && String(body.estimatedDelivery).trim()) {
          order.estimatedDelivery = String(body.estimatedDelivery).trim().slice(0, 80);
        }

        await order.save({ session: dbSession || undefined });
        return order;
      });

      res.json({ order: updatedOrder });
    } catch (err) {
      if (err && err.statusCode) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      next(err);
    }
  });

  // Fabric image upload (magic-byte verified + sharp WebP optimization)
  router.post('/upload', (req, res) => {
    upload.single('image')(req, res, async (err) => {
      if (err) {
        return res.status(400).json({ error: err.message || 'Image upload failed.' });
      }
      if (!req.file || !isValidImageBuffer(req.file.buffer)) {
        return res.status(400).json({ error: 'Invalid or corrupted image file.' });
      }

      try {
        await fs.promises.mkdir(uploadDir, { recursive: true });
        const filename = crypto.randomUUID() + '.webp';
        const outPath = path.join(uploadDir, filename);

        await sharp(req.file.buffer)
          .rotate()
          .resize({ width: 1400, withoutEnlargement: true })
          .webp({ quality: 84 })
          .toFile(outPath);

        res.status(201).json({ url: '/uploads/' + filename });
      } catch (procErr) {
        res.status(400).json({ error: 'Could not process uploaded image file.' });
      }
    });
  });

  // Fabric CRUD
  router.get('/products', async (req, res, next) => {
    try {
      const products = await Product.find().sort({ createdAt: -1 });
      res.json({ products });
    } catch (err) {
      next(err);
    }
  });

  router.get('/products/:slug', async (req, res, next) => {
    try {
      const slug = String(req.params.slug || '').trim().toLowerCase();
      const product = await Product.findOne({ slug });
      if (!product) {
        return res.status(404).json({ error: 'Fabric not found.' });
      }
      res.json({ product });
    } catch (err) {
      next(err);
    }
  });

  router.post('/products', async (req, res, next) => {
    try {
      const body = req.body || {};
      const title = String(body.title || '').trim();
      const subtitle = String(body.subtitle || '').trim();
      const category = String(body.category || '').trim().toLowerCase();
      const price = Number(body.price);

      if (!title || !subtitle) {
        return res.status(400).json({ error: 'Article name and fabric subtitle are required.' });
      }
      if (!CATEGORY_LABELS[category]) {
        return res.status(400).json({ error: 'Please choose a valid fabric category.' });
      }
      if (!Number.isFinite(price) || price <= 0) {
        return res.status(400).json({ error: 'Price must be greater than zero.' });
      }

      const rawColors = Array.isArray(body.colors) ? body.colors : [];
      const colors = rawColors
        .map((c) => ({
          name: String((c && c.name) || '').trim(),
          hex: /^#[0-9a-f]{3,8}$/i.test(String((c && c.hex) || '')) ? c.hex : '#181715',
          sku: String((c && c.sku) || '').trim(),
          stock: Math.max(0, parseInt((c && c.stock), 10) || 0)
        }))
        .filter((c) => c.name);

      if (colors.length === 0) {
        return res.status(400).json({ error: 'Add at least one colour shade with stock quantity.' });
      }

      const images = (Array.isArray(body.images) ? body.images : [])
        .map((u) => String(u || '').trim())
        .filter((u) => u && (/^https?:\/\//i.test(u) || u.startsWith('/uploads/') || u.startsWith('/images/')));

      if (images.length === 0) {
        return res.status(400).json({ error: 'Add at least one valid fabric image URL or uploaded photo.' });
      }

      let baseSlug = slugify(body.slug || title) || 'fabric-' + Date.now();
      let slug = baseSlug;
      let suffix = 1;
      while (await Product.exists({ slug })) {
        suffix += 1;
        slug = baseSlug + '-' + suffix;
      }

      const cuts = (Array.isArray(body.cuts) ? body.cuts : ['4.0 Metres', '4.5 Metres'])
        .map((c) => String(c).trim())
        .filter(Boolean);

      const product = await Product.create({
        slug,
        title,
        subtitle,
        category,
        categoryLabel: CATEGORY_LABELS[category],
        quality: ['Premium Quality', 'Signature Quality', 'Value Quality'].includes(body.quality)
          ? body.quality
          : 'Premium Quality',
        badge: String(body.badge || '').trim(),
        badgeStyle: body.badgeStyle === 'secondary' ? 'secondary' : 'primary',
        price: Math.round(price),
        shortNote: String(body.shortNote || '').trim(),
        description: String(body.description || '').trim(),
        cuts: cuts.length ? cuts : ['4.5 Metres'],
        defaultCut: String(body.defaultCut || cuts[0] || '4.5 Metres').trim(),
        cutPriceAdjustments: sanitizeCutAdjustments(body.cutPriceAdjustments),
        widthInches: String(body.widthInches || '56 inches').trim(),
        weightGsm: String(body.weightGsm || '').trim(),
        packaging: String(body.packaging || 'Libas Gallery presentation box').trim(),
        tailorNotes: (Array.isArray(body.tailorNotes) ? body.tailorNotes : []).map((s) => String(s).trim()).filter(Boolean),
        care: (Array.isArray(body.care) ? body.care : []).map((s) => String(s).trim()).filter(Boolean),
        colors,
        images,
        isNewArrival: Boolean(body.isNewArrival),
        isBestSeller: Boolean(body.isBestSeller),
        isCuratorPick: Boolean(body.isCuratorPick),
        isFeaturedSpotlight: Boolean(body.isFeaturedSpotlight),
        status: body.status === 'draft' ? 'draft' : 'published'
      });

      res.status(201).json({ product });
    } catch (err) {
      next(err);
    }
  });

  router.put('/products/:slug', async (req, res, next) => {
    try {
      const slug = String(req.params.slug || '').trim().toLowerCase();
      const product = await Product.findOne({ slug });
      if (!product) {
        return res.status(404).json({ error: 'Fabric not found.' });
      }

      const prevImages = Array.isArray(product.images) ? product.images.slice() : [];
      const body = req.body || {};
      if (body.title) product.title = String(body.title).trim();
      if (body.subtitle) product.subtitle = String(body.subtitle).trim();
      if (body.category && CATEGORY_LABELS[body.category]) {
        product.category = body.category;
        product.categoryLabel = CATEGORY_LABELS[body.category];
      }
      if (['Premium Quality', 'Signature Quality', 'Value Quality'].includes(body.quality)) {
        product.quality = body.quality;
      }
      if (body.badge !== undefined) product.badge = String(body.badge).trim();
      if (body.badgeStyle === 'secondary' || body.badgeStyle === 'primary') {
        product.badgeStyle = body.badgeStyle;
      }
      if (body.price !== undefined) {
        const price = Number(body.price);
        if (!Number.isFinite(price) || price <= 0) {
          return res.status(400).json({ error: 'Price must be greater than zero.' });
        }
        product.price = Math.round(price);
      }
      if (body.shortNote !== undefined) product.shortNote = String(body.shortNote).trim();
      if (body.description !== undefined) product.description = String(body.description).trim();
      if (Array.isArray(body.cuts) && body.cuts.length) {
        product.cuts = body.cuts.map((c) => String(c).trim()).filter(Boolean);
      }
      if (body.defaultCut) product.defaultCut = String(body.defaultCut).trim();
      if (body.cutPriceAdjustments !== undefined) {
        product.cutPriceAdjustments = sanitizeCutAdjustments(body.cutPriceAdjustments);
      }
      if (body.widthInches !== undefined) product.widthInches = String(body.widthInches).trim();
      if (body.weightGsm !== undefined) product.weightGsm = String(body.weightGsm).trim();
      if (body.packaging !== undefined) product.packaging = String(body.packaging).trim();
      if (Array.isArray(body.tailorNotes)) {
        product.tailorNotes = body.tailorNotes.map((s) => String(s).trim()).filter(Boolean);
      }
      if (Array.isArray(body.care)) {
        product.care = body.care.map((s) => String(s).trim()).filter(Boolean);
      }
      if (Array.isArray(body.colors) && body.colors.length) {
        const validColors = body.colors
          .map((c) => ({
            name: String((c && c.name) || '').trim(),
            hex: /^#[0-9a-f]{3,8}$/i.test(String((c && c.hex) || '')) ? c.hex : '#181715',
            sku: String((c && c.sku) || '').trim(),
            stock: Math.max(0, parseInt((c && c.stock), 10) || 0)
          }))
          .filter((c) => c.name);
        if (validColors.length === 0) {
          return res.status(400).json({ error: 'At least one valid shade is required.' });
        }
        product.colors = validColors;
      }
      if (Array.isArray(body.images)) {
        const validImgs = body.images
          .map((u) => String(u || '').trim())
          .filter((u) => u && (/^https?:\/\//i.test(u) || u.startsWith('/uploads/') || u.startsWith('/images/')));
        if (validImgs.length === 0) {
          return res.status(400).json({ error: 'At least one valid image is required.' });
        }
        product.images = validImgs;
      }
      if (body.isNewArrival !== undefined) product.isNewArrival = Boolean(body.isNewArrival);
      if (body.isBestSeller !== undefined) product.isBestSeller = Boolean(body.isBestSeller);
      if (body.isCuratorPick !== undefined) product.isCuratorPick = Boolean(body.isCuratorPick);
      if (body.isFeaturedSpotlight !== undefined) product.isFeaturedSpotlight = Boolean(body.isFeaturedSpotlight);
      if (body.status === 'draft' || body.status === 'published') product.status = body.status;

      await product.save();

      const removedUrls = prevImages.filter((u) => !(product.images || []).includes(u));
      if (removedUrls.length > 0) {
        await cleanupUnusedUploads(removedUrls, uploadDir);
      }

      res.json({ product });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/products/:slug', async (req, res, next) => {
    try {
      const slug = String(req.params.slug || '').trim().toLowerCase();
      const deleted = await Product.findOneAndDelete({ slug });
      if (!deleted) {
        return res.status(404).json({ error: 'Fabric not found.' });
      }
      await cleanupUnusedUploads(deleted.images || [], uploadDir);
      res.json({ deleted: slug });
    } catch (err) {
      next(err);
    }
  });

  // Promo code management (supports maxUses & expiresAt)
  router.post('/promos', async (req, res, next) => {
    try {
      const body = req.body || {};
      const code = String(body.code || '').trim().toUpperCase();
      const discountPercent = Number(body.discountPercent);
      const minSubtotal = Math.max(0, Number(body.minSubtotal) || 0);
      const maxUses = Math.max(0, parseInt(body.maxUses, 10) || 0);
      let expiresAt = null;

      if (body.expiresAt) {
        const parsed = new Date(body.expiresAt);
        if (Number.isNaN(parsed.getTime())) {
          return res.status(400).json({ error: 'Invalid promo expiry date.' });
        }
        expiresAt = parsed;
      }

      if (!/^[A-Z0-9_-]{3,24}$/.test(code)) {
        return res.status(400).json({ error: 'Promo code must be 3–24 uppercase letters or numbers.' });
      }
      if (!Number.isFinite(discountPercent) || discountPercent < 1 || discountPercent > 90) {
        return res.status(400).json({ error: 'Discount percent must be between 1 and 90.' });
      }
      const existing = await PromoCode.exists({ code });
      if (existing) {
        return res.status(409).json({ error: 'Promo code already exists.' });
      }
      const promo = await PromoCode.create({
        code,
        discountPercent,
        minSubtotal,
        maxUses,
        expiresAt,
        isNewsletterWelcome: Boolean(body.isNewsletterWelcome),
        active: true
      });
      res.status(201).json({ promo });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/promos/:code', async (req, res, next) => {
    try {
      const code = String(req.params.code || '').trim().toUpperCase();
      const promo = await PromoCode.findOne({ code });
      if (!promo) return res.status(404).json({ error: 'Promo code not found.' });
      promo.active = req.body && req.body.active !== undefined ? Boolean(req.body.active) : !promo.active;
      await promo.save();
      res.json({ promo });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/promos/:code', async (req, res, next) => {
    try {
      const code = String(req.params.code || '').trim().toUpperCase();
      const deleted = await PromoCode.findOneAndDelete({ code });
      if (!deleted) return res.status(404).json({ error: 'Promo code not found.' });
      res.json({ deleted: code });
    } catch (err) {
      next(err);
    }
  });

  // Delivery & Store Contact / Logistics settings
  router.put('/settings', async (req, res, next) => {
    try {
      const body = req.body || {};
      const freeDeliveryThreshold = Math.max(0, Number(body.freeDeliveryThreshold) || 0);
      const flatDeliveryFee = Math.max(0, Number(body.flatDeliveryFee) || 0);
      const $set = {
        brandName: 'Libas Gallery',
        freeDeliveryThreshold,
        flatDeliveryFee
      };
      if (body.supportPhone !== undefined) $set.supportPhone = String(body.supportPhone || '').trim().slice(0, 32);
      if (body.whatsappNumber !== undefined) $set.whatsappNumber = String(body.whatsappNumber || '').trim().slice(0, 32);
      if (body.supportCity !== undefined) $set.supportCity = String(body.supportCity || '').trim().slice(0, 100);
      if (body.defaultCourier !== undefined && String(body.defaultCourier).trim()) {
        $set.defaultCourier = String(body.defaultCourier).trim().slice(0, 80);
      }
      if (body.estimatedDelivery !== undefined && String(body.estimatedDelivery).trim()) {
        $set.estimatedDelivery = String(body.estimatedDelivery).trim().slice(0, 80);
      }
      if (body.resetPaymentToEnv === true) {
        $set.paymentSettings = {
          customized: false,
          codEnabled: true,
          jazzcashEnabled: true,
          jazzcashTitle: '',
          jazzcashNumber: '',
          easypaisaEnabled: true,
          easypaisaTitle: '',
          easypaisaNumber: '',
          bankEnabled: true,
          bankName: '',
          bankAccountTitle: '',
          bankAccountNumber: '',
          bankIban: '',
          paymentInstructions: ''
        };
      } else if (body.paymentSettings && typeof body.paymentSettings === 'object') {
        const ps = body.paymentSettings;
        const codEnabled = ps.codEnabled !== false;
        const jazzcashEnabled = ps.jazzcashEnabled !== false;
        const easypaisaEnabled = ps.easypaisaEnabled !== false;
        const bankEnabled = ps.bankEnabled !== false;
        if (!codEnabled && !jazzcashEnabled && !easypaisaEnabled && !bankEnabled) {
          return res.status(400).json({ error: 'At least one payment method must remain enabled.' });
        }
        $set.paymentSettings = {
          customized: true,
          codEnabled,
          jazzcashEnabled,
          jazzcashTitle: String(ps.jazzcashTitle || '').trim().slice(0, 80),
          jazzcashNumber: String(ps.jazzcashNumber || '').trim().slice(0, 40),
          easypaisaEnabled,
          easypaisaTitle: String(ps.easypaisaTitle || '').trim().slice(0, 80),
          easypaisaNumber: String(ps.easypaisaNumber || '').trim().slice(0, 40),
          bankEnabled,
          bankName: String(ps.bankName || '').trim().slice(0, 80),
          bankAccountTitle: String(ps.bankAccountTitle || '').trim().slice(0, 80),
          bankAccountNumber: String(ps.bankAccountNumber || '').trim().slice(0, 60),
          bankIban: String(ps.bankIban || '').trim().slice(0, 60),
          paymentInstructions: String(ps.paymentInstructions || '').trim().slice(0, 400)
        };
      }

      const settings = await StoreSettings.findOneAndUpdate(
        { key: 'default' },
        { $set },
        { upsert: true, returnDocument: 'after' }
      );
      const settingsOut = settings.toJSON();
      settingsOut.paymentSettings = resolvePaymentSettings(settings, paymentEnv);
      res.json({ settings: settingsOut });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createAdminRouter };
