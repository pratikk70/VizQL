/**
 * Cost-Based Optimizer
 *
 * Cost model:
 *   total_cost = io_cost + cpu_cost
 *
 *   io_cost  = pages_accessed * IO_FACTOR
 *            pages = ceil(rows / ROWS_PER_PAGE)
 *
 *   cpu_cost = rows_processed * CPU_FACTOR
 *
 * Per-operator formulas (see COST MODEL section below):
 *   SeqScan       : io(rows) + cpu(rows)
 *   Filter        : cpu(rows * selectivity_factor)
 *   NestedLoopJoin: cpu(left * right)               ← O(N²), no memory needed
 *   HashJoin      : cpu(left + right) + mem(right)  ← O(N), but needs memory
 *   MergeJoin     : cpu(left + right) + sort_cost   ← O(N log N) when unsorted
 */

// ─── Tuning Constants ────────────────────────────────────────────────────────

const IO_FACTOR      = 1.0;   // cost per page I/O
const CPU_FACTOR     = 0.25;  // cost per row comparison (CPU is faster than IO)
const MEMORY_FACTOR  = 0.1;   // cost per row held in memory (hash table overhead)
const ROWS_PER_PAGE  = 100;   // assumed page size

// ─── Selectivity Table ───────────────────────────────────────────────────────
//
// Selectivity = fraction of rows expected to PASS a predicate.
// Lower = more selective = fewer output rows.
//
//   '='    → equality: ~10% of rows match (high selectivity)
//   '<'/>  → range:    ~30% of rows match
//   '!='   → not-eq:   ~90% of rows match (low selectivity, most rows pass)
//   'LIKE' → pattern:  ~20% of rows match
//   'AND'  → multiply  individual selectivities
//   'OR'   → 1 - (1 - s1)(1 - s2)  (approximated as 0.6 here)
//
const SELECTIVITY = {
  '=':    0.10,
  '!=':   0.90,
  '<>':   0.90,
  '<':    0.30,
  '>':    0.30,
  '<=':   0.35,
  '>=':   0.35,
  'LIKE': 0.20,
  'AND':  0.10,  // conservative; both conditions must pass
  'OR':   0.60,
  default: 0.30
};

// ─── Cost Helpers ────────────────────────────────────────────────────────────

function pages(rows) {
  return Math.ceil(rows / ROWS_PER_PAGE);
}

function ioCost(rows) {
  return pages(rows) * IO_FACTOR;
}

function cpuCost(rows) {
  return rows * CPU_FACTOR;
}

function memoryCost(rows) {
  return rows * MEMORY_FACTOR;
}

function sortCost(rows) {
  // O(N log N) sort, normalised to same scale as cpuCost
  return rows > 0 ? rows * Math.log2(rows) * CPU_FACTOR : 0;
}

// ─── Selectivity Estimation ──────────────────────────────────────────────────
//
// Walks the condition AST to estimate what fraction of rows survive.
// Falls back to the default (0.30) for unknown expression types.
//
function estimateSelectivity(condition) {
  if (!condition) return 1.0;

  switch (condition.type) {
    case 'BinaryExpression': {
      const op = (condition.operator || '').toUpperCase();

      // Logical operators: recurse into both sides
      if (op === 'AND') {
        const l = estimateSelectivity(condition.left);
        const r = estimateSelectivity(condition.right);
        return l * r; // independence assumption
      }
      if (op === 'OR') {
        const l = estimateSelectivity(condition.left);
        const r = estimateSelectivity(condition.right);
        return 1 - (1 - l) * (1 - r);
      }

      return SELECTIVITY[op] ?? SELECTIVITY.default;
    }

    case 'UnaryExpression':
      if ((condition.operator || '').toUpperCase() === 'NOT') {
        return 1 - estimateSelectivity(condition.operand);
      }
      return SELECTIVITY.default;

    default:
      return SELECTIVITY.default;
  }
}

// ─── Per-Operator Cost Formulas ──────────────────────────────────────────────

function estimateScanCost(rows) {
  // Read every page from disk + CPU cost to process each row
  return ioCost(rows) + cpuCost(rows);
}

function estimateFilterCost(inputRows, condition) {
  const sel = estimateSelectivity(condition);
  const outputRows = Math.max(1, Math.floor(inputRows * sel));
  // Only CPU cost — filter never triggers extra I/O
  return {
    cost: cpuCost(inputRows),  // we must examine every incoming row
    outputRows
  };
}

function estimateNestedLoopCost(leftRows, rightRows) {
  // For every left row, scan all right rows: O(N * M) comparisons
  // No extra memory needed.
  const comparisons = leftRows * rightRows;
  return {
    cost: cpuCost(comparisons),
    outputRows: Math.max(1, Math.floor(comparisons * SELECTIVITY['=']))
  };
}

function estimateHashJoinCost(leftRows, rightRows) {
  // Build phase  : read right side into hash table   → cpu + memory
  // Probe phase  : scan left side, probe hash        → cpu
  const buildCost = cpuCost(rightRows) + memoryCost(rightRows);
  const probeCost = cpuCost(leftRows);
  return {
    cost: buildCost + probeCost,
    outputRows: Math.max(1, Math.floor((leftRows + rightRows) * SELECTIVITY['=']))
  };
}

function estimateMergeJoinCost(leftRows, rightRows, leftSorted, rightSorted) {
  // If input is already sorted (from an index scan), skip sort cost.
  // Merge itself is O(N + M) — one pass through each side.
  const leftSort  = leftSorted  ? 0 : sortCost(leftRows);
  const rightSort = rightSorted ? 0 : sortCost(rightRows);
  const mergeCost = cpuCost(leftRows + rightRows);
  return {
    cost: leftSort + rightSort + mergeCost,
    outputRows: Math.max(1, Math.floor((leftRows + rightRows) * SELECTIVITY['=']))
  };
}

// ─── Cost Computation (recursive tree walk) ──────────────────────────────────
//
// Annotates every node with { estimatedCost, estimatedRows }.
// Returns { cost, rows } for the subtree.
//
function computeCost(node) {
  if (!node) return { cost: 0, rows: 0 };

  // ── Leaf: Sequential Scan ─────────────────────────────────────────────────
  if (node.physicalType === 'SeqScan') {
    const rows = node.estimatedRows || 1000;
    const cost = estimateScanCost(rows);
    node.estimatedCost = cost;
    node.estimatedRows = rows;
    return { cost, rows };
  }

  // ── Leaf: Index Scan ──────────────────────────────────────────────────────
  //
  // IndexScan cost = io(matchedRows) + cpu(matchedRows) + btree_overhead
  //
  // matchedRows is already pre-computed by physicalPlanner (totalRows * sel).
  // The B-tree traversal adds a small fixed overhead (~2 page reads).
  // This is always cheaper than SeqScan for selective predicates (sel < ~0.7).
  //
  if (node.physicalType === 'IndexScan') {
    const rows   = node.estimatedRows || 1;     // already = totalRows * selectivity
    const btree  = 2 * IO_FACTOR;               // B-tree root-to-leaf traversal
    const cost   = ioCost(rows) + cpuCost(rows) + btree;
    node.estimatedCost = cost;
    node.estimatedRows = rows;
    return { cost, rows };
  }

  // ── Recurse into children ─────────────────────────────────────────────────
  const left  = computeCost(node.children?.[0] ?? null);
  const right = computeCost(node.children?.[1] ?? null);

  let cost = left.cost + right.cost;
  let rows = left.rows;

  // ── Per-operator cost ─────────────────────────────────────────────────────
  switch (node.physicalType) {

    case 'Filter': {
      const f = estimateFilterCost(left.rows, node.condition);
      cost += f.cost;
      rows  = f.outputRows;
      break;
    }

    case 'NestedLoopJoin': {
      const j = estimateNestedLoopCost(left.rows, right.rows);
      cost += j.cost;
      rows  = j.outputRows;
      break;
    }

    case 'HashJoin': {
      const j = estimateHashJoinCost(left.rows, right.rows);
      cost += j.cost;
      rows  = j.outputRows;
      break;
    }

    case 'MergeJoin': {
      // Mark as unsorted unless a child is already an index scan
      const leftSorted  = node.children?.[0]?.physicalType === 'IndexScan';
      const rightSorted = node.children?.[1]?.physicalType === 'IndexScan';
      const j = estimateMergeJoinCost(left.rows, right.rows, leftSorted, rightSorted);
      cost += j.cost;
      rows  = j.outputRows;
      break;
    }

    case 'Project':
      // Projection: pure CPU pass, row count unchanged
      cost += cpuCost(left.rows) * 0.05;
      rows  = left.rows;
      break;

    default:
      // Unknown node — pass through without extra cost
      rows = left.rows;
  }

  node.estimatedCost = cost;
  node.estimatedRows = rows;
  return { cost, rows };
}

// ─── Filter Pushdown Rule ─────────────────────────────────────────────────────
//
// If a Filter sits directly above a Join, push it down to the appropriate
// child scan so rows are reduced BEFORE the (expensive) join.
//
// Pattern matched:
//
//   Filter                    Join
//     └─ Join        →        ├─ Filter (pushed)
//          ├─ Scan            │    └─ Scan
//          └─ Scan            └─ Scan
//
// We only push down when the filter's condition references a single table
// (detectable via condition.left.table or condition.right.table).
//
function pushFiltersDown(node) {
  if (!node || !node.children) return node;

  // Recurse first (bottom-up)
  node.children = node.children.map(pushFiltersDown);

  if (
    (node.physicalType === 'Filter') &&
    node.children[0] &&
    ['NestedLoopJoin', 'HashJoin', 'MergeJoin'].includes(node.children[0].physicalType)
  ) {
    const filter = node;
    const join   = node.children[0];

    const filterTable = filter.condition?.left?.table
                     ?? filter.condition?.right?.table
                     ?? null;

    if (!filterTable) return node; // can't determine target side — leave in place

    const [leftChild, rightChild] = join.children;

    // Push to the child whose table matches
    if (leftChild?.table === filterTable) {
      join.children[0] = {
        physicalType:  'Filter',
        condition:     filter.condition,
        conditionText: filter.conditionText,
        id:            filter.id,
        children:      [leftChild],
        estimatedRows: leftChild.estimatedRows,
        estimatedCost: leftChild.estimatedCost
      };
      return join; // replace Filter→Join with Join (filter now inside)
    }

    if (rightChild?.table === filterTable) {
      join.children[1] = {
        physicalType:  'Filter',
        condition:     filter.condition,
        conditionText: filter.conditionText,
        id:            filter.id,
        children:      [rightChild],
        estimatedRows: rightChild.estimatedRows,
        estimatedCost: rightChild.estimatedCost
      };
      return join;
    }
  }

  return node;
}

// ─── Merge Join Plan Builder ──────────────────────────────────────────────────
//
// physicalPlanner.js doesn't generate MergeJoin variants, so we synthesise
// one here from an existing plan by cloning and retyping the join node.
//
function injectMergeJoin(node) {
  if (!node) return node;

  if (['NestedLoopJoin', 'HashJoin'].includes(node.physicalType)) {
    return {
      ...node,
      physicalType: 'MergeJoin',
      description:  `MergeJoin ON ${node.conditionText || ''}`,
      children:     node.children.map(injectMergeJoin)
    };
  }

  return {
    ...node,
    children: (node.children || []).map(injectMergeJoin)
  };
}

// ─── Main Optimize Function (public API — unchanged) ─────────────────────────
//
// Signature: optimize(logicalPlan, physicalPlans) → OptimizeResult
//
// OptimizeResult: {
//   chosenStrategy    : string
//   recommendedPlan   : PhysicalPlanNode
//   allPlans          : EvaluatedPlan[]
//   costComparison    : { strategy: string, cost: number }[]
//   costSavingsPercent: string
// }
//
function optimize(logicalPlan, physicalPlans) {

  // 1. Extend the candidate set with MergeJoin variants
  //    (physicalPlanner only produces nestedloop + hash variants)
  const mergeVariants = physicalPlans
    .filter(p => !p.strategy.includes('merge'))
    .map(p => {
      const merged = injectMergeJoin(JSON.parse(JSON.stringify(p.plan)));
      return {
        ...p,
        strategy: p.strategy.replace('nestedloop', 'merge').replace('hash', 'merge'),
        label:    (p.label || p.strategy) + ' → merge',
        plan:     merged
      };
    });

  const allCandidates = [...physicalPlans, ...mergeVariants];

  // 2. Apply filter-pushdown rewrite to every candidate
  const rewritten = allCandidates.map(p => {
    const cloned   = JSON.parse(JSON.stringify(p.plan));
    const pushed   = pushFiltersDown(cloned);
    return { ...p, plan: pushed };
  });

  // 3. Cost every candidate using the unified cost model
  const evaluated = rewritten.map(p => {
    const cloned = JSON.parse(JSON.stringify(p.plan));
    const result = computeCost(cloned);
    return {
      ...p,
      plan:      cloned,
      totalCost: result.cost
    };
  });

  // 4. Deduplicate by strategy name (mergeVariants may produce duplicates)
  const seen = new Set();
  const deduped = evaluated.filter(p => {
    if (seen.has(p.strategy)) return false;
    seen.add(p.strategy);
    return true;
  });

  // 5. Rank by cost
  deduped.sort((a, b) => a.totalCost - b.totalCost);

  const best   = deduped[0];
  const second = deduped[1];

  return {
    chosenStrategy:     best.strategy,
    recommendedPlan:    best.plan,
    allPlans:           deduped,

    costComparison: deduped.map(p => ({
      strategy: p.strategy,
      cost:     p.totalCost
    })),

    costSavingsPercent: second
      ? ((second.totalCost - best.totalCost) / second.totalCost * 100).toFixed(1)
      : 0
  };
}

module.exports = { optimize };