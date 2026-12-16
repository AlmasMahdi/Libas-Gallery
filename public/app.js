(function () {
  'use strict';

  const state = {
    products: [],
    policies: {},
    settings: {
      brandName: 'Libas Gallery',
      freeDeliveryThreshold: 10000,
      flatDeliveryFee: 250
    },
    cart: {
      items: [],
      subtotal: 0,
      delivery: 0,
      discount: 0,
      promoCode: '',
      total: 0,
      count: 0,
      freeDeliveryThreshold: 10000,
      flatDeliveryFee: 250,
      note: ''
    },
    user: null,
    orders: [],
    booted: false
  };

  let bootPromise = null;
  let noteTimer = null;
  let lastFocusedEl = null;

  function getUnitPrice(product, cut) {
    const base = Math.max(1, Number(product && product.price) || 0);
    const adj = product && product.cutPriceAdjustments;
    if (!adj || !cut) return base;
    return Math.max(1, Math.round(base + (Number(adj[cut]) || 0)));
  }

  function rememberFocusTrigger() {
    if (document.activeElement && document.activeElement !== document.body) {
      lastFocusedEl = document.activeElement;
    }
  }

  function getActiveOverlayDialog() {
    const ids = ['lg-search-modal', 'lg-bag-drawer', 'lg-mobile-drawer', 'lg-info-modal', 'lg-track-modal'];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && !el.classList.contains('hidden')) return el;
    }
    return null;
  }

  async function api(path, options) {
    const opts = Object.assign(
      {
        method: 'GET',
        credentials: 'same-origin',
        headers: {}
      },
      options || {}
    );
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }

    const res = await fetch(path, opts);
    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      data = {};
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: data.error || 'Request failed.', data };
    }
    return Object.assign({ ok: true, status: res.status }, data);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatPKR(num) {
    const n = Number(num) || 0;
    return 'PKR ' + n.toLocaleString('en-US');
  }

  function getProductById(id) {
    return state.products.find((p) => p.id === id || p.slug === id) || null;
  }

  function syncBagBadges() {
    const count = Number(state.cart.count) || 0;
    document.querySelectorAll('#bag-count, [data-bag-count]').forEach((badge) => {
      badge.textContent = String(count);
      if (count > 0) {
        badge.classList.remove('hidden');
        badge.classList.add('flex');
      } else {
        badge.classList.add('hidden');
        badge.classList.remove('flex');
      }
    });
  }

  function updateCartState(cartData) {
    if (!cartData) return;
    state.cart = cartData;
    syncBagBadges();
    renderBagDrawerBody();
    if (typeof window.__onCartUpdated === 'function') {
      window.__onCartUpdated(state.cart);
    }
  }

  function ensureBoot() {
    if (bootPromise) return bootPromise;
    bootPromise = api('/api/bootstrap').then((res) => {
      if (res.ok) {
        state.products = Array.isArray(res.products) ? res.products : [];
        state.policies = res.policies || {};
        if (res.settings) state.settings = res.settings;
        if (res.cart) state.cart = res.cart;
        state.user = res.user || null;
      }
      state.booted = true;
      const annEl = document.getElementById('announcement-text');
      if (annEl && state.settings) {
        const thresh = Number(state.settings.freeDeliveryThreshold) || 0;
        const pa = state.settings.paymentAccounts || {};
        const payCopy = pa.codEnabled === false
          ? 'Advance transfer (JazzCash · Easypaisa · IBFT) across '
          : 'Cash on delivery across ';
        annEl.textContent = thresh > 0
          ? 'Free delivery over ' + formatPKR(thresh) + ' · ' + payCopy + (state.settings.supportCity || 'Pakistan')
          : 'Nationwide shipping · ' + payCopy + (state.settings.supportCity || 'Pakistan');
      }
      syncBagBadges();
      renderAccountMenu();
      renderBagDrawerBody();
      return state;
    });
    return bootPromise;
  }

  function onReady(fn) {
    const run = () => ensureBoot().then(() => fn(state));
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run);
    } else {
      run();
    }
  }

  async function fetchProducts(params) {
    const qs = new URLSearchParams();
    if (params && params.category && params.category !== 'all') qs.set('category', params.category);
    if (params && params.q) qs.set('q', params.q);
    if (params && params.sort) qs.set('sort', params.sort);
    if (params && params.inStock) qs.set('inStock', '1');
    if (params && params.page) qs.set('page', String(params.page));
    if (params && params.limit) qs.set('limit', String(params.limit));
    const query = qs.toString();
    const res = await api('/api/products' + (query ? '?' + query : ''));
    return res.ok ? res : { products: [], total: 0, page: 1, pages: 1, limit: 24, counts: { all: 0, 'wash-wear': 0, winter: 0, cotton: 0, boski: 0 } };
  }

  async function fetchProduct(id) {
    const res = await api('/api/products/' + encodeURIComponent(id));
    return res.ok ? res : null;
  }

  async function addItemToCart(options) {
    const payload = typeof options === 'string' ? { id: options } : (options || {});
    const res = await api('/api/cart/items', { method: 'POST', body: payload });
    if (!res.ok) {
      showToast(res.error || 'Could not add item to bag.');
      return res;
    }
    updateCartState(res.cart);
    const a = res.added;
    showToast(
      a.title + ' (' + a.color + ', ' + a.cut + ') — ' + formatPKR(a.price) + ' added to bag.',
      { label: 'View Bag', href: 'cart.html' }
    );
    return res;
  }

  async function updateCartItemQty(index, delta) {
    const res = await api('/api/cart/items/' + index, {
      method: 'PATCH',
      body: { delta }
    });
    if (!res.ok) {
      showToast(res.error || 'Could not update quantity.');
      return res;
    }
    updateCartState(res.cart);
    return res;
  }

  async function removeCartItem(index) {
    const res = await api('/api/cart/items/' + index, { method: 'DELETE' });
    if (res.ok) updateCartState(res.cart);
    return res;
  }

  async function applyPromo(code) {
    const res = await api('/api/cart/promo', { method: 'POST', body: { code } });
    if (res.ok) updateCartState(res.cart);
    return res;
  }

  async function clearPromo() {
    const res = await api('/api/cart/promo', { method: 'DELETE' });
    if (res.ok) updateCartState(res.cart);
    return res;
  }

  function setNote(note) {
    state.cart.note = String(note || '');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      api('/api/cart/note', { method: 'PUT', body: { note: state.cart.note } });
    }, 250);
  }

  async function fetchOrders(status) {
    const qs = status && status !== 'all' ? '?status=' + encodeURIComponent(status) : '';
    const res = await api('/api/orders' + qs);
    if (res.ok) {
      state.orders = res.orders || [];
      return res;
    }
    return {
      ok: false,
      status: res.status,
      error: res.error,
      orders: [],
      counts: { all: 0, pending: 0, dispatched: 0, delivered: 0 }
    };
  }

  async function lookupOrder(orderNumber, phone) {
    return api('/api/orders/lookup', {
      method: 'POST',
      body: { orderNumber, phone }
    });
  }

  async function fetchOrderById(orderId) {
    if (!orderId) return { ok: false, error: 'Missing order ID.' };
    return api('/api/orders/' + encodeURIComponent(orderId));
  }

  async function placeOrder(details) {
    const res = await api('/api/orders', { method: 'POST', body: details });
    if (res.ok) {
      state.cart = {
        items: [],
        subtotal: 0,
        delivery: 0,
        discount: 0,
        promoCode: '',
        total: 0,
        count: 0,
        freeDeliveryThreshold: state.settings.freeDeliveryThreshold,
        flatDeliveryFee: state.settings.flatDeliveryFee,
        note: ''
      };
      syncBagBadges();
    }
    return res;
  }

  async function reorderOrder(orderId) {
    const res = await api('/api/orders/' + encodeURIComponent(orderId) + '/reorder', { method: 'POST' });
    if (!res.ok) {
      showToast(res.error || 'Could not reorder items.');
      return res;
    }
    updateCartState(res.cart);
    openBagDrawer();
    showToast('Order #' + res.order.id + ' items added to your bag.');
    return res;
  }

  async function registerUser(data) {
    const res = await api('/api/auth/signup', { method: 'POST', body: data });
    if (res.ok) {
      state.user = res.user;
      renderAccountMenu();
    }
    return res;
  }

  async function signInUser(email, password) {
    const res = await api('/api/auth/signin', { method: 'POST', body: { email, password } });
    if (res.ok) {
      state.user = res.user;
      renderAccountMenu();
    }
    return res;
  }

  async function signOut() {
    await api('/api/auth/signout', { method: 'POST' });
    state.user = null;
    closeAccountMenu();
    closeOverlays();
    renderAccountMenu();
    showToast('Signed out of your Libas Gallery account.');
    if (typeof window.__onAuthChange === 'function') {
      window.__onAuthChange(null);
    }
  }

  async function forgotPassword(email) {
    return api('/api/auth/forgot-password', { method: 'POST', body: { email } });
  }

  async function resetPassword(token, password) {
    return api('/api/auth/reset-password', { method: 'POST', body: { token, password } });
  }

  async function updateProfile(details) {
    const res = await api('/api/auth/profile', { method: 'PATCH', body: details });
    if (res.ok && res.user) {
      state.user = res.user;
      renderAccountMenu();
    }
    return res;
  }

  async function cancelOrder(orderId) {
    return api('/api/orders/' + encodeURIComponent(orderId) + '/cancel', { method: 'POST' });
  }

  async function subscribeNewsletter(email) {
    const res = await api('/api/newsletter', { method: 'POST', body: { email } });
    if (res.ok && res.cart) {
      updateCartState(res.cart);
    }
    return res;
  }

  function showToast(msg, action) {
    const toast = document.getElementById('toast');
    const toastMsg = document.getElementById('toast-message');
    if (!toast || !toastMsg) return;

    let actionBtn = document.getElementById('toast-action');
    if (!actionBtn && toast) {
      toast.className = 'hidden fixed bottom-gutter-lg right-gutter-lg z-50 bg-primary text-on-primary px-gutter-lg py-gutter-md border border-outline-variant max-w-sm shadow-none';
      const inner = document.createElement('div');
      inner.className = 'flex items-center justify-between gap-gutter-md';
      toastMsg.parentNode.insertBefore(inner, toastMsg);
      inner.appendChild(toastMsg);
      actionBtn = document.createElement('a');
      actionBtn.id = 'toast-action';
      actionBtn.className = 'hidden font-label text-label-md uppercase text-secondary-container underline underline-offset-4 whitespace-nowrap hover:text-on-primary';
      inner.appendChild(actionBtn);
    }

    toastMsg.textContent = msg;
    if (actionBtn) {
      if (action && action.href) {
        actionBtn.textContent = action.label || 'View';
        actionBtn.href = action.href;
        actionBtn.classList.remove('hidden');
      } else {
        actionBtn.classList.add('hidden');
      }
    }

    toast.classList.remove('hidden', 'lg-toast-enter');
    void toast.offsetWidth;
    toast.classList.add('lg-toast-enter');
    clearTimeout(window.__toastTimer);
    window.__toastTimer = setTimeout(() => {
      toast.classList.add('hidden');
      toast.classList.remove('lg-toast-enter');
    }, 3500);
  }

  let revealObserver = null;

  function revealElementNow(el) {
    const delay = parseInt(el.getAttribute('data-reveal-delay'), 10);
    if (delay > 0) {
      el.style.transitionDelay = Math.min(delay, 360) + 'ms';
    }
    el.classList.add('lg-revealed');
    if (delay > 0) {
      setTimeout(() => {
        el.style.transitionDelay = '';
      }, delay + 700);
    }
  }

  function observeReveals(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const targets = scope.querySelectorAll('[data-reveal]:not(.lg-revealed)');
    if (!targets.length) return;

    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof IntersectionObserver !== 'function') {
      targets.forEach(revealElementNow);
      return;
    }

    if (!revealObserver) {
      revealObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              revealElementNow(entry.target);
              revealObserver.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.06, rootMargin: '0px 0px -24px 0px' }
      );
    }

    const vh = window.innerHeight || 800;
    targets.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < vh * 0.96 && rect.bottom > 0) {
        revealElementNow(el);
      } else {
        revealObserver.observe(el);
      }
    });
  }

  function setupMotion() {
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) {
      document.documentElement.classList.add('lg-anim');
    }
    observeReveals(document);
  }

  function injectSharedOverlays() {
    if (document.getElementById('lg-overlays-root')) return;
    if (document.body.dataset.minimalShell === 'true') return;

    const root = document.createElement('div');
    root.id = 'lg-overlays-root';
    root.innerHTML = [
      '<div id="lg-search-modal" role="dialog" aria-modal="true" aria-labelledby="lg-search-heading" class="hidden fixed inset-0 z-50 bg-primary/60 backdrop-blur-[1px] items-start justify-center pt-16 sm:pt-24 px-gutter-md">',
      '  <div class="lg-modal-panel w-full max-w-2xl bg-surface border border-outline-variant p-gutter-lg lg:p-gutter-xl flex flex-col gap-gutter-lg max-h-[80vh] overflow-hidden">',
      '    <div class="flex items-center justify-between gap-gutter-md pb-gutter-md border-b border-outline-variant">',
      '      <div>',
      '        <p class="font-label text-label-md uppercase text-secondary">Search the Shelf</p>',
      '        <h2 id="lg-search-heading" class="font-headline text-headline-sm text-on-surface">Find Your Fabric</h2>',
      '      </div>',
      '      <button type="button" onclick="LibasStore.closeOverlays()" aria-label="Close search" class="w-10 h-10 inline-flex items-center justify-center text-on-surface hover:text-secondary">',
      '        <span class="material-symbols-outlined text-title-md">close</span>',
      '      </button>',
      '    </div>',
      '    <form onsubmit="LibasStore.submitSearch(event)" class="flex gap-gutter-sm">',
      '      <input id="lg-search-input" type="search" oninput="LibasStore.renderSearchResults(this.value)" placeholder="Search Wash &amp; Wear, Cotton, Winter, Boski..." class="flex-1 bg-surface-container-lowest border border-outline-variant rounded-none px-gutter-md py-gutter-sm font-body text-body-md text-on-surface placeholder:text-outline focus:border-primary focus:ring-0">',
      '      <button type="submit" class="bg-primary text-on-primary px-gutter-lg py-gutter-sm font-label text-label-md uppercase tracking-widest hover:bg-primary-container transition-colors">Search</button>',
      '    </form>',
      '    <div class="flex flex-wrap gap-gutter-xs">',
      '      <a href="catalog.html?category=wash-wear" class="border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-xs font-label text-label-md uppercase text-on-surface hover:border-primary transition-colors">Wash &amp; Wear</a>',
      '      <a href="catalog.html?category=winter" class="border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-xs font-label text-label-md uppercase text-on-surface hover:border-primary transition-colors">Winter</a>',
      '      <a href="catalog.html?category=cotton" class="border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-xs font-label text-label-md uppercase text-on-surface hover:border-primary transition-colors">Cotton &amp; Latha</a>',
      '      <a href="catalog.html?category=boski" class="border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-xs font-label text-label-md uppercase text-on-surface hover:border-primary transition-colors">Boski-Finished</a>',
      '    </div>',
      '    <div id="lg-search-results" class="flex-1 overflow-y-auto divide-y divide-outline-variant border-t border-outline-variant"></div>',
      '  </div>',
      '</div>',

      '<div id="lg-bag-drawer" role="dialog" aria-modal="true" aria-labelledby="lg-bag-heading" class="hidden fixed inset-0 z-50 bg-primary/60 justify-end">',
      '  <div class="lg-drawer-right w-full max-w-md bg-surface border-l border-outline-variant h-full flex flex-col justify-between">',
      '    <div class="p-gutter-lg border-b border-outline-variant flex items-center justify-between">',
      '      <div>',
      '        <p class="font-label text-label-md uppercase text-secondary">Your Selection</p>',
      '        <h2 id="lg-bag-heading" class="font-headline text-headline-md text-on-surface">Shopping Bag</h2>',
      '      </div>',
      '      <button type="button" onclick="LibasStore.closeOverlays()" aria-label="Close shopping bag" class="w-10 h-10 inline-flex items-center justify-center text-on-surface hover:text-secondary">',
      '        <span class="material-symbols-outlined text-title-md">close</span>',
      '      </button>',
      '    </div>',
      '    <div id="lg-bag-banner" class="bg-surface-container-low border-b border-outline-variant px-gutter-lg py-gutter-sm font-body text-body-md text-on-surface"></div>',
      '    <div id="lg-bag-items" class="flex-1 overflow-y-auto px-gutter-lg divide-y divide-outline-variant"></div>',
      '    <div id="lg-bag-footer" class="p-gutter-lg bg-surface-container-low border-t border-outline-variant flex flex-col gap-gutter-md"></div>',
      '  </div>',
      '</div>',

      '<div id="lg-mobile-drawer" role="dialog" aria-modal="true" aria-label="Mobile navigation" class="hidden fixed inset-0 z-50 bg-primary/60 justify-start">',
      '  <div class="lg-drawer-left w-80 max-w-[85vw] bg-surface border-r border-outline-variant h-full flex flex-col justify-between p-gutter-lg">',
      '    <div class="flex flex-col gap-gutter-lg">',
      '      <div class="flex items-center justify-between pb-gutter-md border-b border-outline-variant">',
      '        <a href="home.html" class="font-headline text-headline-sm text-on-surface tracking-wide">LIBAS GALLERY</a>',
      '        <button type="button" onclick="LibasStore.closeOverlays()" aria-label="Close menu" class="w-10 h-10 inline-flex items-center justify-center text-on-surface hover:text-secondary">',
      '          <span class="material-symbols-outlined text-title-md">close</span>',
      '        </button>',
      '      </div>',
      '      <nav class="flex flex-col gap-gutter-md">',
      '        <a href="home.html#new-arrivals" onclick="LibasStore.closeOverlays()" class="font-label text-label-lg uppercase text-on-surface hover:text-secondary">New Arrivals</a>',
      '        <a href="catalog.html" class="font-label text-label-lg uppercase text-on-surface hover:text-secondary">All Fabrics</a>',
      '        <a href="catalog.html?category=wash-wear" class="font-body text-body-md text-on-surface-variant hover:text-on-surface pl-gutter-sm">Wash &amp; Wear</a>',
      '        <a href="catalog.html?category=winter" class="font-body text-body-md text-on-surface-variant hover:text-on-surface pl-gutter-sm">Winter Collection</a>',
      '        <a href="catalog.html?category=cotton" class="font-body text-body-md text-on-surface-variant hover:text-on-surface pl-gutter-sm">Cotton &amp; Latha</a>',
      '        <a href="catalog.html?category=boski" class="font-body text-body-md text-on-surface-variant hover:text-on-surface pl-gutter-sm">Boski-Finished</a>',
      '        <a href="home.html#our-story" onclick="LibasStore.closeOverlays()" class="font-label text-label-lg uppercase text-on-surface hover:text-secondary pt-gutter-sm border-t border-outline-variant">Our Story</a>',
      '        <a href="cart.html" class="font-label text-label-lg uppercase text-on-surface hover:text-secondary">Shopping Bag</a>',
      '        <a href="history.html" class="font-label text-label-lg uppercase text-on-surface hover:text-secondary">Order History</a>',
      '      </nav>',
      '    </div>',
      '    <div id="lg-mobile-account" class="pt-gutter-md border-t border-outline-variant"></div>',
      '  </div>',
      '</div>',

      '<div id="lg-info-modal" role="dialog" aria-modal="true" aria-labelledby="lg-info-title" class="hidden fixed inset-0 z-50 bg-primary/60 items-center justify-center p-gutter-md">',
      '  <div class="lg-modal-panel w-full max-w-lg bg-surface border border-outline-variant p-gutter-lg lg:p-gutter-xl flex flex-col gap-gutter-md">',
      '    <div class="flex items-start justify-between gap-gutter-md pb-gutter-sm border-b border-outline-variant">',
      '      <div>',
      '        <p id="lg-info-eyebrow" class="font-label text-label-md uppercase text-secondary"></p>',
      '        <h2 id="lg-info-title" class="font-headline text-headline-md text-on-surface"></h2>',
      '      </div>',
      '      <button type="button" onclick="LibasStore.closeOverlays()" aria-label="Close modal" class="w-10 h-10 inline-flex items-center justify-center text-on-surface hover:text-secondary">',
      '        <span class="material-symbols-outlined text-title-md">close</span>',
      '      </button>',
      '    </div>',
      '    <div id="lg-info-body" class="flex flex-col gap-gutter-sm font-body text-body-md text-on-surface-variant"></div>',
      '    <div class="pt-gutter-sm border-t border-outline-variant flex justify-end">',
      '      <button type="button" onclick="LibasStore.closeOverlays()" class="bg-primary text-on-primary px-gutter-lg py-gutter-sm font-label text-label-md uppercase tracking-widest hover:bg-primary-container">Close</button>',
      '    </div>',
      '  </div>',
      '</div>',

      '<div id="lg-track-modal" role="dialog" aria-modal="true" aria-labelledby="lg-track-title" class="hidden fixed inset-0 z-50 bg-primary/60 items-center justify-center p-gutter-md">',
      '  <div class="lg-modal-panel w-full max-w-lg bg-surface border border-outline-variant p-gutter-lg lg:p-gutter-xl flex flex-col gap-gutter-lg">',
      '    <div class="flex items-start justify-between gap-gutter-md pb-gutter-sm border-b border-outline-variant">',
      '      <div>',
      '        <p id="lg-track-eyebrow" class="font-label text-label-md uppercase text-secondary"></p>',
      '        <h2 id="lg-track-title" class="font-headline text-headline-md text-on-surface">Parcel Tracking</h2>',
      '      </div>',
      '      <button type="button" onclick="LibasStore.closeOverlays()" aria-label="Close tracking" class="w-10 h-10 inline-flex items-center justify-center text-on-surface hover:text-secondary">',
      '        <span class="material-symbols-outlined text-title-md">close</span>',
      '      </button>',
      '    </div>',
      '    <div id="lg-track-body" class="flex flex-col gap-gutter-md"></div>',
      '    <div class="pt-gutter-sm border-t border-outline-variant flex items-center justify-between gap-gutter-md">',
      '      <a id="lg-track-invoice-link" href="invoice.html" class="font-label text-label-md uppercase text-on-surface underline underline-offset-4 hover:text-secondary">View Full Invoice</a>',
      '      <button type="button" onclick="LibasStore.closeOverlays()" class="bg-primary text-on-primary px-gutter-lg py-gutter-sm font-label text-label-md uppercase tracking-widest hover:bg-primary-container">Done</button>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('\n');

    document.body.appendChild(root);

    ['lg-search-modal', 'lg-bag-drawer', 'lg-mobile-drawer', 'lg-info-modal', 'lg-track-modal'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('click', function (e) {
          if (e.target === el) closeOverlays();
        });
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeOverlays();
        closeAccountMenu();
        return;
      }
      if (e.key === 'Tab') {
        const dialog = getActiveOverlayDialog();
        if (!dialog) return;
        const focusables = Array.from(
          dialog.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
          e.preventDefault();
          first.focus();
        }
      }
    });
  }

  function closeOverlays() {
    ['lg-search-modal', 'lg-bag-drawer', 'lg-mobile-drawer', 'lg-info-modal', 'lg-track-modal'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.classList.add('hidden');
        el.classList.remove('flex');
      }
    });
    document.body.style.overflow = '';
    if (lastFocusedEl && typeof lastFocusedEl.focus === 'function') {
      const target = lastFocusedEl;
      lastFocusedEl = null;
      setTimeout(() => target.focus(), 10);
    }
  }

  async function openSearch() {
    rememberFocusTrigger();
    closeOverlays();
    closeAccountMenu();
    await ensureBoot();
    const modal = document.getElementById('lg-search-modal');
    const input = document.getElementById('lg-search-input');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';
    renderSearchResults(input ? input.value : '');
    if (input) setTimeout(() => input.focus(), 50);
  }

  function renderSearchResults(query) {
    const container = document.getElementById('lg-search-results');
    if (!container) return;
    const q = String(query || '').trim().toLowerCase();
    const matches = q
      ? state.products.filter((p) => {
          const hay = [p.title, p.subtitle, p.categoryLabel, p.description, p.quality]
            .concat((p.colors || []).map((c) => c.name))
            .join(' ')
            .toLowerCase();
          return hay.indexOf(q) !== -1;
        })
      : state.products.slice(0, 5);

    if (matches.length === 0) {
      container.innerHTML = [
        '<div class="py-gutter-xl text-center flex flex-col items-center gap-gutter-sm">',
        '  <p class="font-body text-body-md text-on-surface-variant">' +
          (q ? 'No fabrics matched "' + escapeHtml(query) + '".' : 'No fabrics have been published yet.') +
          '</p>',
        '  <a href="catalog.html" class="font-label text-label-md uppercase text-on-surface underline underline-offset-4">View Catalog</a>',
        '</div>'
      ].join('');
      return;
    }

    container.innerHTML = matches.map((p) => [
      '<a href="product_details.html?id=' + encodeURIComponent(p.slug) + '" class="py-gutter-md flex items-center justify-between gap-gutter-md hover:bg-surface-container-low px-gutter-sm transition-colors">',
      '  <div class="flex items-center gap-gutter-md min-w-0">',
      '    <img src="' + escapeHtml((p.images && p.images[0]) || '') + '" alt="' + escapeHtml(p.title) + '" class="w-12 h-16 object-cover border border-outline-variant shrink-0 bg-surface-container">',
      '    <div class="min-w-0">',
      '      <p class="font-label text-label-md uppercase text-secondary">' + escapeHtml(p.categoryLabel) + '</p>',
      '      <p class="font-headline text-headline-sm text-on-surface truncate">' + escapeHtml(p.title) + '</p>',
      '      <p class="font-body text-body-md text-on-surface-variant truncate">' + escapeHtml(p.subtitle) + '</p>',
      '    </div>',
      '  </div>',
      '  <span class="font-title text-title-md text-on-surface tabular-nums whitespace-nowrap">' + formatPKR(p.price) + '</span>',
      '</a>'
    ].join('')).join('') + [
      '<div class="pt-gutter-md text-center">',
      '  <a href="catalog.html' + (q ? '?q=' + encodeURIComponent(query.trim()) : '') + '" class="font-label text-label-md uppercase text-on-surface underline underline-offset-4 hover:text-secondary">',
      q ? 'View all results in catalog' : 'View full catalog',
      '  </a>',
      '</div>'
    ].join('');
  }

  function submitSearch(e) {
    e.preventDefault();
    const input = document.getElementById('lg-search-input');
    const q = input ? input.value.trim() : '';
    window.location.href = q ? 'catalog.html?q=' + encodeURIComponent(q) : 'catalog.html';
  }

  async function openBagDrawer() {
    if (document.body.dataset.page === 'cart') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    rememberFocusTrigger();
    closeOverlays();
    closeAccountMenu();
    await ensureBoot();
    renderBagDrawerBody();
    const drawer = document.getElementById('lg-bag-drawer');
    if (!drawer) return;
    drawer.classList.remove('hidden');
    drawer.classList.add('flex');
    document.body.style.overflow = 'hidden';
  }

  function renderBagDrawerBody() {
    const banner = document.getElementById('lg-bag-banner');
    const list = document.getElementById('lg-bag-items');
    const footer = document.getElementById('lg-bag-footer');
    if (!banner || !list || !footer) return;

    const cart = state.cart.items || [];
    const totals = state.cart;
    const threshold = Number(totals.freeDeliveryThreshold || state.settings.freeDeliveryThreshold) || 10000;

    if (totals.subtotal === 0) {
      banner.textContent = 'Free nationwide delivery on orders over ' + formatPKR(threshold) + '.';
      list.innerHTML = [
        '<div class="py-section text-center flex flex-col items-center gap-gutter-md">',
        '  <span class="material-symbols-outlined text-headline-lg text-outline" aria-hidden="true">shopping_bag</span>',
        '  <p class="font-headline text-headline-sm text-on-surface">Your bag is empty</p>',
        '  <p class="font-body text-body-md text-on-surface-variant max-w-xs">Select any unstitched cut to begin your Libas Gallery order.</p>',
        '  <a href="catalog.html" class="bg-primary text-on-primary px-gutter-lg py-gutter-sm font-label text-label-md uppercase tracking-widest hover:bg-primary-container transition-colors">Explore Fabrics</a>',
        '</div>'
      ].join('');
      footer.innerHTML = [
        '<a href="catalog.html" class="w-full inline-flex items-center justify-center border border-primary text-primary px-gutter-lg py-gutter-sm font-label text-label-lg uppercase tracking-widest hover:bg-primary hover:text-on-primary transition-colors">Browse Full Shelf</a>'
      ].join('');
      return;
    }

    if (totals.subtotal >= threshold) {
      banner.textContent = 'Free nationwide delivery unlocked (orders over ' + formatPKR(threshold) + ').';
    } else {
      banner.textContent = 'Add ' + formatPKR(threshold - totals.subtotal) + ' more for free nationwide delivery.';
    }

    list.innerHTML = cart.map((item, idx) => [
      '<div class="py-gutter-md flex gap-gutter-md">',
      '  <a href="product_details.html?id=' + encodeURIComponent(item.slug) + '" class="w-16 h-20 bg-surface-container border border-outline-variant shrink-0 overflow-hidden">',
      '    <img src="' + escapeHtml(item.image) + '" alt="' + escapeHtml(item.shortTitle) + '" class="w-full h-full object-cover">',
      '  </a>',
      '  <div class="flex-1 min-w-0 flex flex-col justify-between gap-gutter-xs">',
      '    <div class="flex items-start justify-between gap-gutter-sm">',
      '      <div class="min-w-0">',
      '        <a href="product_details.html?id=' + encodeURIComponent(item.slug) + '" class="font-headline text-headline-sm text-on-surface hover:text-secondary truncate block">' + escapeHtml(item.shortTitle) + '</a>',
      '        <p class="font-body text-body-md text-on-surface-variant">' + escapeHtml(item.color) + ' · ' + escapeHtml(item.cut) + '</p>',
      '      </div>',
      '      <span class="font-title text-title-md text-on-surface tabular-nums whitespace-nowrap">' + formatPKR(item.price * item.qty) + '</span>',
      '    </div>',
      '    <div class="flex items-center justify-between pt-gutter-xs">',
      '      <div class="inline-flex items-center border border-outline-variant bg-surface-container-lowest">',
      '        <button type="button" onclick="LibasStore.updateCartItemQty(' + idx + ', -1)" aria-label="Decrease quantity" class="w-7 h-7 inline-flex items-center justify-center text-on-surface hover:bg-surface-container-low">',
      '          <span class="material-symbols-outlined text-body-md">remove</span>',
      '        </button>',
      '        <span class="w-8 text-center font-body text-body-md tabular-nums">' + item.qty + '</span>',
      '        <button type="button" onclick="LibasStore.updateCartItemQty(' + idx + ', 1)" aria-label="Increase quantity" class="w-7 h-7 inline-flex items-center justify-center text-on-surface hover:bg-surface-container-low">',
      '          <span class="material-symbols-outlined text-body-md">add</span>',
      '        </button>',
      '      </div>',
      '      <button type="button" onclick="LibasStore.removeCartItem(' + idx + ')" class="font-label text-label-md uppercase text-on-surface-variant hover:text-error underline underline-offset-4">Remove</button>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('')).join('');

    footer.innerHTML = [
      '<div class="flex items-center justify-between">',
      '  <span class="font-body text-body-md text-on-surface-variant">Subtotal (' + totals.count + (totals.count === 1 ? ' suit' : ' suits') + ')</span>',
      '  <span class="font-headline text-headline-sm text-on-surface tabular-nums">' + formatPKR(totals.subtotal) + '</span>',
      '</div>',
      '<div class="grid grid-cols-2 gap-gutter-sm">',
      '  <a href="cart.html" class="inline-flex items-center justify-center border border-primary text-primary px-gutter-md py-gutter-sm font-label text-label-md uppercase tracking-widest hover:bg-primary hover:text-on-primary transition-colors">View Bag</a>',
      '  <a href="cart.html?checkout=1" class="inline-flex items-center justify-center bg-primary text-on-primary px-gutter-md py-gutter-sm font-label text-label-md uppercase tracking-widest hover:bg-primary-container transition-colors">Checkout</a>',
      '</div>'
    ].join('');
  }

  async function openMobileMenu() {
    rememberFocusTrigger();
    closeOverlays();
    closeAccountMenu();
    await ensureBoot();
    const drawer = document.getElementById('lg-mobile-drawer');
    const acct = document.getElementById('lg-mobile-account');
    if (!drawer) return;
    if (acct) {
      const user = state.user;
      acct.innerHTML = user
        ? '<p class="font-label text-label-md uppercase text-secondary mb-gutter-xs">Signed in as</p>' +
          '<p class="font-title text-title-md text-on-surface mb-gutter-sm">' + escapeHtml(user.name) + '</p>' +
          '<div class="flex gap-gutter-md"><a href="history.html" class="font-label text-label-md uppercase underline underline-offset-4">Orders</a>' +
          (user.role === 'admin' ? '<a href="admin_dashboard.html" class="font-label text-label-md uppercase underline underline-offset-4">Admin</a>' : '') +
          '<button type="button" onclick="LibasStore.signOut()" class="font-label text-label-md uppercase text-error underline underline-offset-4">Sign Out</button></div>'
        : '<div class="flex gap-gutter-sm"><a href="/signin" class="flex-1 text-center bg-primary text-on-primary py-gutter-sm font-label text-label-md uppercase">Sign In</a><a href="/signup" class="flex-1 text-center border border-primary text-primary py-gutter-sm font-label text-label-md uppercase">Sign Up</a></div>';
    }
    drawer.classList.remove('hidden');
    drawer.classList.add('flex');
    document.body.style.overflow = 'hidden';
  }

  async function openInfoModal(topic) {
    rememberFocusTrigger();
    closeOverlays();
    closeAccountMenu();
    let content = state.policies[topic];
    if (!content) {
      const res = await api('/api/policies/' + encodeURIComponent(topic));
      if (res.ok) content = res.policy;
    }
    if (!content) return;
    const modal = document.getElementById('lg-info-modal');
    if (!modal) return;
    document.getElementById('lg-info-eyebrow').textContent = content.eyebrow;
    document.getElementById('lg-info-title').textContent = content.title;
    let bodyHtml = content.paragraphs
      .map((p) => '<p class="leading-relaxed">' + escapeHtml(p) + '</p>')
      .join('');
    if (topic === 'connect' && state.settings) {
      const s = state.settings;
      const waDigits = String(s.whatsappNumber || '').replace(/\D+/g, '');
      const extraLines = [];
      if (s.supportPhone) {
        extraLines.push('<p class="leading-relaxed"><strong>Support Phone:</strong> ' + escapeHtml(s.supportPhone) + '</p>');
      }
      if (waDigits) {
        extraLines.push('<p class="leading-relaxed"><strong>WhatsApp:</strong> <a href="https://wa.me/' + escapeHtml(waDigits) + '" target="_blank" rel="noopener" class="underline text-primary">Chat on WhatsApp (' + escapeHtml(s.whatsappNumber) + ')</a></p>');
      }
      if (s.supportCity) {
        extraLines.push('<p class="leading-relaxed"><strong>Dispatch Network:</strong> ' + escapeHtml(s.supportCity) + ' (' + escapeHtml(s.defaultCourier || 'TCS Express Courier') + ')</p>');
      }
      if (extraLines.length) bodyHtml += '<div class="pt-gutter-sm border-t border-outline-variant space-y-1">' + extraLines.join('') + '</div>';
    }
    document.getElementById('lg-info-body').innerHTML = bodyHtml;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';
  }

  async function openTrackModal(orderId) {
    rememberFocusTrigger();
    closeOverlays();
    closeAccountMenu();
    const res = await fetchOrderById(orderId);
    const modal = document.getElementById('lg-track-modal');
    if (!modal) return;
    if (!res.ok || !res.order) {
      showToast(res.error || 'Unable to load tracking details.');
      return;
    }
    const order = res.order;

    const trackingTag = order.trackingNumber ? ' · Tracking #' + order.trackingNumber : '';
    document.getElementById('lg-track-eyebrow').textContent = '#' + order.id + ' · ' + order.courier + trackingTag;
    document.getElementById('lg-track-title').textContent = order.statusLabel;
    document.getElementById('lg-track-invoice-link').href = 'invoice.html?order=' + encodeURIComponent(order.id);

    const steps = [
      { label: 'Order Confirmed', desc: 'Received on ' + order.date + ' (' + order.payment + ')' },
      { label: 'Packed in Box', desc: 'Quality checked and sealed in a Libas Gallery presentation box' },
      { label: 'Courier Transit', desc: order.courier + (order.trackingNumber ? ' · AWB #' + order.trackingNumber : '') + ' · ' + order.estimatedDelivery },
      { label: 'Delivered', desc: order.address + ', ' + order.city }
    ];
    const currentStep = typeof order.trackingStep === 'number' ? order.trackingStep : (order.status === 'delivered' ? 3 : 1);

    const cancelledNotice = order.status === 'cancelled'
      ? '<div class="p-gutter-sm bg-error/10 border border-error text-error font-body text-body-md">This order has been cancelled and reserved shade stock was restored.</div>'
      : '';

    document.getElementById('lg-track-body').innerHTML = cancelledNotice + steps.map((step, i) => {
      const done = order.status !== 'cancelled' && i <= currentStep;
      return [
        '<div class="flex items-start gap-gutter-md">',
        '  <span class="w-6 h-6 shrink-0 inline-flex items-center justify-center border ' + (done ? 'bg-primary text-on-primary border-primary' : 'bg-surface-container-lowest text-outline border-outline-variant') + ' font-label text-label-md">' + (done ? '✓' : String(i + 1)) + '</span>',
        '  <div>',
        '    <p class="font-title text-title-md ' + (done ? 'text-on-surface' : 'text-on-surface-variant') + '">' + escapeHtml(step.label) + '</p>',
        '    <p class="font-body text-body-md text-on-surface-variant">' + escapeHtml(step.desc) + '</p>',
        '  </div>',
        '</div>'
      ].join('');
    }).join('');

    modal.classList.remove('hidden');
    modal.classList.add('flex');
    document.body.style.overflow = 'hidden';
  }

  function closeAccountMenu() {
    const menu = document.getElementById('lg-account-popover');
    if (menu) menu.classList.add('hidden');
    document.querySelectorAll('[data-account-trigger]').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
    });
  }

  function renderAccountMenu() {
    const menu = document.getElementById('lg-account-popover');
    if (!menu) return;
    const user = state.user;
    if (user) {
      menu.innerHTML = [
        '<div class="p-gutter-md border-b border-outline-variant">',
        '  <p class="font-label text-label-md uppercase text-secondary">' + (user.role === 'admin' ? 'Administrator' : 'Signed In') + '</p>',
        '  <p class="font-title text-title-md text-on-surface truncate">' + escapeHtml(user.name) + '</p>',
        '  <p class="font-body text-body-md text-on-surface-variant truncate">' + escapeHtml(user.email) + '</p>',
        '</div>',
        '<div class="flex flex-col py-gutter-xs">',
        '  <a href="history.html" class="px-gutter-md py-gutter-sm font-label text-label-md uppercase text-on-surface hover:bg-surface-container-low">Order History</a>',
        '  <a href="cart.html" class="px-gutter-md py-gutter-sm font-label text-label-md uppercase text-on-surface hover:bg-surface-container-low">Shopping Bag</a>',
        (user.role === 'admin' ? '  <a href="admin_dashboard.html" class="px-gutter-md py-gutter-sm font-label text-label-md uppercase text-secondary hover:bg-surface-container-low">Admin Portal</a>' : ''),
        '  <button type="button" onclick="LibasStore.signOut()" class="text-left px-gutter-md py-gutter-sm font-label text-label-md uppercase text-error hover:bg-surface-container-low">Sign Out</button>',
        '</div>'
      ].join('');
    } else {
      menu.innerHTML = [
        '<div class="p-gutter-md border-b border-outline-variant">',
        '  <p class="font-label text-label-md uppercase text-secondary">Customer Account</p>',
        '  <p class="font-body text-body-md text-on-surface-variant">Sign in to view orders &amp; saved notes.</p>',
        '</div>',
        '<div class="flex flex-col py-gutter-xs">',
        '  <a href="/signin" class="px-gutter-md py-gutter-sm font-label text-label-md uppercase text-on-surface hover:bg-surface-container-low">Sign In</a>',
        '  <a href="/signup" class="px-gutter-md py-gutter-sm font-label text-label-md uppercase text-on-surface hover:bg-surface-container-low">Create Account</a>',
        '  <a href="history.html" class="px-gutter-md py-gutter-sm font-label text-label-md uppercase text-on-surface hover:bg-surface-container-low">Track Order</a>',
        '</div>'
      ].join('');
    }
  }

  async function toggleAccountMenu(triggerEl) {
    await ensureBoot();
    let menu = document.getElementById('lg-account-popover');
    if (!menu && triggerEl) {
      const parent = triggerEl.parentElement;
      if (parent) {
        parent.classList.add('relative');
        menu = document.createElement('div');
        menu.id = 'lg-account-popover';
        menu.className = 'hidden absolute right-0 top-12 w-64 bg-surface-container-lowest border border-outline-variant z-40 text-left';
        parent.appendChild(menu);
      }
    }
    if (!menu) return;
    const isHidden = menu.classList.contains('hidden');
    if (isHidden) {
      renderAccountMenu();
      menu.classList.remove('hidden');
      if (triggerEl) triggerEl.setAttribute('aria-expanded', 'true');
    } else {
      closeAccountMenu();
    }
  }

  function setupKeyboardTablists() {
    document.querySelectorAll('[role="tablist"]').forEach((tablist) => {
      tablist.addEventListener('keydown', function (e) {
        const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
        if (tabs.length === 0) return;
        const idx = tabs.indexOf(document.activeElement);
        if (idx === -1) return;

        let nextIdx = -1;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = tabs.length - 1;

        if (nextIdx !== -1) {
          e.preventDefault();
          tabs[nextIdx].focus();
          tabs[nextIdx].click();
        }
      });
    });
  }

  function setupImageFallbacks() {
    document.addEventListener('error', function (e) {
      const img = e.target;
      if (!img || img.tagName !== 'IMG') return;
      if (!img.dataset.fallbackApplied) {
        img.dataset.fallbackApplied = '1';
        img.src = 'images/lg-monogram.webp';
        return;
      }
      if (img.dataset.fallbackApplied === '1') {
        img.dataset.fallbackApplied = '2';
        img.src =
          'data:image/svg+xml;charset=utf-8,' +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800"><rect width="600" height="800" fill="#E2DFD7"/><text x="50%" y="48%" dominant-baseline="middle" text-anchor="middle" fill="#494740" font-family="Georgia,serif" font-size="28" letter-spacing="3">LIBAS GALLERY</text><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#625F4C" font-family="sans-serif" font-size="14" letter-spacing="2">UNSTITCHED MENSWEAR</text></svg>'
          );
      }
    }, true);
  }

  function initSharedShell() {
    injectSharedOverlays();
    setupKeyboardTablists();
    setupImageFallbacks();
    setupMotion();
    ensureBoot();

    document.addEventListener('click', function (e) {
      const popover = document.getElementById('lg-account-popover');
      const trigger = e.target.closest('[data-account-trigger]');
      if (popover && !popover.contains(e.target) && !trigger) {
        closeAccountMenu();
      }
    });
  }

  window.LibasStore = {
    get PRODUCTS() { return state.products; },
    getSettings: () => state.settings,
    getCart: () => state.cart,
    getCurrentUser: () => state.user,
    getProductById,
    getUnitPrice,
    escapeHtml,
    formatPKR,
    api,
    ready: ensureBoot,
    onReady,
    fetchProducts,
    fetchProduct,
    addItemToCart,
    updateCartItemQty,
    removeCartItem,
    applyPromo,
    clearPromo,
    setNote,
    fetchOrders,
    lookupOrder,
    fetchOrderById,
    placeOrder,
    cancelOrder,
    reorderOrder,
    registerUser,
    signInUser,
    signOut,
    forgotPassword,
    resetPassword,
    updateProfile,
    subscribeNewsletter,
    syncBagBadges,
    showToast,
    openSearch,
    renderSearchResults,
    submitSearch,
    openBagDrawer,
    renderBagDrawerBody,
    openMobileMenu,
    openInfoModal,
    openTrackModal,
    toggleAccountMenu,
    closeOverlays,
    observeReveals
  };

  window.showToast = showToast;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSharedShell);
  } else {
    initSharedShell();
  }
})();
