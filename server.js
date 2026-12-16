'use strict';

require('dotenv').config({ quiet: true });

const path = require('path');
const express = require('express');
const { connectDatabase, disconnectDatabase } = require('./src/config/db');
const Product = require('./src/models/Product');
const User = require('./src/models/User');
const { hashPassword } = require('./src/utils/crypto');
const {
  buildHelmetMiddleware,
  sanitizeInput,
  requireSameOriginForMutations,
  createSessionMiddleware,
  createRateLimiters
} = require('./src/middleware/security');
const { createApiRouter } = require('./src/routes/api');
const { createAdminRouter } = require('./src/routes/admin');

async function bootstrapAdminFromEnv() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');
  const name = String(process.env.ADMIN_NAME || 'Libas Gallery Admin').trim();
  if (!email || password.length < 8) return;

  const existingAdmins = await User.countDocuments({ role: 'admin' });
  if (existingAdmins > 0) return;

  await User.create({
    name,
    email,
    role: 'admin',
    passwordHash: hashPassword(password)
  });
}

function createApp(options) {
  const opts = options || {};
  const publicDir = opts.publicDir || path.join(__dirname, 'public');
  const uploadDir = opts.uploadDir || path.join(publicDir, 'uploads');

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(buildHelmetMiddleware());
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(sanitizeInput);
  app.use(requireSameOriginForMutations);

  const { authLimiter, apiLimiter } = createRateLimiters({
    authMax: opts.authRateLimitMax,
    apiMax: opts.apiRateLimitMax
  });

  app.use('/api', apiLimiter);
  app.use(createSessionMiddleware(opts.sessionSecret));

  app.use('/api', createApiRouter({
    authLimiter,
    onPasswordResetToken: opts.onPasswordResetToken,
    onOrderEmail: opts.onOrderEmail,
    paymentEnv: opts.paymentEnv
  }));
  app.use('/api/admin', createAdminRouter({ authLimiter, uploadDir, paymentEnv: opts.paymentEnv }));

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    res.send('User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: ' + req.protocol + '://' + req.get('host') + '/sitemap.xml\n');
  });

  app.get('/sitemap.xml', async (req, res, next) => {
    try {
      const origin = req.protocol + '://' + req.get('host');
      const staticPaths = ['/', '/catalog', '/history', '/signin', '/signup'];
      const published = await Product.find({ status: 'published' }).select('slug updatedAt').lean();
      const urls = staticPaths.map((p) => '  <url><loc>' + origin + p + '</loc></url>');
      for (const p of published) {
        const lm = p.updatedAt ? '<lastmod>' + new Date(p.updatedAt).toISOString().slice(0, 10) + '</lastmod>' : '';
        urls.push('  <url><loc>' + origin + '/product?id=' + encodeURIComponent(p.slug) + '</loc>' + lm + '</url>');
      }
      res.type('application/xml');
      res.send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls.join('\n') + '\n</urlset>');
    } catch (err) {
      next(err);
    }
  });

  const pageMap = {
    '/': 'home.html',
    '/home': 'home.html',
    '/catalog': 'catalog.html',
    '/product': 'product_details.html',
    '/cart': 'cart.html',
    '/history': 'history.html',
    '/invoice': 'invoice.html',
    '/signin': 'sign in.html',
    '/sign-in': 'sign in.html',
    '/signup': 'sign up.html',
    '/sign-up': 'sign up.html',
    '/admin': 'admin_dashboard.html',
    '/admin/dashboard': 'admin_dashboard.html',
    '/admin/add-fabric': 'add_fabric.html',
    '/admin/fabrics': 'add_fabric.html'
  };

  Object.keys(pageMap).forEach((routePath) => {
    app.get(routePath, (req, res) => {
      res.sendFile(path.join(publicDir, pageMap[routePath]));
    });
  });

  app.use('/uploads', express.static(uploadDir));
  app.use(express.static(publicDir, { index: 'home.html' }));

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API endpoint not found.' });
    }
    res.status(404).sendFile(path.join(publicDir, 'home.html'));
  });

  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    console.error('[Libas Gallery Server Error]', err);
    if (req.path.startsWith('/api/')) {
      return res.status(500).json({ error: 'Internal server error.' });
    }
    res.status(500).send('Internal server error.');
  });

  return { app };
}

async function startServer() {
  const PORT = parseInt(process.env.PORT, 10) || 3000;
  try {
    await connectDatabase(process.env.MONGODB_URI);
    await bootstrapAdminFromEnv();
    const { app } = createApp();
    const server = app.listen(PORT, () => {
      console.log('Libas Gallery Express server connected to MongoDB on http://localhost:' + PORT);
    });

    const shutdown = async (signal) => {
      console.log('[Libas Gallery] Received ' + signal + ', closing server...');
      server.close(async () => {
        await disconnectDatabase().catch(() => {});
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 8000).unref();
    };

    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    return server;
  } catch (err) {
    console.error('Failed to connect to MongoDB:', err.message);
    console.error('Set MONGODB_URI in .env or ensure MongoDB is running.');
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { createApp, startServer, bootstrapAdminFromEnv };
