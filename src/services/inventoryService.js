'use strict';

const mongoose = require('mongoose');
const Product = require('../models/Product');

function supportsTransactions() {
  try {
    const client = mongoose.connection && typeof mongoose.connection.getClient === 'function'
      ? mongoose.connection.getClient()
      : null;
    const type = client && client.topology && client.topology.description
      ? client.topology.description.type
      : '';
    return type === 'ReplicaSetWithPrimary' || type === 'Sharded' || type === 'LoadBalanced';
  } catch (e) {
    return false;
  }
}

async function runWithOptionalTransaction(work) {
  if (!supportsTransactions()) {
    return work(null);
  }
  const dbSession = await mongoose.startSession();
  try {
    let result;
    await dbSession.withTransaction(async () => {
      result = await work(dbSession);
    });
    return result;
  } catch (err) {
    if (err && (err.code === 20 || /Transaction numbers are only allowed/i.test(String(err.message)))) {
      return work(null);
    }
    throw err;
  } finally {
    await dbSession.endSession();
  }
}

async function reserveOrderItems(items, dbSession) {
  const decremented = [];
  const opts = dbSession ? { returnDocument: 'after', session: dbSession } : { returnDocument: 'after' };
  try {
    for (const item of items || []) {
      const qty = Math.max(1, Number(item.qty) || 1);
      const updated = await Product.findOneAndUpdate(
        {
          _id: item.productId,
          status: 'published',
          colors: { $elemMatch: { name: item.color, stock: { $gte: qty } } }
        },
        { $inc: { 'colors.$.stock': -qty } },
        opts
      );
      if (!updated) {
        throw Object.assign(
          new Error('Insufficient stock for ' + (item.shortTitle || item.title) + ' (' + item.color + ').'),
          { statusCode: 409 }
        );
      }
      decremented.push({ productId: item.productId, color: item.color, qty });
    }
    return decremented;
  } catch (err) {
    if (!dbSession && decremented.length) {
      await restoreOrderItems(decremented, null);
    }
    throw err;
  }
}

async function restoreOrderItems(items, dbSession) {
  const opts = dbSession ? { session: dbSession } : undefined;
  for (const item of items || []) {
    const qty = Math.max(1, Number(item.qty) || 1);
    await Product.updateOne(
      { _id: item.productId, 'colors.name': item.color },
      { $inc: { 'colors.$.stock': qty } },
      opts
    ).catch(() => {});
  }
}

module.exports = {
  runWithOptionalTransaction,
  reserveOrderItems,
  restoreOrderItems
};
