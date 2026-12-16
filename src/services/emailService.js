'use strict';

const nodemailer = require('nodemailer');

let cachedTransporter = null;
let lastTransportConfig = '';

function getTransporter() {
  const host = String(process.env.SMTP_HOST || '').trim();
  const port = parseInt(process.env.SMTP_PORT, 10) || 587;
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '');
  if (!host) return null;

  const key = [host, port, user].join('|');
  if (cachedTransporter && lastTransportConfig === key) {
    return cachedTransporter;
  }

  cachedTransporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465 || String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
    auth: user ? { user, pass } : undefined
  });
  lastTransportConfig = key;
  return cachedTransporter;
}

async function sendPasswordResetEmail(options) {
  const to = String((options && options.to) || '').trim();
  const name = String((options && options.name) || 'Customer').trim();
  const resetUrl = String((options && options.resetUrl) || '').trim();
  const from = String(process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@libasgallery.pk').trim();

  const transporter = getTransporter();
  if (!transporter) {
    return { delivered: false, reason: 'smtp_not_configured' };
  }

  await transporter.sendMail({
    from,
    to,
    subject: 'Reset your Libas Gallery password',
    text:
      'Assalam-o-Alaikum ' +
      name +
      ',\n\nYou requested a password reset for your Libas Gallery account.\nOpen this link within 30 minutes to choose a new password:\n' +
      resetUrl +
      '\n\nIf you did not request this, you can safely ignore this email.\n\nLibas Gallery'
  });

  return { delivered: true };
}

async function sendOrderConfirmationEmail(options) {
  const to = String((options && options.to) || '').trim();
  const order = options && options.order;
  if (!to || !order) return { delivered: false, reason: 'missing_recipient_or_order' };

  const from = String(process.env.SMTP_FROM || process.env.SMTP_USER || 'orders@libasgallery.pk').trim();
  const transporter = getTransporter();
  if (!transporter) {
    return { delivered: false, reason: 'smtp_not_configured' };
  }

  const itemLines = (order.items || [])
    .map((i) => '- ' + i.shortTitle + ' (' + i.color + ', ' + i.cut + ') x' + i.qty + ' — PKR ' + (i.price * i.qty))
    .join('\n');

  await transporter.sendMail({
    from,
    to,
    subject: 'Order Confirmation #' + order.orderNumber + ' — Libas Gallery',
    text:
      'Assalam-o-Alaikum ' +
      order.customerName +
      ',\n\nThank you for ordering from Libas Gallery.\n' +
      'Order ID: #' + order.orderNumber + '\n' +
      'Payment: ' + order.paymentMethod + ' (' + order.paymentStatus + ')\n' +
      'Delivery: ' + order.address + ', ' + order.city + '\n\nItems:\n' +
      itemLines +
      '\n\nTotal: PKR ' + order.total +
      '\n\nYou can track your package anytime at Libas Gallery Order History.\n\nLibas Gallery'
  });

  return { delivered: true };
}

module.exports = {
  sendPasswordResetEmail,
  sendOrderConfirmationEmail
};
