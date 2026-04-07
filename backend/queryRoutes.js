/**
 * Query API Routes
 * Express router that exposes the full SQL processing pipeline as REST endpoints.
 *
 * POST /api/query/execute       – Full pipeline: parse → plan → optimize → execute
 * POST /api/query/parse         – Parse only (returns AST)
 * POST /api/query/plan          – Parse + plan (logical + physical, no execution)
 * GET  /api/query/tables        – List available tables and their schemas
 * GET  /api/query/examples      – Return example queries
 * POST /api/query/upload        – Upload a CSV file as a new table
 */

const express = require('express');
const multer  = require('multer');
const { parse: parseCSV } = require('csv-parse/sync');
const path = require('path');

const { parseSQL }          = require('./sqlParser');
const { buildLogicalPlan, assignNodeIds } = require('./logicalPlanner');
const { buildPhysicalPlan, generateAllPlans } = require('./physicalPlanner');
const { optimize }          = require('./optimizer');
const { executePlan }       = require('./executionEngine');
const { tableStore, schemaMetadata, exampleQueries } = require('./sampleData');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// Runtime table store (includes base tables + user-uploaded tables)
const runtimeTables = { ...tableStore };
const runtimeSchema = { ...schemaMetadata };

// ─── /execute ─────────────────────────────────────────────────────────────────

/**
 * Full pipeline execution.
 * Body: { sql: string, strategy?: 'hash' | 'nestedloop' | 'auto' }
 */
router.post('/execute', (req, res) => {
  const { sql, strategy = 'auto' } = req.body;

  if (!sql || typeof sql !== 'string') {
    return res.status(400).json({ error: 'Missing or invalid "sql" field in request body' });
  }

  try {
    // ── Step 1: Parse SQL → AST
    const { ast, tokens, error: parseError } = parseSQL(sql);
    if (parseError) {
      return res.status(400).json({ stage: 'parse', error: parseError });
    }

    // ── Step 2: Build Logical Plan
    const rawLogical = buildLogicalPlan(ast, runtimeSchema);
    const logicalPlan = assignNodeIds(rawLogical);

    // ── Step 3: Generate Physical Plans (all strategies)
    const allPhysicalPlans = generateAllPlans(logicalPlan);

    // ── Step 4: Optimize (pick best + apply rewrites)
    const optimization = optimize(logicalPlan, allPhysicalPlans);

    // If a manual strategy override is requested, pick that plan
    let chosenPlan;
    if (strategy === 'auto') {
      chosenPlan = optimization.recommendedPlan;
    } else {
      const found = allPhysicalPlans.find(p => p.strategy === strategy);
      chosenPlan = found ? found.plan : optimization.recommendedPlan;
    }

    // ── Step 5: Execute
    const execution = executePlan(chosenPlan, runtimeTables);

    res.json({
      sql,
      ast,
      logicalPlan,
      physicalPlan: chosenPlan,
      allPlans: optimization.costComparison,
      optimization: {
        chosenStrategy: strategy === 'auto' ? optimization.chosenStrategy : strategy,
        optimizations: optimization.optimizations,
        costComparison: optimization.costComparison,
        costBreakdown: optimization.costBreakdown,
        costSavingsPercent: optimization.costSavingsPercent,
      },
      execution: {
        steps: execution.steps,
        finalResult: execution.finalResult,
        totalResultRows: execution.totalResultRows,
        executionTimeMs: execution.executionTimeMs,
        stats: execution.stats,
      },
    });

  } catch (err) {
    console.error('Execute error:', err);
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// ─── /parse ───────────────────────────────────────────────────────────────────

router.post('/parse', (req, res) => {
  const { sql } = req.body;
  if (!sql) return res.status(400).json({ error: 'Missing sql' });

  const result = parseSQL(sql);
  if (result.error) return res.status(400).json({ error: result.error });

  res.json({ ast: result.ast, tokenCount: result.tokens.length });
});

// ─── /plan ────────────────────────────────────────────────────────────────────

router.post('/plan', (req, res) => {
  const { sql } = req.body;
  if (!sql) return res.status(400).json({ error: 'Missing sql' });

  const { ast, error } = parseSQL(sql);
  if (error) return res.status(400).json({ error });

  const logicalPlan = assignNodeIds(buildLogicalPlan(ast, runtimeSchema));
  const allPlans = generateAllPlans(logicalPlan);

  res.json({ logicalPlan, physicalPlans: allPlans });
});

// ─── /tables ──────────────────────────────────────────────────────────────────

router.get('/tables', (req, res) => {
  const tables = Object.entries(runtimeSchema).map(([name, meta]) => ({
    name,
    columns: meta.columns,
    rowCount: meta.rowCount,
    primaryKey: meta.primaryKey || null,
    sample: (runtimeTables[name] || []).slice(0, 3),
  }));
  res.json({ tables });
});

// ─── /examples ───────────────────────────────────────────────────────────────

router.get('/examples', (req, res) => {
  res.json({ examples: exampleQueries });
});

// ─── /upload ──────────────────────────────────────────────────────────────────

router.post('/upload', upload.single('csv'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const tableName = req.body.tableName || path.basename(req.file.originalname, '.csv')
    .replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();

  try {
    const csvText = req.file.buffer.toString('utf-8');
    const rows = parseCSV(csvText, { columns: true, skip_empty_lines: true, cast: true });

    if (rows.length === 0) return res.status(400).json({ error: 'CSV file is empty' });

    const columns = Object.keys(rows[0]);
    runtimeTables[tableName] = rows;
    runtimeSchema[tableName] = { columns, rowCount: rows.length };

    res.json({
      message: `Table "${tableName}" loaded successfully`,
      tableName,
      rowCount: rows.length,
      columns,
    });
  } catch (err) {
    res.status(400).json({ error: `CSV parse error: ${err.message}` });
  }
});

module.exports = router;