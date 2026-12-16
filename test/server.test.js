'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { connectDatabase, disconnectDatabase } = require('../src/config/db');
const { createApp } = require('../server');
const User = require('../src/models/User');
const Product = require('../src/models/Product');
const Order = require('../src/models/Order');
const Session = require('../src/models/Session');
const PromoCode = require('../src/models/PromoCode');
const Subscriber = require('../src/models/Subscriber');
const StoreSettings = require('../src/models/StoreSettings');
const PasswordResetToken = require('../src/models/PasswordResetToken');
const RateLimitHit = require('../src/models/RateLimitHit');

const PNG_MAGIC_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
  0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99,
  0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
]);

function walkJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJsFiles(full));
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

function createClient(baseUrl) {
  const cookieMap = new Map();

  async function request(urlPath, options) {
    const opts = Object.assign({ method: 'GET', headers: {} }, options || {});
    if (cookieMap.size > 0) {
      opts.headers.Cookie = Array.from(cookieMap.entries())
        .map(([k, v]) => k + '=' + v)
        .join('; ');
    }
    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof FormData) && !Buffer.isBuffer(opts.body)) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }

    const res = await fetch(baseUrl + urlPath, opts);
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) {
        cookieMap.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }

    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  }

  return {
    request,
    getCookie: (name) => cookieMap.get(name) || '',
    setCookieRaw: (name, val) => cookieMap.set(name, val)
  };
}

async function clearDatabase() {
  await Promise.all([
    User.deleteMany({}),
    Product.deleteMany({}),
    Order.deleteMany({}),
    Session.deleteMany({}),
    PromoCode.deleteMany({}),
    Subscriber.deleteMany({}),
    StoreSettings.deleteMany({}),
    PasswordResetToken.deleteMany({}),
    RateLimitHit.deleteMany({})
  ]);
}

async function startTestApp(opts) {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'libas-uploads-'));
  const { app } = createApp(Object.assign({
    uploadDir,
    sessionSecret: 'libas-gallery-test-session-secret-0123456789',
    authRateLimitMax: 100,
    apiRateLimitMax: 1000
  }, opts || {}));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  return {
    baseUrl,
    uploadDir,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          fs.rmSync(uploadDir, { recursive: true, force: true });
          resolve();
        });
      })
  };
}

let mongoServer = null;

test.before(async () => {
  if (process.env.TEST_MONGODB_URI) {
    await connectDatabase(process.env.TEST_MONGODB_URI);
  } else {
    mongoServer = await MongoMemoryServer.create({
      binary: {
        version: '7.0.14',
        downloadDir: path.join(__dirname, '..', 'node_modules', '.cache', 'mongodb-memory-server')
      }
    });
    await connectDatabase(mongoServer.getUri());
  }
});

test.after(async () => {
  await disconnectDatabase();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

test('Brand hygiene, static Tailwind CSS, zero dummy data, and JS/HTML syntax validation', () => {
  const rootDir = path.join(__dirname, '..');
  const publicDir = path.join(rootDir, 'public');
  const srcDir = path.join(rootDir, 'src');

  for (const jsFile of [path.join(rootDir, 'server.js'), ...walkJsFiles(srcDir)]) {
    const src = fs.readFileSync(jsFile, 'utf8');
    new vm.Script(src, { filename: jsFile });
    assert.ok(!/mahdi|tariq\s+mahmood|zamindar|MF-/i.test(src), `Leftover legacy term in ${jsFile}`);
  }

  const appJs = fs.readFileSync(path.join(publicDir, 'app.js'), 'utf8');
  new vm.Script(appJs, { filename: 'public/app.js' });
  assert.ok(!/mahdi|tariq\s+mahmood|zamindar|MF-/i.test(appJs), 'Leftover legacy term in public/app.js');

  const designDoc = fs.readFileSync(path.join(rootDir, 'libas_gallery_design_system.md'), 'utf8');
  assert.ok(!/mahdi\s+fabrics/i.test(designDoc), 'Leftover legacy brand in libas_gallery_design_system.md');

  const compiledCssPath = path.join(publicDir, 'styles.css');
  assert.ok(fs.existsSync(compiledCssPath), 'Expected compiled public/styles.css');
  const cssContent = fs.readFileSync(compiledCssPath, 'utf8');
  assert.ok(cssContent.includes('bg-surface') && cssContent.length > 5000, 'Expected compiled Tailwind utility styles');
  assert.ok(cssContent.includes('lgFadeUp') && cssContent.includes('lg-hero-image') && cssContent.includes('lg-anim'), 'Expected compiled Libas Gallery animations');

  const expectedBrandImages = [
    'lg-favicon.png',
    'lg-monogram.webp',
    'lg-monogram-sm.png',
    'lg-fabric-boski.jpg',
    'lg-fabric-cotton.jpg',
    'lg-fabric-latha.jpg',
    'lg-fabric-wash-wear.jpg'
  ];
  for (const imgName of expectedBrandImages) {
    assert.ok(fs.existsSync(path.join(publicDir, 'images', imgName)), `Missing optimized brand image ${imgName}`);
  }

  assert.ok(!/googleusercontent/i.test(appJs), 'public/app.js still contains remote placeholder image');

  const htmlFiles = fs.readdirSync(publicDir).filter((f) => f.endsWith('.html'));
  assert.ok(htmlFiles.length >= 10, 'Expected at least 10 HTML pages in public/');

  const storefrontPages = new Set([
    'home.html',
    'catalog.html',
    'product_details.html',
    'cart.html',
    'history.html',
    'invoice.html',
    'sign in.html',
    'sign up.html'
  ]);

  for (const file of htmlFiles) {
    const html = fs.readFileSync(path.join(publicDir, file), 'utf8');
    assert.ok(!/mahdi|tariq\s+mahmood|zamindar|MF-|mahdi-fabrics-|app-companion-430619|googleusercontent/i.test(html), `${file} contains legacy brand or Stitch artifact`);
    assert.ok(!html.includes('cdn.tailwindcss.com'), `${file} should use pre-compiled styles.css instead of Tailwind CDN`);
    assert.ok(!/<style\b/i.test(html), `${file} should not contain inline <style> tags`);
    assert.ok(!html.includes('min-h-[1024px]'), `${file} has fixed min-h-[1024px]`);
    assert.ok(!html.includes('../../images/'), `${file} has broken relative image path`);
    assert.ok(html.includes('images/lg-favicon.png'), `${file} missing Libas Gallery favicon`);

    if (storefrontPages.has(file)) {
      assert.ok(html.includes('name="description"'), `${file} missing meta description`);
      assert.ok(html.includes('property="og:title"'), `${file} missing OpenGraph og:title`);
      assert.ok(html.includes('rel="canonical"'), `${file} missing canonical link`);
      assert.ok(!html.includes('admin_dashboard.html'), `${file} should not expose admin_dashboard.html links to shoppers`);
      assert.ok(!/<span>(VISA|MASTERCARD)<\/span>/i.test(html), `${file} should not display unsupported card badges`);
    }

    if (file === 'index.html') {
      assert.ok(!/\bstyle=/i.test(html), 'index.html should use styles.css classes rather than inline style attributes');
    } else {
      assert.ok(/libas\s+gallery/i.test(html), `${file} missing Libas Gallery branding`);
      assert.ok(html.includes('styles.css'), `${file} missing styles.css link`);
    }

    const scriptRegex = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
    let match;
    while ((match = scriptRegex.exec(html)) !== null) {
      new vm.Script(match[1], { filename: file + ' inline <script>' });
    }
  }
});

test('Tightened CSP headers, hidden backend files, empty initial catalog & page routes', async () => {
  await clearDatabase();
  const srv = await startTestApp();
  try {
    const client = createClient(srv.baseUrl);

    const homeRes = await client.request('/');
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
    const csp = homeRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("default-src 'self'"), 'Expected strict default-src self');
    assert.ok(!csp.includes('cdn.tailwindcss.com'), 'CSP should not allow external Tailwind CDN');

    const pages = ['/home', '/catalog', '/product', '/cart', '/history', '/invoice', '/signin', '/signup', '/admin', '/admin/add-fabric'];
    for (const p of pages) {
      const res = await client.request(p);
      assert.equal(res.status, 200, `Expected 200 for route ${p}`);
    }

    for (const sensitive of ['/server.js', '/package.json', '/.env', '/src/routes/api.js']) {
      const res = await client.request(sensitive);
      assert.equal(res.status, 404, `Sensitive path ${sensitive} must be 404`);
    }

    for (const asset of ['/images/lg-favicon.png', '/images/lg-monogram.webp', '/images/lg-fabric-boski.jpg']) {
      const assetRes = await client.request(asset);
      assert.equal(assetRes.status, 200, `Expected 200 for brand image ${asset}`);
    }

    const prods = await client.request('/api/products');
    assert.equal(prods.status, 200);
    assert.equal(prods.json.products.length, 0);

    const robotsRes = await client.request('/robots.txt');
    assert.equal(robotsRes.status, 200);
    assert.ok((robotsRes.headers.get('content-type') || '').includes('text/plain'));
    assert.ok(robotsRes.text.includes('Disallow: /admin'));

    const sitemapRes = await client.request('/sitemap.xml');
    assert.equal(sitemapRes.status, 200);
    assert.ok((sitemapRes.headers.get('content-type') || '').includes('application/xml'));
    assert.ok(sitemapRes.text.includes('<urlset') && sitemapRes.text.includes('/catalog'));
  } finally {
    await srv.close();
  }
});

test('Admin setup lock, Sharp WebP upload + cleanup, stock restore, promos, pagination & order lifecycle', async () => {
  await clearDatabase();
  const srv = await startTestApp();
  try {
    const admin = createClient(srv.baseUrl);
    const customer = createClient(srv.baseUrl);
    const otherCustomer = createClient(srv.baseUrl);

    // 1. Setup & session rotation check
    const st0 = await admin.request('/api/admin/status');
    assert.equal(st0.status, 200);
    assert.equal(st0.json.needsSetup, true);
    const preSetupSid = admin.getCookie('lg_sid');

    const setupOk = await admin.request('/api/admin/setup', {
      method: 'POST',
      body: { name: 'Store Owner', email: 'owner@libasgallery.pk', password: 'StrongAdminPass!2026' }
    });
    assert.equal(setupOk.status, 201);
    const postSetupSid = admin.getCookie('lg_sid');
    assert.notEqual(postSetupSid, preSetupSid, 'Session cookie must rotate upon admin setup');

    const setupLocked = await admin.request('/api/admin/setup', {
      method: 'POST',
      body: { name: 'Attacker', email: 'evil@example.com', password: 'StrongAdminPass!2026' }
    });
    assert.equal(setupLocked.status, 403);

    // 2. Upload security: reject spoofed PNG, accept real PNG -> optimized .webp
    const badForm = new FormData();
    badForm.append('image', new Blob([Buffer.from('not-actually-an-image')], { type: 'image/png' }), 'fake.png');
    const badUp = await admin.request('/api/admin/upload', { method: 'POST', body: badForm });
    assert.equal(badUp.status, 400);

    const goodForm = new FormData();
    goodForm.append('image', new Blob([PNG_MAGIC_BYTES], { type: 'image/png' }), 'fabric.png');
    const goodUp = await admin.request('/api/admin/upload', { method: 'POST', body: goodForm });
    assert.equal(goodUp.status, 201);
    assert.ok(goodUp.json.url.startsWith('/uploads/') && goodUp.json.url.endsWith('.webp'), 'Expected Sharp WebP conversion');

    const uploadedFilePath = path.join(srv.uploadDir, path.basename(goodUp.json.url));
    assert.ok(fs.existsSync(uploadedFilePath), 'Expected processed WebP file on disk');
    const uploadedAsset = await customer.request(goodUp.json.url);
    assert.equal(uploadedAsset.status, 200);

    // 3. Create products (draft, published in-stock, published out-of-stock) & test pagination + inStock filter
    await admin.request('/api/admin/products', {
      method: 'POST',
      body: {
        title: 'Internal Sample Karandi',
        subtitle: 'Unpublished Draft · 4.5 Metres',
        category: 'winter',
        price: 5500,
        colors: [{ name: 'Walnut', hex: '#4A3728', sku: 'LG-DRF-1', stock: 12 }],
        images: [goodUp.json.url],
        status: 'draft'
      }
    });

    const pub1 = await admin.request('/api/admin/products', {
      method: 'POST',
      body: {
        title: 'Imperial Egyptian Boski',
        subtitle: 'Unstitched Suit · 4.5 Metres',
        category: 'boski',
        quality: 'Signature Quality',
        price: 6500,
        colors: [{ name: 'Cream Ivory', hex: '#ECE5D5', sku: 'LG-BOS-IVR', stock: 4 }],
        images: [goodUp.json.url],
        status: 'published'
      }
    });
    assert.equal(pub1.status, 201);
    const productSlug = pub1.json.product.slug;

    const pub2 = await admin.request('/api/admin/products', {
      method: 'POST',
      body: {
        title: 'Sold Out Herringbone',
        subtitle: 'Limited Mill Run · 4.5 Metres',
        category: 'winter',
        price: 4900,
        colors: [{ name: 'Ash', hex: '#7A776F', sku: 'LG-SOL-01', stock: 0 }],
        images: ['/images/lg-fabric-latha.jpg'],
        status: 'published'
      }
    });
    assert.equal(pub2.status, 201);

    const page1 = await customer.request('/api/products?page=1&limit=1');
    assert.equal(page1.status, 200);
    assert.equal(page1.json.total, 2);
    assert.equal(page1.json.pages, 2);
    assert.equal(page1.json.products.length, 1);

    const inStockOnly = await customer.request('/api/products?inStock=1');
    assert.equal(inStockOnly.status, 200);
    assert.equal(inStockOnly.json.products.length, 1);
    assert.equal(inStockOnly.json.products[0].slug, productSlug);

    // 4. Settings & Promo limits / expiry
    const settingsRes = await admin.request('/api/admin/settings', {
      method: 'PUT',
      body: {
        freeDeliveryThreshold: 8000,
        flatDeliveryFee: 250,
        supportPhone: '+92 300 1112233',
        whatsappNumber: '+92 300 1112233',
        supportCity: 'Lahore · Pakistan',
        defaultCourier: 'Leopards Courier',
        estimatedDelivery: '1–3 Working Days'
      }
    });
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.json.settings.whatsappNumber, '+92 300 1112233');

    await admin.request('/api/admin/promos', {
      method: 'POST',
      body: { code: 'EXPIRED10', discountPercent: 10, expiresAt: '2020-01-01T00:00:00.000Z' }
    });
    await admin.request('/api/admin/promos', {
      method: 'POST',
      body: { code: 'ONCE10', discountPercent: 10, minSubtotal: 5000, maxUses: 1 }
    });

    // Customer signup & session rotation
    await customer.request('/');
    const preSignupSid = customer.getCookie('lg_sid');
    const custSignup = await customer.request('/api/auth/signup', {
      method: 'POST',
      body: { name: 'Ayesha Khan', email: 'ayesha@example.com', phone: '03001234567', password: 'CustomerPass!2026' }
    });
    assert.equal(custSignup.status, 201);
    assert.notEqual(customer.getCookie('lg_sid'), preSignupSid, 'Session cookie must rotate upon signup');

    // Profile update cannot escalate role
    const profRes = await customer.request('/api/auth/profile', {
      method: 'PATCH',
      body: { name: 'Ayesha Updated', phone: '03007654321', city: 'Karachi', address: 'Clifton Block 5', role: 'admin' }
    });
    assert.equal(profRes.status, 200);
    assert.equal(profRes.json.user.city, 'Karachi');
    assert.equal(profRes.json.user.role, 'customer');

    await customer.request('/api/cart/items', {
      method: 'POST',
      body: { id: productSlug, color: 'Cream Ivory', cut: '4.5 Metres', qty: 2 }
    });

    const expPromoTry = await customer.request('/api/cart/promo', { method: 'POST', body: { code: 'EXPIRED10' } });
    assert.equal(expPromoTry.status, 400);

    const oncePromoTry = await customer.request('/api/cart/promo', { method: 'POST', body: { code: 'ONCE10' } });
    assert.equal(oncePromoTry.status, 200);
    assert.equal(oncePromoTry.json.cart.total, 11700);

    const checkout1 = await customer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Ayesha Khan', phone: '03001234567', address: 'House 14, Gulberg', city: 'Lahore', payment: 'Cash on Delivery' }
    });
    assert.equal(checkout1.status, 201);
    const order1Num = checkout1.json.order.orderNumber;
    assert.equal(checkout1.json.order.courier, 'Leopards Courier');

    // Stock went 4 -> 2
    let pCheck = await customer.request('/api/products/' + productSlug);
    assert.equal(pCheck.json.product.colors[0].stock, 2);

    // ONCE10 usage limit reached for another user
    await otherCustomer.request('/api/cart/items', { method: 'POST', body: { id: productSlug, color: 'Cream Ivory', cut: '4.5 Metres', qty: 1 } });
    const blockedPromo = await otherCustomer.request('/api/cart/promo', { method: 'POST', body: { code: 'ONCE10' } });
    assert.equal(blockedPromo.status, 400);

    // 5. Customer cancels pending order -> stock restores 2 -> 4!
    const cancelRes = await customer.request('/api/orders/' + order1Num + '/cancel', { method: 'POST' });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.order.status, 'cancelled');
    assert.equal(cancelRes.json.order.stockReserved, false);

    pCheck = await customer.request('/api/products/' + productSlug);
    assert.equal(pCheck.json.product.colors[0].stock, 4, 'Cancelling order must restore shade stock');

    // Place a second order, admin dispatches with trackingNumber, customer cannot cancel dispatched order
    await customer.request('/api/cart/items', { method: 'POST', body: { id: productSlug, color: 'Cream Ivory', cut: '4.5 Metres', qty: 1 } });
    const checkout2 = await customer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Ayesha Khan', phone: '03001234567', address: 'House 14, Gulberg', city: 'Lahore', payment: 'Cash on Delivery' }
    });
    assert.equal(checkout2.status, 201);
    const order2Num = checkout2.json.order.orderNumber;

    const dispatchRes = await admin.request('/api/admin/orders/' + order2Num + '/status', {
      method: 'PATCH',
      body: { status: 'dispatched', trackingNumber: 'LEP-887766', courier: 'Leopards Express' }
    });
    assert.equal(dispatchRes.status, 200);
    assert.equal(dispatchRes.json.order.trackingNumber, 'LEP-887766');

    const cancelDispatched = await customer.request('/api/orders/' + order2Num + '/cancel', { method: 'POST' });
    assert.equal(cancelDispatched.status, 409);

    // Admin cancels dispatched order -> restores stock (3 -> 4)
    const adminCancel = await admin.request('/api/admin/orders/' + order2Num + '/status', {
      method: 'PATCH',
      body: { status: 'cancelled' }
    });
    assert.equal(adminCancel.status, 200);
    pCheck = await customer.request('/api/products/' + productSlug);
    assert.equal(pCheck.json.product.colors[0].stock, 4);

    // 6. Orphan upload cleanup when image replaced/product deleted (never deletes static /images/*)
    await admin.request('/api/admin/products/' + pub2.json.product.slug, { method: 'DELETE' });
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'images', 'lg-fabric-latha.jpg')), 'Built-in studio image must remain untouched');
    assert.ok(fs.existsSync(uploadedFilePath), 'Still referenced by draft & pub1');
    await admin.request('/api/admin/products/' + pub1.json.product.slug, { method: 'DELETE' });
    await admin.request('/api/admin/products/' + (await admin.request('/api/admin/products')).json.products[0].slug, { method: 'DELETE' });
    assert.ok(!fs.existsSync(uploadedFilePath), 'Unreferenced upload file must be deleted from disk');
  } finally {
    await srv.close();
  }
});

test('Password reset flow, session fixation defense, CSRF guard, NoSQL sanitization & Mongo rate limits', async () => {
  await clearDatabase();
  const capturedResets = [];
  const srv = await startTestApp({
    authRateLimitMax: 7,
    onPasswordResetToken: (info) => capturedResets.push(info)
  });

  try {
    const buyer = createClient(srv.baseUrl);
    await buyer.request('/api/auth/signup', {
      method: 'POST',
      body: { name: 'Zainab Tariq', email: 'zainab@example.com', phone: '03019876543', password: 'InitialPass!2026' }
    });
    const sessionBeforeReset = buyer.getCookie('lg_sid');

    // Request password reset
    const forgotRes = await buyer.request('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: 'zainab@example.com' }
    });
    assert.equal(forgotRes.status, 200);
    assert.equal(capturedResets.length, 1);

    const token = capturedResets[0].token;
    const resetRes = await buyer.request('/api/auth/reset-password', {
      method: 'POST',
      body: { token, password: 'UpdatedPass!2026' }
    });
    assert.equal(resetRes.status, 200);

    // Old pre-reset cookie invalidated
    const oldSessionClient = createClient(srv.baseUrl);
    oldSessionClient.setCookieRaw('lg_sid', sessionBeforeReset);
    const meOld = await oldSessionClient.request('/api/auth/me');
    assert.equal(meOld.json.user, null);

    // Token cannot be reused
    const reuseRes = await buyer.request('/api/auth/reset-password', {
      method: 'POST',
      body: { token, password: 'AnotherPass!2026' }
    });
    assert.equal(reuseRes.status, 400);

    // New password authenticates cleanly
    const newPassRes = await createClient(srv.baseUrl).request('/api/auth/signin', {
      method: 'POST',
      body: { email: 'zainab@example.com', password: 'UpdatedPass!2026' }
    });
    assert.equal(newPassRes.status, 200);

    // Cross-origin mutation rejected
    const csrfRes = await createClient(srv.baseUrl).request('/api/newsletter', {
      method: 'POST',
      headers: { Origin: 'https://evil-attacker.example' },
      body: { email: 'victim@example.com' }
    });
    assert.equal(csrfRes.status, 403);

    // NoSQL injection sanitized
    const nosqlRes = await createClient(srv.baseUrl).request('/api/auth/signin', {
      method: 'POST',
      body: { email: { $gt: '' }, password: { $ne: '' } }
    });
    assert.equal(nosqlRes.status, 401);

    // Auth rate limit backed by MongoDB triggers 429 cleanly
    const rlClient = createClient(srv.baseUrl);
    await rlClient.request('/api/auth/signin', { method: 'POST', body: { email: 'z@b.com', password: 'wrong' } });
    const limited = await rlClient.request('/api/auth/signin', { method: 'POST', body: { email: 'z@b.com', password: 'wrong' } });
    assert.equal(limited.status, 429);
    const hitDocs = await RateLimitHit.countDocuments();
    assert.ok(hitDocs > 0, 'Expected rate limit hits persisted in MongoDB');
  } finally {
    await srv.close();
  }
});

test('SEO sitemap product URLs, cut price surcharges, advance payment tracking, lookup masking & welcome promos', async () => {
  await clearDatabase();
  const capturedOrderEmails = [];
  const srv = await startTestApp({
    onOrderEmail: (info) => capturedOrderEmails.push(info)
  });

  try {
    const admin = createClient(srv.baseUrl);
    const buyer = createClient(srv.baseUrl);
    const regularPromoBuyer = createClient(srv.baseUrl);
    const stranger = createClient(srv.baseUrl);

    const setupOk = await admin.request('/api/admin/setup', {
      method: 'POST',
      body: { name: 'Owner', email: 'owner@libasgallery.pk', password: 'StrongAdminPass!2026' }
    });
    assert.equal(setupOk.status, 201);

    // Product with cutPriceAdjustments
    const prodRes = await admin.request('/api/admin/products', {
      method: 'POST',
      body: {
        title: 'Royal Charcoal Karandi',
        subtitle: 'Winter Edition · Unstitched',
        category: 'winter',
        price: 5000,
        cutPriceAdjustments: { '4.5 Metres': 300, '5.0 Metres': 650 },
        colors: [{ name: 'Charcoal', hex: '#2B2B2B', sku: 'LG-CHR-01', stock: 10 }],
        images: ['/images/lg-fabric-latha.jpg'],
        status: 'published'
      }
    });
    assert.equal(prodRes.status, 201);
    const slug = prodRes.json.product.slug;
    assert.equal(prodRes.json.product.cutPriceAdjustments['4.5 Metres'], 300);

    // Dynamic sitemap includes published product URL
    const sitemapRes = await buyer.request('/sitemap.xml');
    assert.equal(sitemapRes.status, 200);
    assert.ok(sitemapRes.text.includes('/product?id=' + slug), 'Expected published product in sitemap.xml');

    // Create normal promo vs newsletter-welcome promo
    await admin.request('/api/admin/promos', {
      method: 'POST',
      body: { code: 'REG15', discountPercent: 15, isNewsletterWelcome: false }
    });
    await admin.request('/api/admin/promos', {
      method: 'POST',
      body: { code: 'WELCOME10', discountPercent: 10, isNewsletterWelcome: true }
    });

    // Cut surcharge applies dynamically in cart
    const addCartRes = await buyer.request('/api/cart/items', {
      method: 'POST',
      body: { id: slug, color: 'Charcoal', cut: '4.5 Metres', qty: 2 }
    });
    assert.equal(addCartRes.status, 201);
    assert.equal(addCartRes.json.cart.items[0].price, 5300);
    assert.equal(addCartRes.json.cart.subtotal, 10600);

    // Newsletter subscription applies ONLY active isNewsletterWelcome promo
    const newsRes = await buyer.request('/api/newsletter', {
      method: 'POST',
      body: { email: 'bilal@example.com' }
    });
    assert.equal(newsRes.status, 201);
    assert.equal(newsRes.json.code, 'WELCOME10');
    assert.equal(newsRes.json.cart.promoCode, 'WELCOME10');
    assert.equal(newsRes.json.cart.discount, 1060);
    assert.equal(newsRes.json.cart.total, 9540);

    // Existing session promo is NOT overwritten by newsletter signup
    await regularPromoBuyer.request('/api/cart/items', {
      method: 'POST',
      body: { id: slug, color: 'Charcoal', cut: '4.0 Metres', qty: 1 }
    });
    const regApply = await regularPromoBuyer.request('/api/cart/promo', { method: 'POST', body: { code: 'REG15' } });
    assert.equal(regApply.status, 200);
    const keepRegRes = await regularPromoBuyer.request('/api/newsletter', {
      method: 'POST',
      body: { email: 'vip@example.com' }
    });
    assert.equal(keepRegRes.status, 201);
    assert.equal(keepRegRes.json.cart.promoCode, 'REG15');

    // Advance payment validation & short phone rejection
    const badPhoneOrder = await buyer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Bilal Ahmed', email: 'bilal@example.com', phone: '0300123', address: 'House 22, F-10/3', city: 'Islamabad', payment: 'JazzCash', paymentReference: 'TID-99887766' }
    });
    assert.equal(badPhoneOrder.status, 400);

    const missingRefOrder = await buyer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Bilal Ahmed', email: 'bilal@example.com', phone: '03001122334', address: 'House 22, F-10/3', city: 'Islamabad', payment: 'JazzCash' }
    });
    assert.equal(missingRefOrder.status, 400);

    const jazzOrder = await buyer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Bilal Ahmed', email: 'bilal@example.com', phone: '03001122334', address: 'House 22, F-10/3', city: 'Islamabad', payment: 'JazzCash', paymentReference: 'TID-99887766' }
    });
    assert.equal(jazzOrder.status, 201);
    assert.equal(jazzOrder.json.order.paymentStatus, 'awaiting_verification');
    assert.equal(jazzOrder.json.order.paymentReference, 'TID-99887766');
    assert.equal(capturedOrderEmails.length, 1);
    assert.equal(capturedOrderEmails[0].to, 'bilal@example.com');
    assert.equal(capturedOrderEmails[0].orderNumber, jazzOrder.json.order.orderNumber);

    // COD order auto-marks paid when delivered
    const codOrder = await regularPromoBuyer.request('/api/orders', {
      method: 'POST',
      body: { name: 'SanaTariq', email: 'vip@example.com', phone: '03009988776', address: '19-B Gulberg', city: 'Lahore', payment: 'Cash on Delivery' }
    });
    assert.equal(codOrder.status, 201);
    assert.equal(codOrder.json.order.paymentStatus, 'cod_pending');

    // Admin paymentStatus verification & COD auto-paid on delivery
    const markPaidRes = await admin.request('/api/admin/orders/' + jazzOrder.json.order.orderNumber + '/status', {
      method: 'PATCH',
      body: { paymentStatus: 'paid' }
    });
    assert.equal(markPaidRes.status, 200);
    assert.equal(markPaidRes.json.order.paymentStatus, 'paid');

    const deliverCodRes = await admin.request('/api/admin/orders/' + codOrder.json.order.orderNumber + '/status', {
      method: 'PATCH',
      body: { status: 'delivered' }
    });
    assert.equal(deliverCodRes.status, 200);
    assert.equal(deliverCodRes.json.order.paymentStatus, 'paid');

    // Admin dashboard orders pagination (limit clamped to 10..200)
    const dashPage = await admin.request('/api/admin/dashboard?ordersPage=1&ordersLimit=10');
    assert.equal(dashPage.status, 200);
    assert.equal(dashPage.json.orders.length, 2);
    assert.deepEqual(dashPage.json.ordersPagination, { page: 1, limit: 10, total: 2, pages: 1 });
    const dashEmptyPage = await admin.request('/api/admin/dashboard?ordersPage=2&ordersLimit=10');
    assert.equal(dashEmptyPage.status, 200);
    assert.equal(dashEmptyPage.json.orders.length, 0);

    // Unauthenticated order lookup: rejects short phone & masks PII
    const shortLookup = await stranger.request('/api/orders/lookup', {
      method: 'POST',
      body: { orderNumber: jazzOrder.json.order.orderNumber, phone: '122334' }
    });
    assert.equal(shortLookup.status, 400);

    const guestLookup = await stranger.request('/api/orders/lookup', {
      method: 'POST',
      body: { orderNumber: jazzOrder.json.order.orderNumber, phone: '03001122334' }
    });
    assert.equal(guestLookup.status, 200);
    assert.ok(guestLookup.json.order.address.includes('***'), 'Unauthenticated lookup must mask street address');
    assert.equal(guestLookup.json.order.customerEmail, undefined);
    assert.equal(guestLookup.json.order.sessionSid, undefined);
    assert.equal(guestLookup.json.order.userId, undefined);
  } finally {
    await srv.close();
  }
});

test('Payment receiving details (.env fallback, Admin customization, reset to .env & disabled method guard)', async () => {
  await clearDatabase();
  const srv = await startTestApp({
    paymentEnv: {
      PAYMENT_COD_ENABLED: 'true',
      PAYMENT_JAZZCASH_ENABLED: 'true',
      PAYMENT_JAZZCASH_TITLE: 'Libas Gallery Env',
      PAYMENT_JAZZCASH_NUMBER: '03009990000',
      PAYMENT_BANK_ENABLED: 'false',
      PAYMENT_INSTRUCTIONS: 'Send payment to wallet and enter TID'
    }
  });

  try {
    const admin = createClient(srv.baseUrl);
    const buyer = createClient(srv.baseUrl);

    const bootEnv = await buyer.request('/api/bootstrap');
    assert.equal(bootEnv.status, 200);
    const paEnv = bootEnv.json.settings.paymentAccounts;
    assert.equal(paEnv.codEnabled, true);
    assert.deepEqual(paEnv.jazzcash, { enabled: true, title: 'Libas Gallery Env', number: '03009990000' });
    assert.equal(paEnv.bankTransfer.enabled, false);
    assert.equal(paEnv.bankTransfer.iban, '');
    assert.equal(paEnv.instructions, 'Send payment to wallet and enter TID');

    const setupRes = await admin.request('/api/admin/setup', {
      method: 'POST',
      body: { name: 'Owner', email: 'owner@libasgallery.pk', password: 'StrongAdminPass!2026' }
    });
    assert.equal(setupRes.status, 201);

    const prodRes = await admin.request('/api/admin/products', {
      method: 'POST',
      body: {
        title: 'Heritage Ivory Boski',
        subtitle: '4.5 Metres Unstitched',
        category: 'boski',
        price: 7500,
        colors: [{ name: 'Ivory', hex: '#ECE5D5', sku: 'LG-BOS-9', stock: 10 }],
        images: ['/images/lg-fabric-boski.jpg'],
        status: 'published'
      }
    });
    assert.equal(prodRes.status, 201);

    await buyer.request('/api/cart/items', {
      method: 'POST',
      body: { id: prodRes.json.product.slug, color: 'Ivory', cut: '4.5 Metres', qty: 1 }
    });

    // Bank Transfer is disabled in env -> rejected
    const disabledAttempt = await buyer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Hamza Raza', phone: '03001234567', address: '12-C Model Town', city: 'Lahore', payment: 'Bank Transfer', paymentReference: 'IBFT-5566' }
    });
    assert.equal(disabledAttempt.status, 400);

    // Admin dashboard surfaces .env defaults cleanly
    const dashEnv = await admin.request('/api/admin/dashboard');
    assert.equal(dashEnv.status, 200);
    assert.equal(dashEnv.json.settings.paymentSettings.source, 'env');
    assert.equal(dashEnv.json.settings.paymentSettings.jazzcashNumber, '03009990000');

    // Disabling ALL payment methods must fail
    const noneEnabled = await admin.request('/api/admin/settings', {
      method: 'PUT',
      body: {
        freeDeliveryThreshold: 10000,
        flatDeliveryFee: 250,
        paymentSettings: { codEnabled: false, jazzcashEnabled: false, easypaisaEnabled: false, bankEnabled: false }
      }
    });
    assert.equal(noneEnabled.status, 400);

    // Admin customizes payment receiving details live
    const updatePay = await admin.request('/api/admin/settings', {
      method: 'PUT',
      body: {
        freeDeliveryThreshold: 12000,
        flatDeliveryFee: 250,
        paymentSettings: {
          codEnabled: true,
          jazzcashEnabled: false,
          jazzcashTitle: '',
          jazzcashNumber: '',
          easypaisaEnabled: true,
          easypaisaTitle: 'Libas EP',
          easypaisaNumber: '03451112233',
          bankEnabled: true,
          bankName: 'Meezan Bank',
          bankAccountTitle: 'Libas Atelier',
          bankAccountNumber: '0123456789',
          bankIban: 'PK00MEZN0001234567',
          paymentInstructions: 'Share screenshot on WhatsApp'
        }
      }
    });
    assert.equal(updatePay.status, 200);
    assert.equal(updatePay.json.settings.paymentSettings.source, 'admin');
    assert.equal(updatePay.json.settings.paymentSettings.easypaisaNumber, '03451112233');

    const bootCustom = await buyer.request('/api/bootstrap');
    const paCustom = bootCustom.json.settings.paymentAccounts;
    assert.equal(paCustom.jazzcash.enabled, false);
    assert.equal(paCustom.jazzcash.number, '');
    assert.equal(paCustom.easypaisa.enabled, true);
    assert.equal(paCustom.easypaisa.number, '03451112233');
    assert.equal(paCustom.bankTransfer.enabled, true);
    assert.equal(paCustom.bankTransfer.iban, 'PK00MEZN0001234567');

    // Disabled JazzCash now rejected; active Easypaisa succeeds
    const jcRejected = await buyer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Hamza Raza', phone: '03001234567', address: '12-C Model Town', city: 'Lahore', payment: 'JazzCash', paymentReference: 'JC-1111' }
    });
    assert.equal(jcRejected.status, 400);

    const epOk = await buyer.request('/api/orders', {
      method: 'POST',
      body: { name: 'Hamza Raza', phone: '03001234567', address: '12-C Model Town', city: 'Lahore', payment: 'Easypaisa', paymentReference: 'EP-887766' }
    });
    assert.equal(epOk.status, 201);
    assert.equal(epOk.json.order.paymentMethod, 'Easypaisa');

    // Reset to .env defaults restores JazzCash & hides Bank Transfer
    const resetRes = await admin.request('/api/admin/settings', {
      method: 'PUT',
      body: { freeDeliveryThreshold: 10000, flatDeliveryFee: 250, resetPaymentToEnv: true }
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.json.settings.paymentSettings.source, 'env');
    assert.equal(resetRes.json.settings.paymentSettings.jazzcashNumber, '03009990000');

    const bootReset = await buyer.request('/api/bootstrap');
    assert.equal(bootReset.json.settings.paymentAccounts.jazzcash.enabled, true);
    assert.equal(bootReset.json.settings.paymentAccounts.jazzcash.number, '03009990000');
    assert.equal(bootReset.json.settings.paymentAccounts.bankTransfer.enabled, false);
  } finally {
    await srv.close();
  }
});
