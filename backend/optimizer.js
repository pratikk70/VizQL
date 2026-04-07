/**
 * Improved Cost-Based Optimizer (REAL cost model)
 */

function estimateScanCost(rows) {
  return rows * 1; // simple linear scan cost
}

function estimateFilterCost(rows) {
  return rows * 0.5;
}

function estimateNestedLoopCost(leftRows, rightRows) {
  return leftRows * rightRows;
}

function estimateHashJoinCost(leftRows, rightRows) {
  return leftRows + rightRows; // build + probe
}

// ---------------- Cost Calculation ----------------

function computeCost(node) {
  if (!node) return { cost: 0, rows: 0 };

  // Leaf node (scan)
  if (node.physicalType === 'SeqScan') {
    const rows = node.estimatedRows || 1000;
    return {
      cost: estimateScanCost(rows),
      rows
    };
  }

  const left = computeCost(node.children[0]);
  let right = { cost: 0, rows: 0 };

  if (node.children[1]) {
    right = computeCost(node.children[1]);
  }

  let cost = left.cost + right.cost;
  let rows = left.rows;

  switch (node.physicalType) {

    case 'Filter':
      cost += estimateFilterCost(left.rows);
      rows = Math.floor(left.rows * 0.3); // selectivity
      break;

    case 'NestedLoopJoin':
      cost += estimateNestedLoopCost(left.rows, right.rows);
      rows = Math.floor((left.rows * right.rows) * 0.1);
      break;

    case 'HashJoin':
      cost += estimateHashJoinCost(left.rows, right.rows);
      rows = Math.floor((left.rows + right.rows) * 0.3);
      break;

    case 'Project':
      rows = left.rows;
      break;
  }

  node.estimatedCost = cost;
  node.estimatedRows = rows;

  return { cost, rows };
}

// ---------------- Optimizer ----------------

function optimize(logicalPlan, physicalPlans) {

  // Compute cost for each plan
  const evaluatedPlans = physicalPlans.map(p => {
    const cloned = JSON.parse(JSON.stringify(p.plan));
    const result = computeCost(cloned);

    return {
      ...p,
      plan: cloned,
      totalCost: result.cost
    };
  });

  // Sort by cost
  evaluatedPlans.sort((a, b) => a.totalCost - b.totalCost);

  const best = evaluatedPlans[0];
  const second = evaluatedPlans[1];

  return {
    chosenStrategy: best.strategy,
    recommendedPlan: best.plan,
    allPlans: evaluatedPlans,

    costComparison: evaluatedPlans.map(p => ({
      strategy: p.strategy,
      cost: p.totalCost
    })),

    costSavingsPercent: second
      ? ((second.totalCost - best.totalCost) / second.totalCost * 100).toFixed(1)
      : 0
  };
}

module.exports = { optimize };