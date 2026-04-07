/**
 * SQL Parser
 * Recursive-descent parser that converts a token stream into a structured AST.
 *
 * Supported grammar:
 *   SELECT [DISTINCT] <columns> FROM <table> [alias]
 *     [JOIN <table> [alias] ON <condition>]*
 *     [WHERE <condition>]
 *     [ORDER BY <column> [ASC|DESC]]
 *     [LIMIT <n>]
 *
 * AST node types:
 *   SelectStatement, Column, TableRef, JoinClause,
 *   BinaryExpression, UnaryExpression, Literal, Identifier
 */

const { tokenize, TokenType } = require('./tokenizer');

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  /** Peek at current token without consuming */
  peek() { return this.tokens[this.pos]; }

  /** Consume and return current token */
  consume() { return this.tokens[this.pos++]; }

  /** Consume only if type+value match; else throw */
  expect(type, value) {
    const tok = this.peek();
    if (tok.type !== type || (value !== undefined && tok.value !== value)) {
      throw new SyntaxError(
        `Expected ${type}${value ? `(${value})` : ''} but got ${tok.type}(${tok.value}) at pos ${tok.position}`
      );
    }
    return this.consume();
  }

  /** Return true and consume if the current token matches */
  match(type, value) {
    const tok = this.peek();
    if (tok.type === type && (value === undefined || tok.value === value)) {
      this.consume();
      return true;
    }
    return false;
  }

  /** Check without consuming */
  check(type, value) {
    const tok = this.peek();
    return tok.type === type && (value === undefined || tok.value === value);
  }

  /** Parse the full SELECT statement */
  parseSelect() {
    this.expect(TokenType.KEYWORD, 'SELECT');

    const distinct = this.match(TokenType.KEYWORD, 'DISTINCT');
    const columns = this.parseColumns();

    this.expect(TokenType.KEYWORD, 'FROM');
    const from = this.parseTableRef();

    const joins = [];
    while (this.check(TokenType.KEYWORD, 'JOIN') ||
           this.check(TokenType.KEYWORD, 'INNER') ||
           this.check(TokenType.KEYWORD, 'LEFT') ||
           this.check(TokenType.KEYWORD, 'RIGHT')) {
      joins.push(this.parseJoin());
    }

    let where = null;
    if (this.match(TokenType.KEYWORD, 'WHERE')) {
      where = this.parseExpression();
    }

    let orderBy = null;
    if (this.check(TokenType.KEYWORD, 'ORDER')) {
      this.consume();
      this.expect(TokenType.KEYWORD, 'BY');
      orderBy = this.parseOrderBy();
    }

    let limit = null;
    if (this.match(TokenType.KEYWORD, 'LIMIT')) {
      limit = this.expect(TokenType.NUMBER).value;
    }

    // Optional trailing semicolon
    this.match(TokenType.PUNCTUATION, ';');

    return {
      type: 'SelectStatement',
      distinct,
      columns,
      from,
      joins,
      where,
      orderBy,
      limit,
    };
  }

  /** Parse comma-separated column list (supports * and table.column) */
  parseColumns() {
    const cols = [];
    do {
      cols.push(this.parseColumn());
    } while (this.match(TokenType.PUNCTUATION, ','));
    return cols;
  }

  parseColumn() {
    // Handle SELECT *
    if (this.check(TokenType.STAR)) {
      this.consume();
      return { type: 'Column', expr: { type: 'Star' }, alias: null };
    }
    const expr = this.parsePrimary();
    let alias = null;
    if (this.match(TokenType.KEYWORD, 'AS')) {
      alias = this.expect(TokenType.IDENTIFIER).value;
    } else if (this.check(TokenType.IDENTIFIER)) {
      // Implicit alias: SELECT col myalias
      alias = this.consume().value;
    }
    return { type: 'Column', expr, alias };
  }

  /** Parse table reference with optional alias */
  parseTableRef() {
    const name = this.expect(TokenType.IDENTIFIER).value;
    let alias = null;
    if (this.match(TokenType.KEYWORD, 'AS')) {
      alias = this.expect(TokenType.IDENTIFIER).value;
    } else if (this.check(TokenType.IDENTIFIER)) {
      alias = this.consume().value;
    }
    return { type: 'TableRef', name, alias };
  }

  /** Parse a JOIN clause */
  parseJoin() {
    let joinType = 'INNER';
    if (this.check(TokenType.KEYWORD, 'LEFT')) { this.consume(); joinType = 'LEFT'; }
    else if (this.check(TokenType.KEYWORD, 'RIGHT')) { this.consume(); joinType = 'RIGHT'; }
    else if (this.check(TokenType.KEYWORD, 'INNER')) { this.consume(); }

    this.expect(TokenType.KEYWORD, 'JOIN');
    const table = this.parseTableRef();
    this.expect(TokenType.KEYWORD, 'ON');
    const condition = this.parseExpression();

    return { type: 'JoinClause', joinType, table, condition };
  }

  /** Parse ORDER BY clause */
  parseOrderBy() {
    const items = [];
    do {
      const col = this.parsePrimary();
      let direction = 'ASC';
      if (this.match(TokenType.KEYWORD, 'DESC')) direction = 'DESC';
      else this.match(TokenType.KEYWORD, 'ASC');
      items.push({ col, direction });
    } while (this.match(TokenType.PUNCTUATION, ','));
    return items;
  }

  /**
   * Expression parsing with operator precedence (Pratt-style):
   *   OR < AND < NOT < comparison < arithmetic
   */
  parseExpression() { return this.parseOr(); }

  parseOr() {
    let left = this.parseAnd();
    while (this.match(TokenType.KEYWORD, 'OR')) {
      const right = this.parseAnd();
      left = { type: 'BinaryExpression', operator: 'OR', left, right };
    }
    return left;
  }

  parseAnd() {
    let left = this.parseNot();
    while (this.match(TokenType.KEYWORD, 'AND')) {
      const right = this.parseNot();
      left = { type: 'BinaryExpression', operator: 'AND', left, right };
    }
    return left;
  }

  parseNot() {
    if (this.match(TokenType.KEYWORD, 'NOT')) {
      return { type: 'UnaryExpression', operator: 'NOT', operand: this.parseNot() };
    }
    return this.parseComparison();
  }

  parseComparison() {
    let left = this.parseAddSub();
    if (this.check(TokenType.COMPARISON)) {
      const op = this.consume().value;
      const right = this.parseAddSub();
      return { type: 'BinaryExpression', operator: op, left, right };
    }
    // IS NULL / IS NOT NULL
    if (this.match(TokenType.KEYWORD, 'IS')) {
      const not = this.match(TokenType.KEYWORD, 'NOT');
      this.expect(TokenType.KEYWORD, 'NULL');
      return { type: 'IsNull', operand: left, negated: not };
    }
    return left;
  }

  parseAddSub() {
    let left = this.parseMulDiv();
    while (this.check(TokenType.OPERATOR, '+') || this.check(TokenType.OPERATOR, '-')) {
      const op = this.consume().value;
      const right = this.parseMulDiv();
      left = { type: 'BinaryExpression', operator: op, left, right };
    }
    return left;
  }

  parseMulDiv() {
    let left = this.parsePrimary();
    while (this.check(TokenType.STAR) || this.check(TokenType.OPERATOR, '/')) {
      const op = this.consume().value;
      const right = this.parsePrimary();
      left = { type: 'BinaryExpression', operator: op, left, right };
    }
    return left;
  }

  /** Parse atomic expressions: literals, identifiers, parenthesized groups */
  parsePrimary() {
    const tok = this.peek();

    if (tok.type === TokenType.NUMBER) {
      this.consume();
      return { type: 'Literal', value: tok.value, dataType: 'number' };
    }

    if (tok.type === TokenType.STRING) {
      this.consume();
      return { type: 'Literal', value: tok.value, dataType: 'string' };
    }

    if (tok.type === TokenType.KEYWORD && tok.value === 'NULL') {
      this.consume();
      return { type: 'Literal', value: null, dataType: 'null' };
    }

    if (tok.type === TokenType.KEYWORD && (tok.value === 'TRUE' || tok.value === 'FALSE')) {
      this.consume();
      return { type: 'Literal', value: tok.value === 'TRUE', dataType: 'boolean' };
    }

    if (tok.type === TokenType.IDENTIFIER) {
      this.consume();
      // Could be table.column notation
      const parts = tok.value.split('.');
      if (parts.length === 2) {
        return { type: 'Identifier', table: parts[0], column: parts[1], raw: tok.value };
      }
      return { type: 'Identifier', table: null, column: tok.value, raw: tok.value };
    }

    if (tok.type === TokenType.PUNCTUATION && tok.value === '(') {
      this.consume(); // consume '('
      const expr = this.parseExpression();
      this.expect(TokenType.PUNCTUATION, ')');
      return expr;
    }

    throw new SyntaxError(`Unexpected token: ${tok.type}(${tok.value}) at position ${tok.position}`);
  }
}

/**
 * Public API: parse a SQL string → AST
 * Returns { ast, tokens, error }
 */
function parseSQL(sql) {
  try {
    const tokens = tokenize(sql.trim());
    const parser = new Parser(tokens);
    const ast = parser.parseSelect();
    return { ast, tokens, error: null };
  } catch (err) {
    return { ast: null, tokens: [], error: err.message };
  }
}

module.exports = { parseSQL };