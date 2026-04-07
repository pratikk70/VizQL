/**
 * Improved Execution Engine (Step-Level Simulation)
 */

const { expressionToString } = require('./logicalPlanner');

// ---------------- Expression Evaluator ----------------
function evalExpr(expr, row) {
  if (!expr) return true;

  switch (expr.type) {
    case 'Literal':
      return expr.value;

    case 'Identifier': {
      if (expr.table) {
        const key = `${expr.table}.${expr.column}`;
        if (key in row) return row[key];
      }
      if (expr.column in row) return row[expr.column];

      const suffix = `.${expr.column}`;
      for (const k of Object.keys(row)) {
        if (k.endsWith(suffix)) return row[k];
      }
      return undefined;
    }

    case 'BinaryExpression': {
      const l = evalExpr(expr.left, row);
      const r = evalExpr(expr.right, row);

      switch (expr.operator) {
        case '=': return l == r;
        case '!=':
        case '<>': return l != r;
        case '<': return l < r;
        case '>': return l > r;
        case '<=': return l <= r;
        case '>=': return l >= r;
        case 'AND': return l && r;
        case 'OR': return l || r;
        default: return false;
      }
    }

    case 'UnaryExpression':
      return expr.operator === 'NOT'
        ? !evalExpr(expr.operand, row)
        : evalExpr(expr.operand, row);

    default:
      return true;
  }
}

// ---------------- Seq Scan ----------------
function executeSeqScan(node, tables, steps) {
  const table = tables[node.table] || [];
  const alias = node.alias || node.table;

  const result = [];

  table.forEach((row, idx) => {
    const qualified = {};
    for (const [k, v] of Object.entries(row)) {
      qualified[`${alias}.${k}`] = v;
      qualified[k] = v;
    }

    result.push(qualified);

    steps.push({
      stepId: steps.length + 1,
      physicalType: "SeqScan-Step",
      description: `Reading row ${idx} from ${node.table}`,
      row: qualified
    });
  });

  return result;
}

// ---------------- Nested Loop Join (STEP MODE) ----------------
function executeNestedLoopJoin(node, tables, steps, executeNode) {
  const leftRows = executeNode(node.children[0], tables, steps);
  const rightRows = executeNode(node.children[1], tables, steps);

  const result = [];
  let comparisons = 0;

  for (let i = 0; i < leftRows.length; i++) {
    for (let j = 0; j < rightRows.length; j++) {
      comparisons++;

      const combined = { ...leftRows[i], ...rightRows[j] };
      const match = evalExpr(node.condition, combined);

      steps.push({
        stepId: steps.length + 1,
        physicalType: "NestedLoopJoin-Step",
        description: `Compare L${i} with R${j}`,
        match,
        row: combined
      });

      if (match) result.push(combined);
    }
  }

  return result;
}

// ---------------- Hash Join (Improved + Safe) ----------------
function executeHashJoin(node, tables, steps, executeNode) {
  const leftRows = executeNode(node.children[0], tables, steps);
  const rightRows = executeNode(node.children[1], tables, steps);

  const result = [];

  // Try extracting keys
  const leftKey = node.condition?.left;
  const rightKey = node.condition?.right;

  if (!leftKey || !rightKey) {
    // fallback to nested loop
    return executeNestedLoopJoin(node, tables, steps, executeNode);
  }

  const hash = new Map();

  // Build phase
  rightRows.forEach((row, idx) => {
    const key = evalExpr(rightKey, row);
    if (!hash.has(key)) hash.set(key, []);
    hash.get(key).push(row);

    steps.push({
      stepId: steps.length + 1,
      physicalType: "Hash-Build",
      description: `Insert row ${idx} into hash`,
      key
    });
  });

  // Probe phase
  leftRows.forEach((row, idx) => {
    const key = evalExpr(leftKey, row);
    const matches = hash.get(key) || [];

    steps.push({
      stepId: steps.length + 1,
      physicalType: "Hash-Probe",
      description: `Probe key ${key}`,
      matches: matches.length
    });

    for (const r of matches) {
      result.push({ ...row, ...r });
    }
  });

  return result;
}

// ---------------- Filter ----------------
function executeFilter(node, tables, steps, executeNode) {
  const input = executeNode(node.children[0], tables, steps);
  const result = [];

  input.forEach((row, idx) => {
    const pass = evalExpr(node.condition, row);

    steps.push({
      stepId: steps.length + 1,
      physicalType: "Filter-Step",
      description: `Row ${idx} filter check`,
      pass
    });

    if (pass) result.push(row);
  });

  return result;
}

// ---------------- Project ----------------
function executeProject(node, tables, steps, executeNode) {
  const input = executeNode(node.children[0], tables, steps);

  const result = input.map(row => {
    const obj = {};
    for (const col of node.columns || []) {
      const val = evalExpr(col.expr, row);
      obj[col.alias || col.expr.column] = val;
    }
    return obj;
  });

  return result;
}

// ---------------- Dispatcher ----------------
function executeNode(node, tables, steps) {
  switch (node.physicalType) {
    case 'SeqScan': return executeSeqScan(node, tables, steps);
    case 'NestedLoopJoin': return executeNestedLoopJoin(node, tables, steps, executeNode);
    case 'HashJoin': return executeHashJoin(node, tables, steps, executeNode);
    case 'Filter': return executeFilter(node, tables, steps, executeNode);
    case 'Project': return executeProject(node, tables, steps, executeNode);
    default:
      throw new Error(`Unknown operator ${node.physicalType}`);
  }
}

// ---------------- Main ----------------
function executePlan(plan, tables) {
  const steps = [];
  const result = executeNode(plan, tables, steps);

  return {
    steps,
    finalResult: result,
    totalRows: result.length
  };
}

module.exports = { executePlan };