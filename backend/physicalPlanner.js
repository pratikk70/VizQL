/**
 * Physical Plan Generator — with Index Simulation
 *
 * Index Registry
 * ──────────────
 * A module-level Set of "table.column" keys.
 * Register indexes before planning:
 *
 *   const { registerIndex, clearIndexes } = require('./physicalPlanner');
 *   registerIndex('employees', 'salary');
 *   registerIndex('orders', 'customer_id');
 *
 * Or pass them declaratively through generateAllPlans(logicalPlan, indexes):
 *
 *   generateAllPlans(logicalPlan, [
 *     { table: 'employees', column: 'salary' },
 *     { table: 'orders',    column: 'customer_id' }
 *   ]);
 *
 * IndexScan compatibility
 * ───────────────────────
 * IndexScan is a strict superset of SeqScan — it keeps every field
 * executionEngine.js reads (table, alias, estimatedRows, children: []).
 * executionEngine.js needs only one new dispatcher case:
 *
 *   case 'IndexScan': return executeSeqScan(node, tables, steps);
 *
 * Cost model
 * ──────────
 * SeqScan  : io(totalRows) + cpu(totalRows)
 * IndexScan: io(matchedRows) + cpu(matchedRows)   where matchedRows = totalRows * selectivity
 *
 * For a highly-selective predicate (salary = 50000, sel ≈ 0.10):
 *   1000-row table → SeqScan reads 10 pages; IndexScan reads 1 page.
 * For a low-selectivity predicate (salary != 0, sel ≈ 0.90):
 *   Costs nearly equal → optimizer will prefer SeqScan (no index overhead).
 */

const { expressionToString } = require('./logicalPlanner');

// ─── Index Registry ───────────────────────────────────────────────────────────

/**
 * Global index registry: Set<"table.column">
 * Shared by all planning functions in this module.
 */
const _indexRegistry = new Set();

/**
 * Register a simulated B-tree index on table.column.
 * @param {string} table
 * @param {string} column
 */
function registerIndex(table, column) {
  _indexRegistry.add(`${table}.${column}`.toLowerCase());
}

/**
 * Remove all registered indexes (useful between test runs).
 */
function clearIndexes() {
  _indexRegistry.clear();
}

/**
 * Returns true if an index exists for this table+column combination.
 * @param {string} table
 * @param {string} column
 * @returns {boolean}
 */
function hasIndex(table, column) {
  return _indexRegistry.has(`${table}.${column}`.toLowerCase());
}

/**
 * Bulk-register indexes from an array of { table, column } objects.
 * Used by generateAllPlans to support per-query declarative index config.
 * @param {{ table: string, column: string }[]} indexes
 */
function applyIndexList(indexes = []) {
  for (const { table, column } of indexes) {
    registerIndex(table, column);
  }
}

// ─── Selectivity for IndexScan cost ──────────────────────────────────────────
//
// Same operator selectivity table used in optimizer.js.
// Kept local here so physicalPlanner has no dependency on optimizer.
//
const _SEL = {
  '=':    0.10,
  '!=':   0.90,
  '<>':   0.90,
  '<':    0.30,
  '>':    0.30,
  '<=':   0.35,
  '>=':   0.35,
  'LIKE': 0.20,
  default: 0.30
};

function _selectivity(condition) {
  if (!condition) return _SEL.default;
  const op = (condition.operator || '').toUpperCase();
  return _SEL[op] ?? _SEL.default;
}

// ─── Cost Helpers ─────────────────────────────────────────────────────────────

const ROWS_PER_PAGE = 100;
const IO_FACTOR     = 1.0;
const CPU_FACTOR    = 0.25;

function _pages(rows)   { return Math.ceil(rows / ROWS_PER_PAGE); }
function _ioCost(rows)  { return _pages(rows) * IO_FACTOR; }
function _cpuCost(rows) { return rows * CPU_FACTOR; }

function computeSeqScanCost(rows) {
  return _ioCost(rows) + _cpuCost(rows);
}

function computeIndexScanCost(totalRows, selectivity) {
  const matched = Math.max(1, Math.floor(totalRows * selectivity));
  // Random I/O on matched pages only + CPU for matched rows
  // Add a small per-index-lookup overhead (logarithmic B-tree traversal ~ 2 pages)
  return _ioCost(matched) + _cpuCost(matched) + 2 * IO_FACTOR;
}

// ─── Column Extraction from Condition AST ────────────────────────────────────
//
// Walks a condition node to find the first Identifier column reference.
// Used to determine whether a Selection's predicate targets an indexed column.
//
function _extractColumns(expr) {
  if (!expr) return [];

  if (expr.type === 'Identifier') {
    return [{ table: expr.table || null, column: expr.column }];
  }

  const cols = [];
  if (expr.left)    cols.push(..._extractColumns(expr.left));
  if (expr.right)   cols.push(..._extractColumns(expr.right));
  if (expr.operand) cols.push(..._extractColumns(expr.operand));
  return cols;
}

/**
 * Given a Selection node's condition and the table being scanned,
 * returns the first column reference that has a registered index.
 * Returns null if no indexed column is found.
 *
 * @param {object} condition  — AST condition node from the Selection
 * @param {string} tableName  — the table being scanned
 * @returns {{ column: string, selectivity: number } | null}
 */
function _findIndexableColumn(condition, tableName) {
  const cols = _extractColumns(condition);

  for (const { table, column } of cols) {
    // Match if the column's table qualifier matches (or is absent)
    const targetTable = table || tableName;
    if (hasIndex(targetTable, column)) {
      return {
        column,
        selectivity: _selectivity(condition)
      };
    }
  }

  return null;
}

// ─── Builders ─────────────────────────────────────────────────────────────────

function buildSeqScan(node) {
  const rows = node.estimatedRows || 1000;
  return {
    physicalType:  'SeqScan',
    table:         node.table,
    alias:         node.alias,
    estimatedRows: rows,
    estimatedCost: computeSeqScanCost(rows),
    id:            node.id,
    description:   `SeqScan on ${node.table}`,
    children:      []
  };
}

/**
 * Build an IndexScan node.
 *
 * Compatible with executionEngine.js — keeps all SeqScan fields.
 * Adds:
 *   indexColumn   : string   — the column the index is on
 *   indexType     : string   — always 'btree' in this simulation
 *   selectivity   : number   — fraction of rows the index will return
 *
 * executionEngine.js should add one case to its dispatcher:
 *   case 'IndexScan': return executeSeqScan(node, tables, steps);
 */
function buildIndexScan(node, indexColumn, selectivity) {
  const totalRows  = node.estimatedRows || 1000;
  const matchedRows = Math.max(1, Math.floor(totalRows * selectivity));

  return {
    physicalType:  'IndexScan',
    table:         node.table,
    alias:         node.alias,
    estimatedRows: matchedRows,        // ← key difference vs SeqScan
    estimatedCost: computeIndexScanCost(totalRows, selectivity),
    id:            node.id,
    description:   `IndexScan on ${node.table} using idx_${node.table}_${indexColumn}`,
    // Index metadata (informational — not used by executionEngine)
    indexColumn,
    indexType:    'btree',
    selectivity,
    totalRows,
    children:     []
  };
}

function buildNestedLoopJoin(left, right, node) {
  const cost =
    left.estimatedCost +
    left.estimatedRows * right.estimatedRows;

  return {
    physicalType:  'NestedLoopJoin',
    condition:     node.condition,
    conditionText: node.conditionText,
    estimatedRows: Math.floor(left.estimatedRows * right.estimatedRows * 0.1),
    estimatedCost: cost,
    id:            node.id,
    children:      [left, right],
    description:   `NestedLoopJoin ON ${node.conditionText}`
  };
}

function buildHashJoin(left, right, node) {
  const cost =
    left.estimatedCost +
    right.estimatedCost +
    left.estimatedRows +
    right.estimatedRows;

  return {
    physicalType:  'HashJoin',
    condition:     node.condition,
    conditionText: node.conditionText,
    estimatedRows: Math.floor((left.estimatedRows + right.estimatedRows) * 0.3),
    estimatedCost: cost,
    id:            node.id,
    children:      [left, right],
    description:   `HashJoin ON ${node.conditionText}`
  };
}

function buildFilter(child, node) {
  return {
    physicalType:  'Filter',
    condition:     node.condition,
    conditionText: node.conditionText,
    estimatedRows: Math.floor(child.estimatedRows * 0.3),
    estimatedCost: child.estimatedCost + child.estimatedRows * 0.1,
    id:            node.id,
    children:      [child],
    description:   `Filter ${node.conditionText}`
  };
}

function buildProject(child, node) {
  return {
    physicalType:  'Project',
    columns:       node.columns,
    estimatedRows: child.estimatedRows,
    estimatedCost: child.estimatedCost + child.estimatedRows * 0.05,
    id:            node.id,
    children:      [child],
    description:   `Project`
  };
}

// ─── Recursive Builder ────────────────────────────────────────────────────────
//
// Added parameter: parentSelection
//   When buildPhysicalPlan recurses into a TableScan, it receives the
//   Selection node that sits directly above it (if any). This lets
//   buildPhysicalPlan check whether the filter targets an indexed column
//   WITHOUT restructuring the logical plan tree.
//
function buildPhysicalPlan(node, strategy = 'auto', parentSelection = null) {
  if (!node) return null;

  switch (node.nodeType) {

    // ── TableScan → SeqScan or IndexScan ─────────────────────────────────────
    case 'TableScan': {
      // Check whether the parent Selection filters on an indexed column
      if (parentSelection?.condition) {
        const hit = _findIndexableColumn(parentSelection.condition, node.table);
        if (hit) {
          return buildIndexScan(node, hit.column, hit.selectivity);
        }
      }
      return buildSeqScan(node);
    }

    // ── Selection → Filter (or absorbed into IndexScan) ──────────────────────
    case 'Selection': {
      // Pass ourselves down as parentSelection so the child TableScan
      // can decide if it should become an IndexScan.
      const child = buildPhysicalPlan(node.children[0], strategy, node);

      // If the child became an IndexScan it already incorporates the
      // selectivity — wrap in a lightweight Filter only for the engine
      // (which still needs to evaluate the predicate row-by-row).
      // The cost of the Filter on top of an IndexScan is near-zero because
      // estimatedRows is already the post-index count.
      return buildFilter(child, node);
    }

    case 'Projection': {
      const child = buildPhysicalPlan(node.children[0], strategy);
      return buildProject(child, node);
    }

    case 'Join': {
      const left  = buildPhysicalPlan(node.children[0], strategy);
      const right = buildPhysicalPlan(node.children[1], strategy);

      if (strategy === 'nestedloop') return buildNestedLoopJoin(left, right, node);
      if (strategy === 'hash')       return buildHashJoin(left, right, node);

      // Auto: prefer HashJoin when right side is smaller
      return right.estimatedRows < left.estimatedRows
        ? buildHashJoin(left, right, node)
        : buildNestedLoopJoin(left, right, node);
    }

    default:
      throw new Error(`Unknown logical node type: ${node.nodeType}`);
  }
}

// ─── Swap Join Order ──────────────────────────────────────────────────────────

function swapJoinOrder(node) {
  if (!node) return node;

  if (node.nodeType === 'Join') {
    const temp       = node.children[0];
    node.children[0] = node.children[1];
    node.children[1] = temp;
  }

  if (node.children) {
    node.children = node.children.map(swapJoinOrder);
  }

  return node;
}

// ─── Cost Traversal ───────────────────────────────────────────────────────────

function collectTotalCost(node) {
  if (!node) return 0;
  let total = node.estimatedCost || 0;
  if (node.children) {
    for (const child of node.children) total += collectTotalCost(child);
  }
  return total;
}

// ─── Generate All Plans ───────────────────────────────────────────────────────
//
// generateAllPlans(logicalPlan, indexes?)
//
// indexes — optional array of { table, column } objects.
//   If provided, they are applied to the registry before planning and
//   cleared afterwards (so they don't pollute subsequent calls).
//   If you manage indexes manually via registerIndex(), omit this argument.
//
// Returns the same shape as before:
//   [{ strategy, label, plan, totalCost, recommended? }]
//
function generateAllPlans(logicalPlan, indexes = []) {
  // Apply declarative indexes for this planning session
  const declarative = indexes.length > 0;
  if (declarative) applyIndexList(indexes);

  const plans = [];

  // ── Normal plans ─────────────────────────────────────────────────────────
  for (const strategy of ['nestedloop', 'hash']) {
    const plan = buildPhysicalPlan(logicalPlan, strategy);
    plans.push({
      strategy,
      label:     strategy,
      plan,
      totalCost: collectTotalCost(plan)
    });
  }

  // ── Swapped join-order plans ──────────────────────────────────────────────
  const swapped = swapJoinOrder(JSON.parse(JSON.stringify(logicalPlan)));

  for (const strategy of ['nestedloop', 'hash']) {
    const plan = buildPhysicalPlan(swapped, strategy);
    plans.push({
      strategy:  `${strategy}_swapped`,
      label:     `${strategy} (swapped)`,
      plan,
      totalCost: collectTotalCost(plan)
    });
  }

  // Clean up declarative indexes so they don't bleed into later calls
  if (declarative) clearIndexes();

  plans.sort((a, b) => a.totalCost - b.totalCost);
  plans[0].recommended = true;

  return plans;
}

// ─── Exports ──────────────────────────────────────────────────────────────────

module.exports = {
  // Plan generation (existing API — unchanged)
  buildPhysicalPlan,
  generateAllPlans,

  // Index management (new)
  registerIndex,
  clearIndexes,
  hasIndex
};