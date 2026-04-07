/**
 * Improved Logical Plan Generator (with pushdown)
 */

// ---------------- Expression Utils ----------------

function expressionToString(expr) {
  if (!expr) return '';
  switch (expr.type) {
    case 'Star': return '*';
    case 'Literal': return String(expr.value);
    case 'Identifier': return expr.table ? `${expr.table}.${expr.column}` : expr.column;
    case 'BinaryExpression':
      return `(${expressionToString(expr.left)} ${expr.operator} ${expressionToString(expr.right)})`;
    case 'UnaryExpression':
      return `${expr.operator} ${expressionToString(expr.operand)}`;
    default:
      return JSON.stringify(expr);
  }
}

// ---------------- Helpers ----------------

// Extract table names used in condition
function extractTables(expr, set = new Set()) {
  if (!expr) return set;

  if (expr.type === 'Identifier' && expr.table) {
    set.add(expr.table);
  }

  if (expr.left) extractTables(expr.left, set);
  if (expr.right) extractTables(expr.right, set);
  if (expr.operand) extractTables(expr.operand, set);

  return set;
}

// Split AND conditions
function splitConditions(expr) {
  if (!expr) return [];

  if (expr.type === 'BinaryExpression' && expr.operator === 'AND') {
    return [...splitConditions(expr.left), ...splitConditions(expr.right)];
  }

  return [expr];
}

// ---------------- Node Builders ----------------

function buildTableScan(tableRef, schema) {
  return {
    nodeType: 'TableScan',
    table: tableRef.name,
    alias: tableRef.alias || tableRef.name,
    estimatedRows: schema[tableRef.name]?.rowCount || 100,
    outputColumns: schema[tableRef.name]?.columns || [],
    children: [],
  };
}

function buildSelection(child, condition) {
  return {
    nodeType: 'Selection',
    condition,
    conditionText: expressionToString(condition),
    estimatedRows: Math.max(1, Math.floor(child.estimatedRows * 0.3)),
    outputColumns: child.outputColumns,
    children: [child],
  };
}

function buildJoin(left, right, clause) {
  const joinSelectivity = 0.1; // heuristic
  const estimatedRows = Math.max(
    1,
    Math.floor(left.estimatedRows * right.estimatedRows * joinSelectivity)
  );

  return {
    nodeType: 'Join',
    condition: clause.condition,
    conditionText: expressionToString(clause.condition),
    estimatedRows,
    outputColumns: [...left.outputColumns, ...right.outputColumns],
    children: [left, right],
  };
}

function buildProjection(child, columns) {
  const outputCols = columns.map(c =>
    c.expr.type === 'Star' ? '*' : c.alias || expressionToString(c.expr)
  );

  return {
    nodeType: 'Projection',
    columns,
    outputColumns: outputCols,
    estimatedRows: child.estimatedRows,
    children: [child],
  };
}

// ---------------- MAIN ----------------

function buildLogicalPlan(ast, schema = {}) {
  let plan = buildTableScan(ast.from, schema);

  // Build joins
  for (const join of ast.joins) {
    const right = buildTableScan(join.table, schema);
    plan = buildJoin(plan, right, join);
  }

  // 🔥 Predicate Pushdown
  if (ast.where) {
    const conditions = splitConditions(ast.where);

    for (const cond of conditions) {
      const tables = extractTables(cond);

      // If condition belongs to single table → push down
      if (tables.size === 1) {
        const target = [...tables][0];

        function push(node) {
          if (node.nodeType === 'TableScan' && node.alias === target) {
            return buildSelection(node, cond);
          }
          if (node.children) {
            node.children = node.children.map(push);
          }
          return node;
        }

        plan = push(plan);
      } else {
        // multi-table condition stays above
        plan = buildSelection(plan, cond);
      }
    }
  }

  // Projection
  plan = buildProjection(plan, ast.columns);

  return plan;
}

// ---------------- Assign IDs ----------------

function assignNodeIds(node, counter = { n: 0 }) {
  node.id = `node_${counter.n++}`;
  if (node.children) {
    node.children.forEach(child => assignNodeIds(child, counter));
  }
  return node;
}

module.exports = {
  buildLogicalPlan,
  expressionToString,
  assignNodeIds
};