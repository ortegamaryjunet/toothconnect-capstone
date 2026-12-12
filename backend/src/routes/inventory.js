const express = require('express');
const pool = require('../config/db');
const { authenticate, requireRole } = require('../middleware/auth');
const {
  ensureServiceKitsBranchColumn,
  getServiceKitRecord,
  getServiceKitRows,
} = require('../utils/serviceKitAvailability');

const router = express.Router();

router.use(authenticate);

let inventoryDateAddedColumnsReady = false;

async function ensureInventoryDateAddedColumns(executor = pool) {
  if (inventoryDateAddedColumnsReady) return;

  for (const table of ['supplies', 'medicines', 'equipment']) {
    const [columns] = await executor.query(`SHOW COLUMNS FROM ${table} LIKE 'date_added'`);
    if (columns.length === 0) {
      await executor.query(`ALTER TABLE ${table} ADD COLUMN date_added DATE NULL AFTER low_stock_threshold`);
      await executor.query(`UPDATE ${table} SET date_added = DATE(created_at) WHERE date_added IS NULL`);
    }
  }

  inventoryDateAddedColumnsReady = true;
}

// ─────────────────────────────────────────────────────────────
// SHARED HELPERS
// ─────────────────────────────────────────────────────────────

function computeStatus(quantity, threshold) {
  if (quantity === 0) return 'Out of Stock';
  if (quantity <= threshold) return 'Low Stock';
  return 'In Stock';
}

function enrichRows(rows) {
  return rows.map(r => ({
    ...r,
    status: computeStatus(r.quantity, r.low_stock_threshold),
  }));
}

function normalizePrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 ? price : 0;
}

function normalizeQuantity(value, fallback = 0) {
  const quantity = Number.parseInt(value, 10);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : fallback;
}

function optionalDbValue(value) {
  return value === undefined ? null : value;
}

function hasRequestValue(value) {
  return value !== undefined && value !== null && value !== '';
}

function normalizeNonnegativeInt(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function getInventoryStockLimitError({
  currentQuantity,
  nextQuantity,
  currentMaximumStock,
  nextMaximumStock,
}) {
  const effectiveQuantity = normalizeNonnegativeInt(
    hasRequestValue(nextQuantity) ? nextQuantity : currentQuantity
  );
  const effectiveMaximumStock = normalizeNonnegativeInt(
    hasRequestValue(nextMaximumStock) ? nextMaximumStock : currentMaximumStock
  );

  if (effectiveMaximumStock > 0 && effectiveQuantity > effectiveMaximumStock) {
    return {
      message: 'Quantity exceeds the maximum stock level for this item.',
      currentQuantity: normalizeNonnegativeInt(currentQuantity),
      requestedQuantity: effectiveQuantity,
      maximumStock: effectiveMaximumStock,
    };
  }

  return null;
}

function computeInventoryAlertStatus({ quantity, threshold, rawStatus }) {
  const normalizedStatus = String(rawStatus || '').toLowerCase();
  const numericQuantity = Number(quantity || 0);
  const numericThreshold = Number(threshold || 0);

  if (
    normalizedStatus === 'out of stock' ||
    normalizedStatus === 'expired' ||
    normalizedStatus === 'damaged' ||
    normalizedStatus === 'needs repair' ||
    numericQuantity <= 0
  ) {
    return 'out_of_stock';
  }

  if (
    normalizedStatus === 'low stock' ||
    normalizedStatus === 'maintenance' ||
    normalizedStatus === 'under maintenance' ||
    (numericThreshold > 0 && numericQuantity <= numericThreshold)
  ) {
    return 'low_stock';
  }

  return 'healthy';
}

function getInventoryConfig(category) {
  const configs = {
    supply: {
      table: 'supplies',
      nameColumn: 'supply_name',
      statusExpression: 'NULL',
      label: 'Supply',
    },
    supplies: {
      table: 'supplies',
      nameColumn: 'supply_name',
      statusExpression: 'NULL',
      label: 'Supply',
    },
    medicine: {
      table: 'medicines',
      nameColumn: 'medicine_name',
      statusExpression: 'NULL',
      label: 'Medicine',
    },
    equipment: {
      table: 'equipment',
      nameColumn: 'equipment_name',
      statusExpression: 'i.maintenance_status',
      label: 'Equipment',
    },
  };

  return configs[category];
}

async function fetchInventorySnapshot(executor, category, id) {
  const config = getInventoryConfig(category);
  if (!config) return null;

  await ensureInventoryDateAddedColumns(executor);

  const [rows] = await executor.query(
    `SELECT i.*, b.name AS branch_name, b.address AS branch_address
     FROM ${config.table} i
     JOIN branches b ON b.id = i.branch_id
     WHERE i.id = ?
     LIMIT 1`,
    [id]
  );

  if (!rows.length) return null;
  return rows[0];
}

function formatAuditValue(value) {
  if (value === null || value === undefined || value === '') return 'N/A';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'N/A';
  const text = String(value);
  return text.includes('T') ? text.slice(0, 10) : text;
}

function buildInventoryChangeEntries(beforeRow, afterRow, fields) {
  return fields
    .map(({ label, column }) => ({
      field: label,
      before: formatAuditValue(beforeRow?.[column]),
      after: formatAuditValue(afterRow?.[column]),
    }))
    .filter((change) => change.before !== change.after);
}

async function logInventoryAction(executor, req, {
  action,
  description,
  importantDetails = 'N/A',
  branchId = null,
  extraDetails = {},
}) {
  const userId = req.user?.user_id || req.user?.id;
  if (!userId) {
    throw new Error('Cannot create audit log without an authenticated user ID.');
  }

  const deviceBrowser = String(req.headers['user-agent'] || '').slice(0, 120);

  try {
    await executor.query(
      `INSERT INTO audit_logs
        (user_id, action, device_browser, log_status, branch_id, details)
       VALUES (?, ?, ?, 'success', ?, ?)`,
      [
        userId,
        String(action).slice(0, 100),
        deviceBrowser || null,
        branchId,
        JSON.stringify({
          description,
          importantDetails,
          ...extraDetails,
        }),
      ]
    );
  } catch (error) {
    // Keep the main inventory operation successful if audit logging fails.
    console.error('[inventory-audit-log]', error);
  }
}

async function logInventoryUpdate(executor, req, category, beforeRow, afterRow, fields) {
  const config = getInventoryConfig(category);
  const changes = buildInventoryChangeEntries(beforeRow, afterRow, fields);
  if (!changes.length || !config) return;

  const categoryLabel = config.label;
  const itemName = afterRow[config.nameColumn] || beforeRow?.[config.nameColumn] || 'Inventory item';

  await logInventoryAction(executor, req, {
    action: 'inventory_item_updated',
    description: `Updated ${categoryLabel.toLowerCase()} details`,
    importantDetails: `${itemName} (ID: ${afterRow.id})`,
    branchId: afterRow.branch_id,
    extraDetails: {
      category: category === 'supplies' ? 'supply' : category,
      item_id: afterRow.id,
      item_name: itemName,
      changes,
    },
  });
}

async function fetchInventoryAlertRow(executor, category, id) {
  const config = getInventoryConfig(category);
  if (!config) {
    return null;
  }

  const [rows] = await executor.query(
    `SELECT i.id, i.branch_id, b.name AS branch_name,
            i.${config.nameColumn} AS item_name,
            i.quantity, i.maximum_stock, i.low_stock_threshold,
            ${config.statusExpression} AS raw_status
     FROM ${config.table} i
     JOIN branches b ON b.id = i.branch_id
     WHERE i.id = ?
     LIMIT 1`,
    [id]
  );

  if (!rows.length) {
    return null;
  }

  return {
    ...rows[0],
    category,
    categoryLabel: config.label,
    alertStatus: computeInventoryAlertStatus({
      quantity: rows[0].quantity,
      threshold: rows[0].low_stock_threshold,
      rawStatus: rows[0].raw_status,
    }),
  };
}

async function createInventoryStatusNotifications(executor, previousRow, nextRow) {
  if (!nextRow) {
    return;
  }

  const previousStatus = previousRow?.alertStatus || 'unknown';
  const nextStatus = nextRow.alertStatus;

  if (previousStatus === nextStatus || nextStatus === 'healthy') {
    return;
  }

  const [admins] = await executor.query(
    `SELECT id
     FROM users
     WHERE role = 'admin' AND status = 'Active'`
  );

  if (!admins.length) {
    // Still continue for branch receptionists even if there are no admins.
  }

  const statusLabel =
    nextStatus === 'out_of_stock' ? 'Out of Stock' : 'Low Stock';
  const title =
    nextStatus === 'out_of_stock' ? 'Out of Stock Alert' : 'Low Stock Alert';
  const body =
    nextStatus === 'low_stock'
      ? `Low Stock: ${nextRow.item_name} has reached the critical level. Immediate restocking is advised.`
      : `${nextRow.categoryLabel} "${nextRow.item_name}" at ${nextRow.branch_name} ` +
        `is now ${statusLabel.toLowerCase()} (${Number(nextRow.quantity || 0)} remaining).`;

  if (admins.length > 0) {
    await executor.query(
      `INSERT INTO notifications (user_id, type, title, body, related_type, related_id)
       VALUES ${admins.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
      admins.flatMap((admin) => [
        admin.id,
        nextStatus,
        title,
        body,
        'inventory',
        nextRow.id,
      ])
    );
  }

  // Branch-scoped receptionists: only notify receptionists assigned to the inventory item's branch.
  const [receptionists] = await executor.query(
    `SELECT DISTINCT u.id
     FROM users u
     LEFT JOIN user_branches ub ON ub.user_id = u.id
     WHERE u.role = 'receptionist'
       AND u.status = 'Active'
       AND (u.home_branch_id = ? OR ub.branch_id = ?)`,
    [nextRow.branch_id, nextRow.branch_id]
  );

  if (receptionists.length > 0) {
    await executor.query(
      `INSERT INTO notifications (user_id, type, title, body, related_type, related_id)
       VALUES ${receptionists.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
      receptionists.flatMap((r) => [
        r.id,
        nextStatus,
        title,
        body,
        'inventory',
        nextRow.id,
      ])
    );
  }
}

function validateBranchAccess(req, branchId) {
  if (!req.user) return false;
  if (req.user.role === 'admin') return true;

  const normalizedBranchId = Number.parseInt(branchId, 10);
  if (!Number.isInteger(normalizedBranchId) || normalizedBranchId <= 0) return false;

  const userBranches = Array.isArray(req.user.branches) ? req.user.branches : [];
  return userBranches.some((value) => Number.parseInt(value, 10) === normalizedBranchId);
}

function inventoryBranchFilter(req, requestedBranchId) {
  const userBranches = req.user.branches || [];

  if (requestedBranchId) {
    const branchId = Number.parseInt(requestedBranchId, 10);
    if (!Number.isInteger(branchId) || branchId <= 0) {
      const err = new Error('Invalid branch_id');
      err.statusCode = 400;
      throw err;
    }
    if (!validateBranchAccess(req, branchId)) {
      const err = new Error('No access to this branch');
      err.statusCode = 403;
      throw err;
    }
    return { clause: 'i.branch_id = ?', params: [branchId] };
  }

  if (req.user.role === 'admin') {
    return { clause: '1 = 1', params: [] };
  }

  if (userBranches.length === 0) {
    const err = new Error('No branch access');
    err.statusCode = 403;
    throw err;
  }

  return {
    clause: `i.branch_id IN (${userBranches.map(() => '?').join(',')})`,
    params: userBranches,
  };
}

function usageHistoryBranchFilter(req, requestedBranchId) {
  const userBranches = req.user.branches || [];

  if (requestedBranchId) {
    const branchId = Number.parseInt(requestedBranchId, 10);
    if (!Number.isInteger(branchId) || branchId <= 0) {
      const err = new Error('Invalid branch_id');
      err.statusCode = 400;
      throw err;
    }
    if (!validateBranchAccess(req, branchId)) {
      const err = new Error('No access to this branch');
      err.statusCode = 403;
      throw err;
    }
    return { clause: 'h.branch_id = ?', params: [branchId] };
  }

  if (req.user.role === 'admin') {
    return { clause: '1 = 1', params: [] };
  }

  if (userBranches.length === 0) {
    const err = new Error('No branch access');
    err.statusCode = 403;
    throw err;
  }

  return {
    clause: `h.branch_id IN (${userBranches.map(() => '?').join(',')})`,
    params: userBranches,
  };
}

// ─────────────────────────────────────────────────────────────
// SUPPLIES
// ─────────────────────────────────────────────────────────────

router.get('/supplies', async (req, res) => {
  try {
    await ensureInventoryDateAddedColumns();
    const branch = inventoryBranchFilter(req, req.query.branch_id);
    const [rows] = await pool.query(
      `SELECT i.id, i.branch_id, b.name AS branch_name, b.address AS branch_address, i.supply_name, i.brand,
              i.supplier, i.category, i.unit, i.quantity, i.maximum_stock, i.stock_percentage,
              i.price_per_item, i.low_stock_threshold,
              i.date_added, i.created_at, i.updated_at
       FROM supplies i
       JOIN branches b ON b.id = i.branch_id
       WHERE ${branch.clause}
       ORDER BY supply_name ASC`,
      branch.params
    );
    res.json({ supplies: enrichRows(rows) });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Server error' });
  }
});

router.post('/supplies', requireRole('receptionist', 'admin'), async (req, res) => {
  const { branch_id, supply_name, brand, supplier, category, unit, quantity, price_per_item, maximum_stock, maxStock } = req.body;

  if (!branch_id || !supply_name || !unit) {
    return res.status(400).json({ message: 'branch_id, supply_name, and unit are required' });
  }
  if (!validateBranchAccess(req, branch_id)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    await ensureInventoryDateAddedColumns();
    const initialQuantity = normalizeNonnegativeInt(quantity || 0);
    const maximumStockValue = normalizeNonnegativeInt(maximum_stock ?? maxStock ?? 0);
    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: 0,
      nextQuantity: initialQuantity,
      currentMaximumStock: 0,
      nextMaximumStock: maximumStockValue,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    const [result] = await pool.query(
      `INSERT INTO supplies (branch_id, supply_name, brand, supplier, category, unit, quantity, maximum_stock, price_per_item, low_stock_threshold, date_added)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 10, CURRENT_DATE)`,
      [branch_id, supply_name, brand || null, supplier || null, category || null, unit, initialQuantity, maximumStockValue, normalizePrice(price_per_item)]
    );

    await logInventoryAction(pool, req, {
      action: 'inventory_item_added',
      description: 'Added a new supply item',
      importantDetails: `${supply_name} (ID: ${result.insertId})`,
      branchId: branch_id,
      extraDetails: {
        category: 'supply',
        item_id: result.insertId,
        item_name: supply_name,
        quantity: initialQuantity,
      },
    });

    res.status(201).json({ id: result.insertId, message: 'Supply added' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/supplies/:id', requireRole('receptionist', 'admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const {
    supply_name, brand, supplier, category, unit, quantity, price_per_item,
    low_stock_threshold, maximum_stock,
  } = req.body;

  try {
    const beforeRow = await fetchInventorySnapshot(pool, 'supply', id);
    const existing = await fetchInventoryAlertRow(pool, 'supply', id);
    if (!existing) return res.status(404).json({ message: 'Supply not found' });
    if (!validateBranchAccess(req, existing.branch_id)) {
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: existing.quantity,
      nextQuantity: quantity,
      currentMaximumStock: existing.maximum_stock,
      nextMaximumStock: maximum_stock,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    await pool.query(
      `UPDATE supplies SET
        supply_name = COALESCE(?, supply_name),
        brand = COALESCE(?, brand),
        supplier = COALESCE(?, supplier),
        category = COALESCE(?, category),
        unit = COALESCE(?, unit),
        quantity = COALESCE(?, quantity),
        price_per_item = COALESCE(?, price_per_item),
        low_stock_threshold = COALESCE(?, low_stock_threshold),
        maximum_stock = COALESCE(?, maximum_stock)
       WHERE id = ?`,
      [
        optionalDbValue(supply_name),
        optionalDbValue(brand),
        optionalDbValue(supplier),
        optionalDbValue(category),
        optionalDbValue(unit),
        optionalDbValue(quantity),
        optionalDbValue(price_per_item),
        optionalDbValue(low_stock_threshold),
        optionalDbValue(maximum_stock),
        id,
      ]
    );

    const afterRow = await fetchInventorySnapshot(pool, 'supply', id);
    await logInventoryUpdate(pool, req, 'supply', beforeRow, afterRow, [
      { label: 'Supply Name', column: 'supply_name' },
      { label: 'Brand', column: 'brand' },
      { label: 'Supplier', column: 'supplier' },
      { label: 'Category', column: 'category' },
      { label: 'Unit', column: 'unit' },
      { label: 'Quantity', column: 'quantity' },
      { label: 'Price per Item', column: 'price_per_item' },
      { label: 'Critical Stock Level', column: 'low_stock_threshold' },
      { label: 'Maximum Stock', column: 'maximum_stock' },
    ]);

    const updated = await fetchInventoryAlertRow(pool, 'supply', id);
    await createInventoryStatusNotifications(pool, existing, updated);
    res.json({ message: 'Supply updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/supplies/:id/restock', requireRole('receptionist', 'admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { amount } = req.body;

  if (!amount || amount <= 0) {
    return res.status(400).json({ message: 'amount must be a positive number' });
  }

  try {
    const existing = await fetchInventoryAlertRow(pool, 'supply', id);
    if (!existing) return res.status(404).json({ message: 'Supply not found' });
    if (!validateBranchAccess(req, existing.branch_id)) {
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const nextQuantity = Number(existing.quantity || 0) + Number(amount || 0);
    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: existing.quantity,
      nextQuantity,
      currentMaximumStock: existing.maximum_stock,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    await pool.query('UPDATE supplies SET quantity = quantity + ? WHERE id = ?', [amount, id]);
    const updated = await fetchInventoryAlertRow(pool, 'supply', id);
    await createInventoryStatusNotifications(pool, existing, updated);

    await logInventoryAction(pool, req, {
      action: 'inventory_restock',
      description: 'Restocked a supply item',
      importantDetails: `${existing.item_name} (ID: ${id}), added ${amount}`,
      branchId: existing.branch_id,
      extraDetails: {
        category: 'supply',
        supply_id: id,
        item_name: existing.item_name,
        amount,
        new_quantity: updated.quantity,
      },
    });

    res.json({ message: 'Restocked', new_quantity: Number(existing.quantity || 0) + amount });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/supplies/:id', requireRole('admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const [rows] = await pool.query(
      'SELECT id, branch_id, supply_name FROM supplies WHERE id = ? LIMIT 1',
      [id]
    );
    if (!rows.length) return res.status(404).json({ message: 'Supply not found' });

    const item = rows[0];
    const [result] = await pool.query('DELETE FROM supplies WHERE id = ?', [id]);
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Supply not found' });

    await logInventoryAction(pool, req, {
      action: 'inventory_item_deleted',
      description: 'Deleted a supply item',
      importantDetails: `${item.supply_name} (ID: ${id})`,
      branchId: item.branch_id,
      extraDetails: {
        category: 'supply',
        item_id: id,
        item_name: item.supply_name,
      },
    });

    res.json({ message: 'Supply deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────
// MEDICINES
// ─────────────────────────────────────────────────────────────

router.get('/medicines', async (req, res) => {
  try {
    await ensureInventoryDateAddedColumns();
    const branch = inventoryBranchFilter(req, req.query.branch_id);
    const [rows] = await pool.query(
      `SELECT i.id, i.branch_id, b.name AS branch_name, b.address AS branch_address, i.medicine_name, i.generic_name,
              i.category, i.form, i.dosage, i.brand, i.supplier, i.unit, i.quantity, i.maximum_stock, i.stock_percentage,
              i.price_per_item,
              i.low_stock_threshold, i.date_added, i.created_at, i.updated_at
       FROM medicines i
       JOIN branches b ON b.id = i.branch_id
       WHERE ${branch.clause}
       ORDER BY medicine_name ASC`,
      branch.params
    );
    res.json({ medicines: enrichRows(rows) });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Server error' });
  }
});

router.post('/medicines', requireRole('receptionist', 'admin'), async (req, res) => {
  const { branch_id, medicine_name, generic_name, category, form, dosage, brand, supplier, unit, quantity, price_per_item, maximum_stock, maxStock } = req.body;

  if (!branch_id || !medicine_name || !unit) {
    return res.status(400).json({ message: 'branch_id, medicine_name, and unit are required' });
  }
  if (!validateBranchAccess(req, branch_id)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    await ensureInventoryDateAddedColumns();
    const initialQuantity = normalizeNonnegativeInt(quantity || 0);
    const maximumStockValue = normalizeNonnegativeInt(maximum_stock ?? maxStock ?? 0);
    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: 0,
      nextQuantity: initialQuantity,
      currentMaximumStock: 0,
      nextMaximumStock: maximumStockValue,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    const [result] = await pool.query(
      `INSERT INTO medicines (branch_id, medicine_name, generic_name, category, form, dosage, brand, supplier, unit, quantity, maximum_stock, price_per_item, low_stock_threshold, date_added)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 10, CURRENT_DATE)`,
      [branch_id, medicine_name, generic_name || null, category || null, form || null, dosage || null, brand || null, supplier || null, unit, initialQuantity, maximumStockValue, normalizePrice(price_per_item)]
    );

    await logInventoryAction(pool, req, {
      action: 'inventory_item_added',
      description: 'Added a new medicine item',
      importantDetails: `${medicine_name} (ID: ${result.insertId})`,
      branchId: branch_id,
      extraDetails: {
        category: 'medicine',
        item_id: result.insertId,
        item_name: medicine_name,
        quantity: initialQuantity,
      },
    });

    res.status(201).json({ id: result.insertId, message: 'Medicine added' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/medicines/:id', requireRole('receptionist', 'admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const {
    medicine_name, generic_name, category, form, dosage, brand, supplier, unit,
    quantity, price_per_item, low_stock_threshold, maximum_stock,
  } = req.body;

  try {
    const beforeRow = await fetchInventorySnapshot(pool, 'medicine', id);
    const existing = await fetchInventoryAlertRow(pool, 'medicine', id);
    if (!existing) return res.status(404).json({ message: 'Medicine not found' });
    if (!validateBranchAccess(req, existing.branch_id)) {
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: existing.quantity,
      nextQuantity: quantity,
      currentMaximumStock: existing.maximum_stock,
      nextMaximumStock: maximum_stock,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    await pool.query(
      `UPDATE medicines SET
        medicine_name = COALESCE(?, medicine_name),
        generic_name = COALESCE(?, generic_name),
        category = COALESCE(?, category),
        form = COALESCE(?, form),
        dosage = COALESCE(?, dosage),
        brand = COALESCE(?, brand),
        supplier = COALESCE(?, supplier),
        unit = COALESCE(?, unit),
        quantity = COALESCE(?, quantity),
        price_per_item = COALESCE(?, price_per_item),
        low_stock_threshold = COALESCE(?, low_stock_threshold),
        maximum_stock = COALESCE(?, maximum_stock)
       WHERE id = ?`,
      [
        optionalDbValue(medicine_name),
        optionalDbValue(generic_name),
        optionalDbValue(category),
        optionalDbValue(form),
        optionalDbValue(dosage),
        optionalDbValue(brand),
        optionalDbValue(supplier),
        optionalDbValue(unit),
        optionalDbValue(quantity),
        optionalDbValue(price_per_item),
        optionalDbValue(low_stock_threshold),
        optionalDbValue(maximum_stock),
        id,
      ]
    );

    const afterRow = await fetchInventorySnapshot(pool, 'medicine', id);
    await logInventoryUpdate(pool, req, 'medicine', beforeRow, afterRow, [
      { label: 'Medicine Name', column: 'medicine_name' },
      { label: 'Generic Name', column: 'generic_name' },
      { label: 'Category', column: 'category' },
      { label: 'Form', column: 'form' },
      { label: 'Dosage', column: 'dosage' },
      { label: 'Brand', column: 'brand' },
      { label: 'Supplier', column: 'supplier' },
      { label: 'Unit', column: 'unit' },
      { label: 'Quantity', column: 'quantity' },
      { label: 'Price per Item', column: 'price_per_item' },
      { label: 'Critical Stock Level', column: 'low_stock_threshold' },
      { label: 'Maximum Stock', column: 'maximum_stock' },
    ]);

    const updated = await fetchInventoryAlertRow(pool, 'medicine', id);
    await createInventoryStatusNotifications(pool, existing, updated);
    res.json({ message: 'Medicine updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/medicines/:id/restock', requireRole('receptionist', 'admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { amount } = req.body;

  if (!amount || amount <= 0) {
    return res.status(400).json({ message: 'amount must be a positive number' });
  }

  try {
    const existing = await fetchInventoryAlertRow(pool, 'medicine', id);
    if (!existing) return res.status(404).json({ message: 'Medicine not found' });
    if (!validateBranchAccess(req, existing.branch_id)) {
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const nextQuantity = Number(existing.quantity || 0) + Number(amount || 0);
    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: existing.quantity,
      nextQuantity,
      currentMaximumStock: existing.maximum_stock,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    await pool.query('UPDATE medicines SET quantity = quantity + ? WHERE id = ?', [amount, id]);
    const updated = await fetchInventoryAlertRow(pool, 'medicine', id);
    await createInventoryStatusNotifications(pool, existing, updated);

    await logInventoryAction(pool, req, {
      action: 'inventory_restock',
      description: 'Restocked a medicine item',
      importantDetails: `${existing.item_name} (ID: ${id}), added ${amount}`,
      branchId: existing.branch_id,
      extraDetails: {
        category: 'medicine',
        medicine_id: id,
        item_name: existing.item_name,
        amount,
        new_quantity: updated.quantity,
      },
    });

    res.json({ message: 'Restocked', new_quantity: Number(existing.quantity || 0) + amount });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/medicines/:id', requireRole('admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const [rows] = await pool.query(
      'SELECT id, branch_id, medicine_name FROM medicines WHERE id = ? LIMIT 1',
      [id]
    );
    if (!rows.length) return res.status(404).json({ message: 'Medicine not found' });

    const item = rows[0];
    const [result] = await pool.query('DELETE FROM medicines WHERE id = ?', [id]);
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Medicine not found' });

    await logInventoryAction(pool, req, {
      action: 'inventory_item_deleted',
      description: 'Deleted a medicine item',
      importantDetails: `${item.medicine_name} (ID: ${id})`,
      branchId: item.branch_id,
      extraDetails: {
        category: 'medicine',
        item_id: id,
        item_name: item.medicine_name,
      },
    });

    res.json({ message: 'Medicine deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────
// EQUIPMENT
// ─────────────────────────────────────────────────────────────

router.get('/equipment', async (req, res) => {
  try {
    await ensureInventoryDateAddedColumns();
    const branch = inventoryBranchFilter(req, req.query.branch_id);
    const [rows] = await pool.query(
      `SELECT e.id, e.branch_id, b.name AS branch_name, b.address AS branch_address, e.equipment_name, e.brand, e.supplier, e.category, e.model_number,
              e.serial_number, e.location, e.purchase_date, e.warranty_date,
              e.last_maintenance, e.next_maintenance, e.maintenance_status,
              e.assigned_to, u.name AS assigned_to_name,
              e.quantity, e.maximum_stock, e.stock_percentage,
              e.price_per_item, e.low_stock_threshold, e.date_added, e.created_at, e.updated_at
       FROM equipment e
       JOIN branches b ON b.id = e.branch_id
       LEFT JOIN users u ON u.id = e.assigned_to
       WHERE ${branch.clause.replaceAll('i.', 'e.')}
       ORDER BY e.equipment_name ASC`,
      branch.params
    );
    res.json({
      equipment: enrichRows(rows).map((row) => ({
        ...row,
        status: row.maintenance_status || row.status,
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.statusCode ? err.message : 'Server error' });
  }
});

router.post('/equipment', requireRole('receptionist', 'admin'), async (req, res) => {
  const {
    branch_id, equipment_name, brand, supplier, category, model_number, serial_number,
    location, purchase_date, warranty_date, last_maintenance, next_maintenance,
    maintenance_status, assigned_to, quantity, price_per_item, maximum_stock, maxStock,
  } = req.body;

  if (!branch_id || !equipment_name) {
    return res.status(400).json({ message: 'branch_id and equipment_name are required' });
  }
  if (!validateBranchAccess(req, branch_id)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    await ensureInventoryDateAddedColumns();
    const initialQuantity = normalizeNonnegativeInt(quantity || 1);
    const maximumStockValue = normalizeNonnegativeInt(maximum_stock ?? maxStock ?? 0);
    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: 0,
      nextQuantity: initialQuantity,
      currentMaximumStock: 0,
      nextMaximumStock: maximumStockValue,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    const [result] = await pool.query(
      `INSERT INTO equipment (branch_id, equipment_name, brand, supplier, category, model_number,
                               serial_number, location, purchase_date, warranty_date,
                               last_maintenance, next_maintenance, maintenance_status,
                               assigned_to, quantity, maximum_stock, price_per_item, low_stock_threshold, date_added)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_DATE)`,
      [
        branch_id, equipment_name, brand || null, supplier || null, category || null, model_number || null,
        serial_number || null, location || null, purchase_date || null, warranty_date || null,
        last_maintenance || null, next_maintenance || null, maintenance_status || 'Available',
        assigned_to || null, initialQuantity, maximumStockValue, normalizePrice(price_per_item), 1,
      ]
    );

    await logInventoryAction(pool, req, {
      action: 'inventory_item_added',
      description: 'Added new equipment',
      importantDetails: `${equipment_name} (ID: ${result.insertId})`,
      branchId: branch_id,
      extraDetails: {
        category: 'equipment',
        item_id: result.insertId,
        item_name: equipment_name,
        quantity: initialQuantity,
      },
    });

    res.status(201).json({ id: result.insertId, message: 'Equipment added' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/equipment/:id', requireRole('receptionist', 'admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const {
    equipment_name, brand, supplier, category, model_number, serial_number,
    location, purchase_date, warranty_date, last_maintenance, next_maintenance,
    maintenance_status, assigned_to, quantity, price_per_item,
    low_stock_threshold, maximum_stock,
  } = req.body;

  try {
    const beforeRow = await fetchInventorySnapshot(pool, 'equipment', id);
    const existing = await fetchInventoryAlertRow(pool, 'equipment', id);
    if (!existing) return res.status(404).json({ message: 'Equipment not found' });
    if (!validateBranchAccess(req, existing.branch_id)) {
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const stockLimitError = getInventoryStockLimitError({
      currentQuantity: existing.quantity,
      nextQuantity: quantity,
      currentMaximumStock: existing.maximum_stock,
      nextMaximumStock: maximum_stock,
    });
    if (stockLimitError) {
      return res.status(400).json(stockLimitError);
    }

    await pool.query(
      `UPDATE equipment SET
        equipment_name = COALESCE(?, equipment_name),
        brand = COALESCE(?, brand),
        supplier = COALESCE(?, supplier),
        category = COALESCE(?, category),
        model_number = COALESCE(?, model_number),
        serial_number = COALESCE(?, serial_number),
        location = COALESCE(?, location),
        purchase_date = COALESCE(?, purchase_date),
        warranty_date = COALESCE(?, warranty_date),
        last_maintenance = COALESCE(?, last_maintenance),
        next_maintenance = COALESCE(?, next_maintenance),
        maintenance_status = COALESCE(?, maintenance_status),
        assigned_to = COALESCE(?, assigned_to),
        quantity = COALESCE(?, quantity),
        price_per_item = COALESCE(?, price_per_item),
        low_stock_threshold = COALESCE(?, low_stock_threshold),
        maximum_stock = COALESCE(?, maximum_stock)
       WHERE id = ?`,
      [
        optionalDbValue(equipment_name),
        optionalDbValue(brand),
        optionalDbValue(supplier),
        optionalDbValue(category),
        optionalDbValue(model_number),
        optionalDbValue(serial_number),
        optionalDbValue(location),
        optionalDbValue(purchase_date),
        optionalDbValue(warranty_date),
        optionalDbValue(last_maintenance),
        optionalDbValue(next_maintenance),
        optionalDbValue(maintenance_status),
        optionalDbValue(assigned_to),
        optionalDbValue(quantity),
        optionalDbValue(price_per_item),
        optionalDbValue(low_stock_threshold),
        optionalDbValue(maximum_stock),
        id,
      ]
    );

    const afterRow = await fetchInventorySnapshot(pool, 'equipment', id);
    await logInventoryUpdate(pool, req, 'equipment', beforeRow, afterRow, [
      { label: 'Equipment Name', column: 'equipment_name' },
      { label: 'Brand', column: 'brand' },
      { label: 'Supplier', column: 'supplier' },
      { label: 'Category', column: 'category' },
      { label: 'Model Number', column: 'model_number' },
      { label: 'Serial Number', column: 'serial_number' },
      { label: 'Location', column: 'location' },
      { label: 'Purchase Date', column: 'purchase_date' },
      { label: 'Warranty Date', column: 'warranty_date' },
      { label: 'Maintenance Status', column: 'maintenance_status' },
      { label: 'Quantity', column: 'quantity' },
      { label: 'Price per Item', column: 'price_per_item' },
      { label: 'Critical Stock Level', column: 'low_stock_threshold' },
      { label: 'Maximum Stock', column: 'maximum_stock' },
    ]);

    const updated = await fetchInventoryAlertRow(pool, 'equipment', id);
    await createInventoryStatusNotifications(pool, existing, updated);
    res.json({ message: 'Equipment updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.delete('/equipment/:id', requireRole('admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const [rows] = await pool.query(
      'SELECT id, branch_id, equipment_name FROM equipment WHERE id = ? LIMIT 1',
      [id]
    );
    if (!rows.length) return res.status(404).json({ message: 'Equipment not found' });

    const item = rows[0];
    const [result] = await pool.query('DELETE FROM equipment WHERE id = ?', [id]);
    if (result.affectedRows === 0) return res.status(404).json({ message: 'Equipment not found' });

    await logInventoryAction(pool, req, {
      action: 'inventory_item_deleted',
      description: 'Deleted equipment',
      importantDetails: `${item.equipment_name} (ID: ${id})`,
      branchId: item.branch_id,
      extraDetails: {
        category: 'equipment',
        item_id: id,
        item_name: item.equipment_name,
      },
    });

    res.json({ message: 'Equipment deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────
// LOW STOCK SUMMARY (across categories, for dashboard)
// ─────────────────────────────────────────────────────────────

router.post('/purchase-expenses', requireRole('admin'), async (req, res) => {
  const {
    branch_id,
    category,
    itemName,
    supplier,
    orderQuantity,
    pricePerItem,
    maxStock,
    maximum_stock,
    date,
  } = req.body;

  const branchId = Number.parseInt(branch_id, 10);
  const itemNameValue = String(itemName || '').trim();
  const supplierValue = String(supplier || '').trim();
  const quantity = normalizeQuantity(orderQuantity, 0);
  const price = normalizePrice(pricePerItem);
  const maximumStockValue = Math.max(0, Number(maximum_stock ?? maxStock ?? 0) || 0);
  const expenseDate = date || new Date().toISOString().slice(0, 10);

  const categoryConfig = {
    medicine: {
      table: 'medicines',
      idKey: 'medicine_id',
      nameColumn: 'medicine_name',
      insertSql:
        `INSERT INTO medicines
         (branch_id, medicine_name, supplier, unit, quantity, maximum_stock, price_per_item, low_stock_threshold, date_added)
         VALUES (?, ?, ?, 'pcs', ?, ?, ?, 10, ?)`,
    },
    equipment: {
      table: 'equipment',
      idKey: 'equipment_id',
      nameColumn: 'equipment_name',
      insertSql:
        `INSERT INTO equipment
         (branch_id, equipment_name, supplier, quantity, maximum_stock, price_per_item, low_stock_threshold, date_added)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
    },
    supplies: {
      table: 'supplies',
      idKey: 'supply_id',
      nameColumn: 'supply_name',
      insertSql:
        `INSERT INTO supplies
         (branch_id, supply_name, supplier, unit, quantity, maximum_stock, price_per_item, low_stock_threshold, date_added)
         VALUES (?, ?, ?, 'pcs', ?, ?, ?, 10, ?)`,
    },
  };

  const config = categoryConfig[category];

  if (!branchId || !config || !itemNameValue || !supplierValue || !quantity) {
    return res.status(400).json({
      message: 'branch_id, category, itemName, supplier, orderQuantity, and pricePerItem are required',
    });
  }

  if (price <= 0) {
    return res.status(400).json({
      message: 'Price per item must be greater than 0.',
    });
  }

  if (!/^[A-Za-z\s]+$/.test(itemNameValue) || !/^[A-Za-z\s]+$/.test(supplierValue)) {
    return res.status(400).json({
      message: 'Special characters and numbers are not allowed.',
    });
  }

  if (!validateBranchAccess(req, branchId)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    await ensureInventoryDateAddedColumns();
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: 'Server error' });
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [existingRows] = await connection.query(
      `SELECT id, quantity, maximum_stock FROM ${config.table}
       WHERE branch_id = ? AND LOWER(${config.nameColumn}) = LOWER(?)
       LIMIT 1
       FOR UPDATE`,
      [branchId, itemNameValue]
    );

    let inventoryId;
    let newQuantity;

    if (existingRows.length) {
      const previousRow = await fetchInventoryAlertRow(connection, category, existingRows[0].id);
      inventoryId = existingRows[0].id;
      newQuantity = Number(existingRows[0].quantity || 0) + quantity;
      const effectiveMaximumStock =
        maximumStockValue > 0
          ? maximumStockValue
          : Number(existingRows[0].maximum_stock || 0);

      const stockLimitError = getInventoryStockLimitError({
        currentQuantity: existingRows[0].quantity,
        nextQuantity: newQuantity,
        currentMaximumStock: existingRows[0].maximum_stock,
        nextMaximumStock: effectiveMaximumStock,
      });
      if (stockLimitError) {
        await connection.rollback();
        return res.status(400).json(stockLimitError);
      }

      await connection.query(
        `UPDATE ${config.table}
         SET quantity = quantity + ?,
             supplier = COALESCE(NULLIF(?, ''), supplier),
             maximum_stock = COALESCE(NULLIF(?, 0), maximum_stock),
             price_per_item = ?,
             date_added = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [quantity, supplierValue, maximumStockValue, price, expenseDate, inventoryId]
      );
      const updatedRow = await fetchInventoryAlertRow(connection, category, inventoryId);
      await createInventoryStatusNotifications(connection, previousRow, updatedRow);
    } else {
      const stockLimitError = getInventoryStockLimitError({
        currentQuantity: 0,
        nextQuantity: quantity,
        currentMaximumStock: 0,
        nextMaximumStock: maximumStockValue,
      });
      if (stockLimitError) {
        await connection.rollback();
        return res.status(400).json(stockLimitError);
      }

      const [insertResult] = await connection.query(config.insertSql, [
        branchId,
        itemNameValue,
        supplierValue,
        quantity,
        maximumStockValue,
        price,
        expenseDate,
      ]);
      inventoryId = insertResult.insertId;
      newQuantity = quantity;
      const createdRow = await fetchInventoryAlertRow(connection, category, inventoryId);
      await createInventoryStatusNotifications(connection, null, createdRow);
    }

    const totalExpense = quantity * price;

    const [expenseResult] = await connection.query(
      `INSERT INTO clinic_expenses (
         branch_id, category, description, amount, expense_date, recorded_by, status
       )
       VALUES (?, ?, ?, ?, ?, ?, 'recorded')`,
      [
        branchId,
        category,
        `${itemNameValue} x ${quantity}`,
        totalExpense,
        expenseDate,
        req.user.user_id,
      ]
    );

    await logInventoryAction(connection, req, {
      action: 'inventory_purchase_expense',
      description: 'Recorded an inventory purchase expense',
      importantDetails: `${itemNameValue} x ${quantity}, total ${totalExpense}`,
      branchId,
      extraDetails: {
        category,
        [config.idKey]: inventoryId,
        item_name: itemNameValue,
        supplier: supplier || null,
        quantity_added: quantity,
        price_per_item: price,
        total_expense: totalExpense,
        expense_date: expenseDate,
        expense_id: expenseResult.insertId,
      },
    });

    await connection.commit();

    res.status(201).json({
      message: 'Expense saved and inventory updated.',
      expense_id: expenseResult.insertId,
      inventory_id: inventoryId,
      new_quantity: newQuantity,
      price_per_item: price,
    });
  } catch (err) {
    await connection.rollback();
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  } finally {
    connection.release();
  }
});

router.get('/low-stock-summary', async (req, res) => {
  const branchId = parseInt(req.query.branch_id, 10);
  if (!branchId) {
    return res.status(400).json({ message: 'branch_id query param is required' });
  }
  if (!validateBranchAccess(req, branchId)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    const [supplies] = await pool.query(
      `SELECT id, supply_name AS name, quantity, low_stock_threshold
       FROM supplies WHERE branch_id = ? AND quantity <= low_stock_threshold`,
      [branchId]
    );
    const [medicines] = await pool.query(
      `SELECT id, medicine_name AS name, quantity, low_stock_threshold
       FROM medicines WHERE branch_id = ? AND quantity <= low_stock_threshold`,
      [branchId]
    );
    const [equipment] = await pool.query(
      `SELECT id, equipment_name AS name, quantity, low_stock_threshold
       FROM equipment WHERE branch_id = ? AND quantity <= low_stock_threshold`,
      [branchId]
    );

    res.json({
      branch_id: branchId,
      total: supplies.length + medicines.length + equipment.length,
      supplies: supplies.map(s => ({ ...s, category: 'supply', status: computeStatus(s.quantity, s.low_stock_threshold) })),
      medicines: medicines.map(m => ({ ...m, category: 'medicine', status: computeStatus(m.quantity, m.low_stock_threshold) })),
      equipment: equipment.map(e => ({ ...e, category: 'equipment', status: computeStatus(e.quantity, e.low_stock_threshold) })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────
// SERVICE KIT LOOKUP — what should we pre-fill?
// ─────────────────────────────────────────────────────────────

router.get('/usage-history', requireRole('admin', 'receptionist'), async (req, res) => {
  try {
    const branch = usageHistoryBranchFilter(req, req.query.branch_id);

    const startDate = req.query.start_date ? String(req.query.start_date).slice(0, 10) : '';
    const endDate = req.query.end_date ? String(req.query.end_date).slice(0, 10) : '';

    if ((startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) || (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate))) {
      return res.status(400).json({ message: 'Invalid start_date or end_date (expected YYYY-MM-DD)' });
    }

    const whereParts = [branch.clause];
    const params = [...branch.params];

    if (startDate && endDate && startDate > endDate) {
      return res.status(400).json({ message: 'start_date must be on or before end_date' });
    }
    if (startDate) {
      whereParts.push('h.deducted_at >= ?');
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      whereParts.push('h.deducted_at < DATE_ADD(?, INTERVAL 1 DAY)');
      params.push(`${endDate} 00:00:00`);
    }

    const [rows] = await pool.query(
      `SELECT h.id,
              h.inventory_type,
              h.item_name,
              h.item_category,
              h.quantity_deducted,
              h.service_name,
              h.appointment_start_time,
              h.deducted_at,
              u.role AS deducted_by_role,
              u.name AS deducted_by_name,
              b.name AS branch_name,
              b.address AS branch_address
       FROM inventory_usage_history h
       LEFT JOIN users u ON u.id = h.deducted_by
       JOIN branches b ON b.id = h.branch_id
       WHERE ${whereParts.join(' AND ')}
       ORDER BY h.deducted_at DESC
       LIMIT 1000`,
      params
    );

    res.json({
      records: rows.map((r) => ({
        id: r.id,
        type: r.inventory_type,
        item_name: r.item_name,
        category: r.item_category,
        qty_deducted: Number(r.quantity_deducted || 0),
        service: r.service_name || null,
        appointment_date: r.appointment_start_time,
        branch_name: r.branch_name,
        branch_address: r.branch_address,
        deducted_at: r.deducted_at,
        deducted_by_role: r.deducted_by_role || null,
        deducted_by_name: r.deducted_by_name || null,
      })),
    });
  } catch (err) {
    console.error(err);
    res.status(err.statusCode || 500).json({ message: err.message || 'Server error' });
  }
});

router.get('/service-kit-history', requireRole('admin'), async (req, res) => {
  const startDate = req.query.start_date ? String(req.query.start_date).slice(0, 10) : '';
  const endDate = req.query.end_date ? String(req.query.end_date).slice(0, 10) : '';
  const branchId = req.query.branch_id ? parseInt(req.query.branch_id, 10) : null;

  if (req.query.branch_id && !branchId) {
    return res.status(400).json({ message: 'Invalid branch_id' });
  }
  if ((startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) || (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate))) {
    return res.status(400).json({ message: 'Invalid date format (expected YYYY-MM-DD)' });
  }
  if (branchId && !validateBranchAccess(req, branchId)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    const whereParts = [`al.action = 'service_kit_managed'`];
    const params = [];

    if (startDate && endDate && startDate > endDate) {
      return res.status(400).json({ message: 'start_date must be on or before end_date' });
    }
    if (startDate) {
      whereParts.push('al.created_at >= ?');
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      whereParts.push('al.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
      params.push(`${endDate} 00:00:00`);
    }

    if (branchId) {
      whereParts.push(`(
        al.branch_id = ?
        OR CAST(JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.branch_id')) AS UNSIGNED) = ?
      )`);
      params.push(branchId, branchId);
    }

    const [rows] = await pool.query(
      `SELECT al.id, al.created_at, al.details, al.branch_id,
              u.name AS changed_by_name, u.role AS changed_by_role,
              b.address AS branch_address, b.name AS branch_name
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       LEFT JOIN branches b ON b.id = al.branch_id
       WHERE ${whereParts.join(' AND ')}
       ORDER BY al.created_at DESC
       LIMIT 500`,
      params
    );

    const records = rows.map((row) => {
      const details = typeof row.details === 'string' ? JSON.parse(row.details) : (row.details || {});
      const branchDisplay = row.branch_address || details.branch_address || row.branch_name || '—';
      return {
        id: row.id,
        service_id: details.service_id || null,
        service_name: details.service_name || '—',
        items: Array.isArray(details.items) ? details.items : [],
        status: details.was_new ? 'Added' : 'Updated',
        changed_by: row.changed_by_name || row.changed_by_role || 'Admin',
        branch_address: branchDisplay,
        changed_at: row.created_at,
      };
    });

    res.json({ records });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/items/:category/:id/history', requireRole('admin', 'receptionist'), async (req, res) => {
  const categoryParam = String(req.params.category || '').toLowerCase();
  const category = categoryParam === 'supplies' ? 'supply' : categoryParam;
  const id = Number.parseInt(req.params.id, 10);
  const config = getInventoryConfig(category);

  if (!config || !id) {
    return res.status(400).json({ message: 'Invalid inventory item.' });
  }

  try {
    const item = await fetchInventorySnapshot(pool, category, id);
    if (!item) return res.status(404).json({ message: 'Inventory item not found.' });
    if (!validateBranchAccess(req, item.branch_id)) {
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const idKey = category === 'medicine' ? 'medicine_id' : category === 'equipment' ? 'equipment_id' : 'supply_id';
    const [auditRows] = await pool.query(
      `SELECT al.id, al.action, al.details, al.created_at,
              u.name AS changed_by_name, u.role AS changed_by_role
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       WHERE (
           al.action = 'inventory_item_updated'
           AND JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.category')) = ?
           AND CAST(JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.item_id')) AS UNSIGNED) = ?
         )
         OR (
           al.action = 'inventory_purchase_expense'
           AND JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.category')) IN (?, ?)
           AND CAST(JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.${idKey}')) AS UNSIGNED) = ?
         )
         OR (
           al.action = 'inventory_restock'
           AND JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.category')) = ?
           AND CAST(JSON_UNQUOTE(JSON_EXTRACT(al.details, '$.${idKey}')) AS UNSIGNED) = ?
         )
       ORDER BY al.created_at DESC
       LIMIT 300`,
      [
        category,
        id,
        category,
        category === 'supply' ? 'supplies' : category,
        id,
        category,
        id,
      ]
    );

    const [usageRows] = await pool.query(
      `SELECT h.id, h.quantity_deducted, h.service_name, h.appointment_start_time, h.deducted_at,
              u.name AS changed_by_name, u.role AS changed_by_role
       FROM inventory_usage_history h
       LEFT JOIN users u ON u.id = h.deducted_by
       WHERE h.inventory_type = ? AND h.item_id = ?
       ORDER BY h.deducted_at DESC
       LIMIT 300`,
      [category, id]
    );

    const auditRecords = auditRows.map((row) => {
      let details = {};
      try {
        details = typeof row.details === 'string' ? JSON.parse(row.details) : (row.details || {});
      } catch {
        details = {};
      }

      if (row.action === 'inventory_purchase_expense') {
        return {
          id: `audit-${row.id}`,
          action: 'Purchase Expense',
          changed_at: row.created_at,
          changed_by: row.changed_by_name || row.changed_by_role || 'Admin',
          summary: `Added ${details.quantity_added || 0} item(s) from expense input.`,
          changes: [
            { field: 'Quantity Added', before: 'N/A', after: formatAuditValue(details.quantity_added) },
            { field: 'Price per Item', before: 'N/A', after: formatAuditValue(details.price_per_item) },
            { field: 'Expense Date', before: 'N/A', after: formatAuditValue(details.expense_date) },
          ],
        };
      }

      if (row.action === 'inventory_restock') {
        return {
          id: `audit-${row.id}`,
          action: 'Restock',
          changed_at: row.created_at,
          changed_by: row.changed_by_name || row.changed_by_role || 'Staff',
          summary: `Added ${details.amount || 0} item(s).`,
          changes: [{ field: 'Quantity Added', before: 'N/A', after: formatAuditValue(details.amount) }],
        };
      }

      return {
        id: `audit-${row.id}`,
        action: 'Item Edited',
        changed_at: row.created_at,
        changed_by: row.changed_by_name || row.changed_by_role || 'Staff',
        summary: `${Array.isArray(details.changes) ? details.changes.length : 0} field(s) changed.`,
        changes: Array.isArray(details.changes) ? details.changes : [],
      };
    });

    const usageRecords = usageRows.map((row) => ({
      id: `usage-${row.id}`,
      action: 'Usage Deduction',
      changed_at: row.deducted_at,
      changed_by: row.changed_by_name || row.changed_by_role || 'Staff',
      summary: `Deducted ${Number(row.quantity_deducted || 0)} item(s)${row.service_name ? ` for ${row.service_name}` : ''}.`,
      changes: [
        { field: 'Quantity Deducted', before: 'N/A', after: formatAuditValue(row.quantity_deducted) },
        { field: 'Service', before: 'N/A', after: row.service_name || 'N/A' },
        { field: 'Appointment Date', before: 'N/A', after: formatAuditValue(row.appointment_start_time) },
      ],
    }));

    const records = [...auditRecords, ...usageRecords]
      .sort((a, b) => new Date(b.changed_at) - new Date(a.changed_at));

    res.json({
      item: {
        id: item.id,
        name: item[config.nameColumn],
        category,
        branch_id: item.branch_id,
        branch_name: item.branch_name,
      },
      records,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// ─────────────────────────────────────────────────────────────
// SERVICE KIT MANAGEMENT
// ─────────────────────────────────────────────────────────────

router.get('/service-kits', requireRole('admin', 'dentist', 'receptionist'), async (req, res) => {
  const branchId = req.query.branch_id ? Number.parseInt(req.query.branch_id, 10) : null;

  if (req.query.branch_id && (!Number.isInteger(branchId) || branchId <= 0)) {
    return res.status(400).json({ message: 'Invalid branch_id' });
  }
  if (req.user.role !== 'admin' && !branchId) {
    return res.status(400).json({ message: 'branch_id is required' });
  }
  if (branchId && !validateBranchAccess(req, branchId)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    await ensureServiceKitsBranchColumn();
    const rows = await getServiceKitRows(pool, null, branchId);
    res.json({ service_kits: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/service-kits/:serviceId', requireRole('admin', 'dentist', 'receptionist'), async (req, res) => {
  const serviceId = parseInt(req.params.serviceId, 10);
  const branchId = req.query.branch_id ? parseInt(req.query.branch_id, 10) : null;

  if (!Number.isInteger(serviceId) || serviceId <= 0) {
    return res.status(400).json({ message: 'Invalid service ID' });
  }
  if (req.query.branch_id && (!Number.isInteger(branchId) || branchId <= 0)) {
    return res.status(400).json({ message: 'Invalid branch_id' });
  }
  if (req.user.role !== 'admin' && !branchId) {
    return res.status(400).json({ message: 'branch_id is required' });
  }
  if (branchId && !validateBranchAccess(req, branchId)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  try {
    await ensureServiceKitsBranchColumn();
    const record = await getServiceKitRecord(pool, serviceId, branchId);
    res.json({ service_kit: record });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

router.put('/service-kits/:serviceId', requireRole('admin', 'receptionist'), async (req, res) => {
  const serviceId = parseInt(req.params.serviceId, 10);
  const { branch_id, notes, items } = req.body;
  const auditBranchId = branch_id ? parseInt(branch_id, 10) : null;

  if (!Number.isInteger(serviceId) || serviceId <= 0) return res.status(400).json({ message: 'Invalid service ID' });
  if (!Array.isArray(items)) return res.status(400).json({ message: 'items must be an array' });
  if (!Number.isInteger(auditBranchId) || auditBranchId <= 0) return res.status(400).json({ message: 'A valid branch_id is required' });
  if (!validateBranchAccess(req, auditBranchId)) {
    return res.status(403).json({ message: 'No access to this branch' });
  }

  const conn = await pool.getConnection();

  try {
    await ensureServiceKitsBranchColumn();
    await conn.beginTransaction();

    const [serviceRows] = await conn.query(
      'SELECT id, name FROM services WHERE id = ? LIMIT 1',
      [serviceId]
    );
    if (!serviceRows.length) {
      await conn.rollback();
      return res.status(404).json({ message: 'Service not found' });
    }

    const [kitRows] = await conn.query(
      'SELECT id FROM service_kits WHERE service_id = ? AND branch_id <=> ? LIMIT 1',
      [serviceId, auditBranchId]
    );

    let kitId;
    const wasNew = kitRows.length === 0;

    if (wasNew) {
      const [insertKit] = await conn.query(
        'INSERT INTO service_kits (service_id, branch_id, notes) VALUES (?, ?, ?)',
        [serviceId, auditBranchId, notes || null]
      );
      kitId = insertKit.insertId;
    } else {
      kitId = kitRows[0].id;
      await conn.query(
        'UPDATE service_kits SET notes = ? WHERE id = ?',
        [notes || null, kitId]
      );
      await conn.query('DELETE FROM service_kit_items WHERE service_kit_id = ?', [kitId]);
    }

    for (const item of items) {
      const category = String(item.category || '').toLowerCase();
      const inventoryId = parseInt(item.inventory_id, 10);
      const quantity = Number(item.quantity || 0);

      if (!['supply', 'medicine', 'equipment'].includes(category) || !inventoryId || quantity <= 0) {
        await conn.rollback();
        return res.status(400).json({ message: 'Invalid service kit item.' });
      }

      await conn.query(
        `INSERT INTO service_kit_items (service_kit_id, category, inventory_id, quantity)
         VALUES (?, ?, ?, ?)`,
        [kitId, category, inventoryId, quantity]
      );
    }

    const [branchRows] = auditBranchId
      ? await conn.query('SELECT address, name FROM branches WHERE id = ? LIMIT 1', [auditBranchId])
      : [[]];

    await logInventoryAction(conn, req, {
      action: 'service_kit_managed',
      description: wasNew ? 'Created a service kit' : 'Updated a service kit',
      importantDetails: `${serviceRows[0].name} (Service ID: ${serviceId})`,
      branchId: auditBranchId,
      extraDetails: {
        service_id: serviceId,
        service_name: serviceRows[0].name,
        kit_id: kitId,
        branch_id: auditBranchId,
        branch_name: branchRows[0]?.name || null,
        branch_address: branchRows[0]?.address || null,
        was_new: wasNew,
        notes: notes || null,
        items,
      },
    });

    await conn.commit();

    const savedItems = await getServiceKitRows(pool, serviceId, auditBranchId);
    res.json({ service_id: serviceId, branch_id: auditBranchId, kit_id: kitId, notes, items: savedItems });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  } finally {
    conn.release();
  }
});

// ─────────────────────────────────────────────────────────────
// APPOINTMENT INVENTORY CONSUMPTION
// ─────────────────────────────────────────────────────────────

router.post('/appointments/:appointmentId/consumption', requireRole('dentist', 'receptionist', 'admin'), async (req, res) => {
  const appointmentId = Number.parseInt(req.params.appointmentId, 10);
  const { items, mark_complete } = req.body;
  if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
    return res.status(400).json({ message: 'Invalid appointment ID' });
  }
  const userId = req.user.user_id;
  const role = req.user.role;

  if (!Array.isArray(items)) {
    return res.status(400).json({ message: 'items must be an array' });
  }

  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [apptRows] = await conn.query(
      `SELECT id, dentist_id, branch_id, service_id, start_time, status
       FROM appointments WHERE id = ? FOR UPDATE`,
      [appointmentId]
    );
    if (apptRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ message: 'Appointment not found' });
    }

    const appt = apptRows[0];

    if (role === 'dentist' && appt.dentist_id !== userId) {
      await conn.rollback();
      return res.status(403).json({ message: 'You are not the dentist for this appointment' });
    }
    if (!validateBranchAccess(req, appt.branch_id)) {
      await conn.rollback();
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const [existingRows] = await conn.query(
      `SELECT category, item_id, quantity_used
       FROM appointment_consumption
       WHERE appointment_id = ?`,
      [appointmentId]
    );
    if (existingRows.length > 0) {
      await conn.rollback();
      return res.status(409).json({ message: 'Consumption has already been recorded. Use the update endpoint instead.' });
    }

    const serviceId = appt.service_id || null;
    let serviceName = null;

    try {
      const [serviceRows] = await conn.query('SELECT name FROM services WHERE id = ?', [serviceId]);
      serviceName = serviceRows.length ? serviceRows[0].name : null;
    } catch {
      serviceName = null;
    }

    const decrementResults = [];

    for (const item of items) {
      const category = String(item?.category || '').trim().toLowerCase();
      const inventory_id = Number.parseInt(item?.inventory_id, 10);
      const quantity_used = Number(item?.quantity_used);

      if (!Number.isInteger(inventory_id) || inventory_id <= 0 || !Number.isFinite(quantity_used) || quantity_used <= 0) {
        await conn.rollback();
        return res.status(400).json({
          message: 'Each item needs category, inventory_id, and positive quantity_used',
        });
      }

      const validCategories = {
        supply: 'supplies',
        medicine: 'medicines',
        equipment: 'equipment',
      };
      const nameColumns = {
        supply: 'supply_name',
        medicine: 'medicine_name',
        equipment: 'equipment_name',
      };

      if (!validCategories[category]) {
        await conn.rollback();
        return res.status(400).json({ message: `Invalid category: ${category}` });
      }

      const table = validCategories[category];
      const nameCol = nameColumns[category];

      const [invRows] = await conn.query(
        `SELECT id, branch_id, ${nameCol} AS name, category AS item_category, quantity
         FROM ${table}
         WHERE id = ?
         FOR UPDATE`,
        [inventory_id]
      );

      if (invRows.length === 0) {
        await conn.rollback();
        return res.status(404).json({ message: `${category} id ${inventory_id} not found` });
      }

      const invItem = invRows[0];
      const previousInventoryRow = await fetchInventoryAlertRow(conn, category, inventory_id);

      if (Number(invItem.branch_id) !== Number(appt.branch_id)) {
        await conn.rollback();
        return res.status(400).json({ message: `${invItem.name} is not at this appointment's branch` });
      }

      if (invItem.quantity < quantity_used) {
        await conn.rollback();
        return res.status(400).json({
          message: `Insufficient stock for ${invItem.name}: have ${invItem.quantity}, need ${quantity_used}`,
        });
      }

      await conn.query(
        `UPDATE ${table} SET quantity = quantity - ? WHERE id = ?`,
        [quantity_used, inventory_id]
      );

      const updatedInventoryRow = await fetchInventoryAlertRow(conn, category, inventory_id);
      await createInventoryStatusNotifications(conn, previousInventoryRow, updatedInventoryRow);

      await conn.query(
        `INSERT INTO appointment_consumption
         (appointment_id, category, item_id, item_name, quantity_used, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [appointmentId, category, inventory_id, invItem.name, quantity_used, userId]
      );

      const inventoryType =
        category === 'medicine' ? 'medicine' :
        category === 'equipment' ? 'equipment' : 'supply';

      await conn.query(
        `INSERT INTO inventory_usage_history
         (appointment_id, branch_id, inventory_type, item_id, item_name, item_category, quantity_deducted,
          service_id, service_name, appointment_start_time, deducted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          appointmentId,
          appt.branch_id,
          inventoryType,
          inventory_id,
          invItem.name,
          invItem.item_category || null,
          quantity_used,
          serviceId,
          serviceName,
          appt.start_time || null,
          userId,
        ]
      );

      decrementResults.push({
        category,
        item_id: inventory_id,
        item_name: invItem.name,
        quantity_used,
        new_quantity: invItem.quantity - quantity_used,
      });
    }

    if (mark_complete && appt.status === 'scheduled') {
      await conn.query(
        `UPDATE appointments SET status = 'completed' WHERE id = ?`,
        [appointmentId]
      );
    }

    await logInventoryAction(conn, req, {
      action: 'appointment_consumption',
      description: 'Recorded inventory usage for an appointment',
      importantDetails: `Appointment ID: ${appointmentId}, ${items.length} item(s)`,
      branchId: appt.branch_id,
      extraDetails: {
        appointment_id: appointmentId,
        items_count: items.length,
        items: decrementResults,
      },
    });

    if (role === 'receptionist' && appt.dentist_id) {
      const receptionistName = req.user?.name || 'Receptionist';
      await conn.query(
        `INSERT INTO notifications (user_id, type, title, body, related_type, related_id)
         VALUES (?, 'service_kit_submitted', 'Service Kit Submitted', ?, 'appointment', ?)`,
        [
          appt.dentist_id,
          `${receptionistName} submitted the service kit for your completed appointment #${appointmentId}.`,
          appointmentId,
        ]
      );
    }

    await conn.commit();

    res.json({
      message: 'Consumption recorded',
      appointment_id: appointmentId,
      status: mark_complete && appt.status === 'scheduled' ? 'completed' : appt.status,
      items: decrementResults,
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  } finally {
    conn.release();
  }
});

router.put('/appointments/:appointmentId/consumption', requireRole('dentist', 'receptionist', 'admin'), async (req, res) => {
  const appointmentId = Number.parseInt(req.params.appointmentId, 10);
  const { items } = req.body;
  if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
    return res.status(400).json({ message: 'Invalid appointment ID' });
  }
  const userId = req.user.user_id;
  const role = req.user.role;

  if (!Array.isArray(items)) {
    return res.status(400).json({ message: 'items must be an array' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [apptRows] = await conn.query(
      `SELECT id, dentist_id, branch_id, service_id, start_time, status
       FROM appointments WHERE id = ? FOR UPDATE`,
      [appointmentId]
    );
    if (apptRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ message: 'Appointment not found' });
    }
    const appt = apptRows[0];

    if (role === 'dentist' && appt.dentist_id !== userId) {
      await conn.rollback();
      return res.status(403).json({ message: 'You are not the dentist for this appointment' });
    }
    if (!validateBranchAccess(req, appt.branch_id)) {
      await conn.rollback();
      return res.status(403).json({ message: 'No access to this branch' });
    }

    const [existingRows] = await conn.query(
      `SELECT category, item_id, quantity_used
       FROM appointment_consumption
       WHERE appointment_id = ?`,
      [appointmentId]
    );
    if (existingRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ message: 'No existing service kit submission to edit' });
    }

    const [existingReceptionistSubmitters] = await conn.query(
      `SELECT DISTINCT ac.recorded_by AS user_id
       FROM appointment_consumption ac
       JOIN users u ON u.id = ac.recorded_by
       WHERE ac.appointment_id = ?
         AND u.role = 'receptionist'`,
      [appointmentId]
    );

    const tableByCategory = {
      supply: 'supplies',
      medicine: 'medicines',
      equipment: 'equipment',
    };

    for (const row of existingRows) {
      const table = tableByCategory[row.category];
      if (!table) continue;

      await conn.query(
        `UPDATE ${table} SET quantity = quantity + ? WHERE id = ? AND branch_id = ?`,
        [Number(row.quantity_used || 0), row.item_id, appt.branch_id]
      );
    }

    await conn.query('DELETE FROM appointment_consumption WHERE appointment_id = ?', [appointmentId]);
    await conn.query('DELETE FROM inventory_usage_history WHERE appointment_id = ?', [appointmentId]);

    const serviceId = appt.service_id || null;
    let serviceName = null;

    try {
      const [serviceRows] = await conn.query('SELECT name FROM services WHERE id = ?', [serviceId]);
      serviceName = serviceRows.length ? serviceRows[0].name : null;
    } catch {
      serviceName = null;
    }

    const decrementResults = [];

    for (const item of items) {
      const category = String(item?.category || '').trim().toLowerCase();
      const inventory_id = Number.parseInt(item?.inventory_id, 10);
      const quantity_used = Number(item?.quantity_used);

      if (!Number.isInteger(inventory_id) || inventory_id <= 0 || !Number.isFinite(quantity_used) || quantity_used <= 0) {
        await conn.rollback();
        return res.status(400).json({
          message: 'Each item needs category, inventory_id, and positive quantity_used',
        });
      }

      const validCategories = {
        supply: 'supplies',
        medicine: 'medicines',
        equipment: 'equipment',
      };
      const nameColumns = {
        supply: 'supply_name',
        medicine: 'medicine_name',
        equipment: 'equipment_name',
      };

      if (!validCategories[category]) {
        await conn.rollback();
        return res.status(400).json({ message: `Invalid category: ${category}` });
      }

      const table = validCategories[category];
      const nameCol = nameColumns[category];

      const [invRows] = await conn.query(
        `SELECT id, branch_id, ${nameCol} AS name, category AS item_category, quantity
         FROM ${table}
         WHERE id = ?
         FOR UPDATE`,
        [inventory_id]
      );

      if (invRows.length === 0) {
        await conn.rollback();
        return res.status(404).json({ message: `${category} id ${inventory_id} not found` });
      }

      const invItem = invRows[0];
      const previousInventoryRow = await fetchInventoryAlertRow(conn, category, inventory_id);

      if (Number(invItem.branch_id) !== Number(appt.branch_id)) {
        await conn.rollback();
        return res.status(400).json({ message: `${invItem.name} is not at this appointment's branch` });
      }

      if (invItem.quantity < quantity_used) {
        await conn.rollback();
        return res.status(400).json({
          message: `Insufficient stock for ${invItem.name}: have ${invItem.quantity}, need ${quantity_used}`,
        });
      }

      await conn.query(
        `UPDATE ${table} SET quantity = quantity - ? WHERE id = ?`,
        [quantity_used, inventory_id]
      );

      const updatedInventoryRow = await fetchInventoryAlertRow(conn, category, inventory_id);
      await createInventoryStatusNotifications(conn, previousInventoryRow, updatedInventoryRow);

      await conn.query(
        `INSERT INTO appointment_consumption
         (appointment_id, category, item_id, item_name, quantity_used, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [appointmentId, category, inventory_id, invItem.name, quantity_used, userId]
      );

      const inventoryType =
        category === 'medicine' ? 'medicine' :
        category === 'equipment' ? 'equipment' : 'supply';

      await conn.query(
        `INSERT INTO inventory_usage_history
         (appointment_id, branch_id, inventory_type, item_id, item_name, item_category, quantity_deducted,
          service_id, service_name, appointment_start_time, deducted_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          appointmentId,
          appt.branch_id,
          inventoryType,
          inventory_id,
          invItem.name,
          invItem.item_category || null,
          quantity_used,
          serviceId,
          serviceName,
          appt.start_time || null,
          userId,
        ]
      );

      decrementResults.push({
        category,
        item_id: inventory_id,
        item_name: invItem.name,
        quantity_used,
        new_quantity: invItem.quantity - quantity_used,
      });
    }

    await logInventoryAction(conn, req, {
      action: 'appointment_consumption_updated',
      description: 'Updated inventory usage for an appointment',
      importantDetails: `Appointment ID: ${appointmentId}, ${items.length} item(s)`,
      branchId: appt.branch_id,
      extraDetails: {
        appointment_id: appointmentId,
        items_count: items.length,
        items: decrementResults,
      },
    });

    if (role === 'receptionist' && appt.dentist_id) {
      const receptionistName = req.user?.name || 'Receptionist';
      await conn.query(
        `INSERT INTO notifications (user_id, type, title, body, related_type, related_id)
         VALUES (?, 'service_kit_updated', 'Service Kit Updated', ?, 'appointment', ?)`,
        [
          appt.dentist_id,
          `${receptionistName} edited the service kit for your completed appointment #${appointmentId}.`,
          appointmentId,
        ]
      );
    }

    if (role === 'dentist' && existingReceptionistSubmitters.length > 0) {
      const dentistName = req.user?.name || 'Dentist';
      const appointmentSchedule = appt.start_time
        ? String(appt.start_time)
        : 'the recorded schedule';
      const rowsToInsert = existingReceptionistSubmitters.filter((row) => Number(row.user_id) > 0);

      if (rowsToInsert.length > 0) {
        await conn.query(
          `INSERT INTO notifications (user_id, type, title, body, related_type, related_id)
           VALUES ${rowsToInsert.map(() => "(?, 'service_kit_updated_by_dentist', 'Service Kit Edited', ?, 'appointment', ?)").join(', ')}`,
          rowsToInsert.flatMap((row) => [
            row.user_id,
            `${dentistName} edited the service kit you submitted for appointment #${appointmentId} scheduled at ${appointmentSchedule}.`,
            appointmentId,
          ])
        );
      }
    }

    await conn.commit();

    res.json({
      message: 'Consumption updated',
      appointment_id: appointmentId,
      items: decrementResults,
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  } finally {
    conn.release();
  }
});

module.exports = router;