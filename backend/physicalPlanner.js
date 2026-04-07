/**
 * Improved Physical Plan Generator
 */

const { expressionToString } = require('./logicalPlanner');

// ---------------- Cost Helpers ----------------

function computeSeqScanCost(rows) {
  const rowsPerPage = 100;
  return Math.ceil(rows / rowsPerPage);
}

// ---------------- Builders ----------------

function buildSeqScan(node) {
  return {
    physicalType: 'SeqScan',
    table: node.table,
    alias: node.alias,
    estimatedRows: node.estimatedRows || 1000,
    estimatedCost: computeSeqScanCost(node.estimatedRows || 1000),
    id: node.id,
    description: `SeqScan on ${node.table}`,
    children: []
  };
}

function buildNestedLoopJoin(left, right, node) {
  const cost =
    left.estimatedCost +
    left.estimatedRows * right.estimatedRows;

  return {
    physicalType: 'NestedLoopJoin',
    condition: node.condition,
    conditionText: node.conditionText,
    estimatedRows: Math.floor(left.estimatedRows * right.estimatedRows * 0.1),
    estimatedCost: cost,
    id: node.id,
    children: [left, right],
    description: `NestedLoopJoin ON ${node.conditionText}`
  };
}

function buildHashJoin(left, right, node) {
  const cost =
    left.estimatedCost +
    right.estimatedCost +
    left.estimatedRows +
    right.estimatedRows;

  return {
    physicalType: 'HashJoin',
    condition: node.condition,
    conditionText: node.conditionText,
    estimatedRows: Math.floor((left.estimatedRows + right.estimatedRows) * 0.3),
    estimatedCost: cost,
    id: node.id,
    children: [left, right],
    description: `HashJoin ON ${node.conditionText}`
  };
}

function buildFilter(child, node) {
  return {
    physicalType: 'Filter',
    condition: node.condition,
    conditionText: node.conditionText,
    estimatedRows: Math.floor(child.estimatedRows * 0.3),
    estimatedCost: child.estimatedCost + child.estimatedRows * 0.1,
    id: node.id,
    children: [child],
    description: `Filter ${node.conditionText}`
  };
}

function buildProject(child, node) {
  return {
    physicalType: 'Project',
    columns: node.columns,
    estimatedRows: child.estimatedRows,
    estimatedCost: child.estimatedCost + child.estimatedRows * 0.05,
    id: node.id,
    children: [child],
    description: `Project`
  };
}

// ---------------- Recursive Builder ----------------

function buildPhysicalPlan(node, strategy = 'auto') {
  if (!node) return null;

  switch (node.nodeType) {

    case 'TableScan':
      return buildSeqScan(node);

    case 'Selection': {
      const child = buildPhysicalPlan(node.children[0], strategy);
      return buildFilter(child, node);
    }

    case 'Projection': {
      const child = buildPhysicalPlan(node.children[0], strategy);
      return buildProject(child, node);
    }

    case 'Join': {
      const left = buildPhysicalPlan(node.children[0], strategy);
      const right = buildPhysicalPlan(node.children[1], strategy);

      if (strategy === 'nestedloop') {
        return buildNestedLoopJoin(left, right, node);
      }

      if (strategy === 'hash') {
        return buildHashJoin(left, right, node);
      }

      // Auto decision
      if (right.estimatedRows < left.estimatedRows) {
        return buildHashJoin(left, right, node);
      } else {
        return buildNestedLoopJoin(left, right, node);
      }
    }

    default:
      throw new Error(`Unknown logical node ${node.nodeType}`);
  }
}

// ---------------- Swap Join Order ----------------

function swapJoinOrder(node) {
  if (!node) return node;

  if (node.nodeType === 'Join') {
    const temp = node.children[0];
    node.children[0] = node.children[1];
    node.children[1] = temp;
  }

  if (node.children) {
    node.children = node.children.map(swapJoinOrder);
  }

  return node;
}

// ---------------- Cost Traversal ----------------

function collectTotalCost(node) {
  if (!node) return 0;

  let total = node.estimatedCost || 0;

  if (node.children) {
    for (const child of node.children) {
      total += collectTotalCost(child);
    }
  }

  return total;
}

// ---------------- Generate Plans ----------------

function generateAllPlans(logicalPlan) {
  const plans = [];

  // Normal plans
  ['nestedloop', 'hash'].forEach(strategy => {
    const plan = buildPhysicalPlan(logicalPlan, strategy);
    plans.push({
      strategy,
      label: strategy,
      plan,
      totalCost: collectTotalCost(plan)
    });
  });

  // Swapped join order plans
  const swapped = swapJoinOrder(JSON.parse(JSON.stringify(logicalPlan)));

  ['nestedloop', 'hash'].forEach(strategy => {
    const plan = buildPhysicalPlan(swapped, strategy);
    plans.push({
      strategy: strategy + "_swapped",
      label: strategy + " (swapped)",
      plan,
      totalCost: collectTotalCost(plan)
    });
  });

  plans.sort((a, b) => a.totalCost - b.totalCost);
  plans[0].recommended = true;

  return plans;
}

module.exports = {
  buildPhysicalPlan,
  generateAllPlans
};